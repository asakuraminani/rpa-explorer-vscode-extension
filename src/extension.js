const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const vscode = require('vscode');

const { ArchiveManager } = require('./core/archiveManager');
const { RpaFileSystemProvider } = require('./providers/RpaFileSystemProvider');
const { RpaBrowserProvider, createViewOptions } = require('./providers/RpaBrowserProvider');
const { RpaPreviewProvider } = require('./providers/RpaPreviewProvider');
const { RpycPreviewProvider } = require('./providers/RpycPreviewProvider');
const { ImagePreviewProvider } = require('./providers/ImagePreviewProvider');
const { MediaPreviewProvider } = require('./providers/MediaPreviewProvider');
const {
    RpycTextDocumentProvider,
    decompileRpycSource,
    getPreviewUriForSource,
    getRpyOutputName
} = require('./providers/RpycTextDocumentProvider');
const { showWelcomePageOnFirstInstall } = require('./providers/WelcomePageProvider');
const {
    SCRIPT_LANGUAGE_MODE_SETTING,
    applyConfiguredScriptLanguage
} = require('./core/scriptLanguage');
const { detectKnownFileInfo } = require('./core/rpaFileHelper');

const ARCHIVE_LIST_STORAGE_KEY = 'rpaexplorer.archiveUris';
const PERSIST_ARCHIVE_LIST_SETTING = 'persistArchiveList';
const OPEN_TEXT_PREVIEW_IN_NEW_TAB_SETTING = 'openTextPreviewInNewTab';
const OPEN_WEBVIEW_PREVIEW_IN_NEW_TAB_SETTING = 'openWebviewPreviewInNewTab';

let sharedImagePreviewPanel = null;
let sharedMediaPreviewPanel = null;
const mediaPreviewMessageListeners = new WeakMap();
const tempMediaPaths = new Map();
const TEMP_MEDIA_TTL_MS = 2 * 60 * 60 * 1000;

async function revealArchiveInView(view, sourceUri, openContainer, focusView, revealErrorPrefix) {
    await view.browserProvider.addArchive(sourceUri);

    try {
        await openContainer();
    } catch (error) {
        throw new Error(`${revealErrorPrefix} container: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
        await focusView();
    } catch (error) {
        throw new Error(`${revealErrorPrefix} view: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
        await view.treeView.reveal(view.browserProvider.getArchiveNode(sourceUri), {
            focus: true,
            select: true,
            expand: 1
        });
    } catch (error) {
        throw new Error(`${revealErrorPrefix} archive: ${error instanceof Error ? error.message : String(error)}`);
    }
}

async function revealRpaExplorerArchive(explorerView, sourceUri) {
    await revealArchiveInView(
        explorerView,
        sourceUri,
        () => vscode.commands.executeCommand('workbench.view.explorer'),
        async () => {},
        'Failed to reveal archive in Explorer'
    );
}

function assertFileUri(uri) {
    if (!uri || uri.scheme !== 'file') {
        throw new Error('This command only supports local files.');
    }
}

function getSourceFileUri(input) {
    if (!input) {
        throw new Error('Missing archive.');
    }

    if (input.scheme === 'file') {
        return input;
    }

    if (input.sourceUri?.scheme === 'file') {
        return input.sourceUri;
    }

    if (input.resourceUri?.scheme === 'file') {
        return input.resourceUri;
    }

    throw new Error('This command only supports local .rpa files.');
}

function getRpaVirtualUri(input) {
    if (!input) {
        throw new Error('Missing archive entry.');
    }

    if (input.scheme === 'rpa') {
        return input;
    }

    if (input.virtualUri?.scheme === 'rpa') {
        return input.virtualUri;
    }

    if (input.resourceUri?.scheme === 'rpa') {
        return input.resourceUri;
    }

    throw new Error('This command only supports RPA archive items.');
}

function getRpycSourceUri(input) {
    if (!input) {
        throw new Error('Missing RPYC file.');
    }

    if (input.scheme === 'file' || input.scheme === 'rpa') {
        return input;
    }

    if (input.virtualUri?.scheme === 'rpa') {
        return input.virtualUri;
    }

    if (input.resourceUri?.scheme === 'file' || input.resourceUri?.scheme === 'rpa') {
        return input.resourceUri;
    }

    throw new Error('This command only supports .rpyc files.');
}

function getScriptSourceUri(input) {
    if (!input) {
        throw new Error('Missing script file.');
    }

    if (input.scheme === 'file' || input.scheme === 'rpa') {
        return input;
    }

    if (input.virtualUri?.scheme === 'rpa') {
        return input.virtualUri;
    }

    if (input.resourceUri?.scheme === 'file' || input.resourceUri?.scheme === 'rpa') {
        return input.resourceUri;
    }

    throw new Error('This command only supports script files.');
}

function shouldPersistArchiveList() {
    return vscode.workspace.getConfiguration('rpaexplorer').get(PERSIST_ARCHIVE_LIST_SETTING, false);
}

function shouldOpenTextPreviewInNewTab() {
    return vscode.workspace.getConfiguration('rpaexplorer').get(OPEN_TEXT_PREVIEW_IN_NEW_TAB_SETTING, false);
}

function shouldOpenWebviewPreviewInNewTab() {
    return vscode.workspace.getConfiguration('rpaexplorer').get(OPEN_WEBVIEW_PREVIEW_IN_NEW_TAB_SETTING, false);
}

function getSourceArchiveUriFromRpaUri(uri) {
    if (!uri || uri.scheme !== 'rpa') {
        return null;
    }

    const params = new URLSearchParams(uri.query);
    const source = params.get('source');
    if (!source) {
        return null;
    }

    try {
        return vscode.Uri.parse(source);
    } catch (_) {
        return null;
    }
}

function getMediaPreviewWebviewOptions(sourceUri) {
    const localResourceRoots = [];

    if (sourceUri?.scheme === 'file') {
        localResourceRoots.push(vscode.Uri.file(path.dirname(sourceUri.fsPath)));
    }

    const sourceArchiveUri = getSourceArchiveUriFromRpaUri(sourceUri);
    if (sourceArchiveUri?.scheme === 'file') {
        localResourceRoots.push(vscode.Uri.file(path.dirname(sourceArchiveUri.fsPath)));
    }

    return localResourceRoots.length > 0 ? { localResourceRoots } : {};
}

function parseStoredArchiveUris(value) {
    if (!Array.isArray(value)) {
        return [];
    }

    return value
        .map((item) => {
            if (typeof item !== 'string') {
                return null;
            }

            try {
                const uri = vscode.Uri.parse(item);
                return uri.scheme === 'file' && uri.path.toLowerCase().endsWith('.rpa')
                    ? uri
                    : null;
            } catch (_) {
                return null;
            }
        })
        .filter(Boolean);
}

async function persistArchiveList(context, sourceUris) {
    if (!shouldPersistArchiveList()) {
        return;
    }

    const storedArchiveUris = sourceUris.map((uri) => uri.toString());
    await context.globalState.update(ARCHIVE_LIST_STORAGE_KEY, storedArchiveUris);
}

async function clearPersistedArchiveList(context) {
    await context.globalState.update(ARCHIVE_LIST_STORAGE_KEY, undefined);
}

async function restorePersistedArchiveList(context, archiveProvider) {
    if (!shouldPersistArchiveList()) {
        return;
    }

    const storedArchiveUris = parseStoredArchiveUris(context.globalState.get(ARCHIVE_LIST_STORAGE_KEY, []));
    if (storedArchiveUris.length === 0) {
        return;
    }

    archiveProvider.setArchiveUris(storedArchiveUris);
}

function looksLikeSvg(bytes) {
    const text = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 2048))).toString('utf8').trimStart().toLowerCase();
    return text.includes('<svg') || (text.startsWith('<?xml') && text.includes('<svg'));
}

function getFallbackResourceType(sourceUri, bytes) {
    if (looksLikeSvg(bytes)) {
        return 'svg';
    }

    const extension = path.posix.extname(String(sourceUri.path).toLowerCase());
    return extension.startsWith('.') ? extension.slice(1) : extension;
}

function getOrCreateWebviewPanel(viewType, title, currentPanel, viewColumn = vscode.ViewColumn.Active, webviewOptions = {}) {
    const options = {
        enableScripts: true,
        retainContextWhenHidden: true,
        ...webviewOptions
    };

    if (shouldOpenWebviewPreviewInNewTab() || !currentPanel) {
        const panel = vscode.window.createWebviewPanel(
            viewType,
            title,
            viewColumn,
            options
        );

        panel.onDidDispose(() => {
            if (viewType === 'rpaexplorer.imagePreview' && sharedImagePreviewPanel === panel) {
                sharedImagePreviewPanel = null;
            }
            if (viewType === 'rpaexplorer.mediaPreview' && sharedMediaPreviewPanel === panel) {
                sharedMediaPreviewPanel = null;
            }
        });

        return panel;
    }

    currentPanel.webview.options = options;
    currentPanel.reveal(viewColumn, false);
    currentPanel.title = title;
    return currentPanel;
}

async function openImagePreview(sourceUri, viewColumn = vscode.ViewColumn.Active) {
    const panel = getOrCreateWebviewPanel(
        'rpaexplorer.imagePreview',
        path.posix.basename(sourceUri.path),
        sharedImagePreviewPanel,
        viewColumn
    );
    if (panel !== sharedImagePreviewPanel) {
        sharedImagePreviewPanel = panel;
    }
    await ImagePreviewProvider.open(panel, sourceUri);
}

async function openAudioPreview(sourceUri, mimeType, viewColumn = vscode.ViewColumn.Active) {

    const panel = getOrCreateWebviewPanel(
        'rpaexplorer.mediaPreview',
        path.posix.basename(sourceUri.path),
        sharedMediaPreviewPanel,
        viewColumn,
        getMediaPreviewWebviewOptions(sourceUri)
    );
    if (panel !== sharedMediaPreviewPanel) {
        sharedMediaPreviewPanel = panel;
    }

    await MediaPreviewProvider.open(panel, vscode, sourceUri, mimeType, 'audio');
}

async function openVideoPreview(sourceUri, mimeType, viewColumn = vscode.ViewColumn.Active) {

    const panel = getOrCreateWebviewPanel(
        'rpaexplorer.mediaPreview',
        path.posix.basename(sourceUri.path),
        sharedMediaPreviewPanel,
        viewColumn,
        getMediaPreviewWebviewOptions(sourceUri)
    );
    if (panel !== sharedMediaPreviewPanel) {
        sharedMediaPreviewPanel = panel;
    }

    bindMediaPreviewActions(panel, sourceUri);
    await MediaPreviewProvider.open(panel, vscode, sourceUri, mimeType, 'video');
}

async function openArchiveEntry(sourceUri, viewColumn = vscode.ViewColumn.Active) {
    const bytes = await vscode.workspace.fs.readFile(sourceUri);
    const fileInfo = await detectKnownFileInfo(bytes);
    const mimeType = fileInfo?.mime ?? null;
    const resourceType = fileInfo?.ext ?? getFallbackResourceType(sourceUri, bytes);

    if (mimeType?.startsWith('image/') || resourceType === 'svg') {
        await openImagePreview(sourceUri, viewColumn);
        return;
    }

    if (mimeType?.startsWith('audio/')) {
        await openAudioPreview(sourceUri, mimeType, viewColumn);
        return;
    }

    if (mimeType?.startsWith('video/')) {
        await openVideoPreview(sourceUri, mimeType, viewColumn);
        return;
    }

    if (resourceType === 'rpyc') {
        await openRpycPreview(sourceUri, viewColumn);
        return;
    }

    if (resourceType === 'rpy') {
        await openScriptText(sourceUri, viewColumn);
        return;
    }

    await vscode.commands.executeCommand('vscode.open', sourceUri, {
        preview: true,
        viewColumn
    });
}

async function openScriptText(sourceUri, viewColumn = vscode.ViewColumn.Active) {
    let textDocument = await vscode.workspace.openTextDocument(sourceUri);
    textDocument = await applyConfiguredScriptLanguage(textDocument);

    await vscode.window.showTextDocument(textDocument, {
        preview: !shouldOpenTextPreviewInNewTab(),
        viewColumn,
        preserveFocus: false
    });
}

async function openRpycPreview(sourceUri, viewColumn = vscode.ViewColumn.Active) {
    const previewUri = getPreviewUriForSource(sourceUri);
    let textDocument = await vscode.workspace.openTextDocument(previewUri);
    textDocument = await applyConfiguredScriptLanguage(textDocument);

    await vscode.window.showTextDocument(textDocument, {
        preview: !shouldOpenTextPreviewInNewTab(),
        viewColumn,
        preserveFocus: false
    });
}

async function selectExportTarget(defaultName, saveLabel) {
    return vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(os.homedir(), defaultName)),
        saveLabel
    });
}

async function exportRpaEntry(archiveManager, entryUri) {
    const stat = await vscode.workspace.fs.stat(entryUri);
    if (stat.type !== vscode.FileType.File) {
        throw new Error('Export RPA Entry only supports files.');
    }

    const normalizedPath = String(entryUri.path).replace(/\/+$/, '');
    const defaultName = path.posix.basename(normalizedPath);
    const targetUri = await selectExportTarget(defaultName, 'Export File');

    if (!targetUri) {
        return;
    }

    await archiveManager.exportEntryFromVirtualUri(entryUri, targetUri);
    vscode.window.showInformationMessage(`Exported ${defaultName}.`);
}

async function exportRpaDirectory(archiveManager, directoryUri) {
    const stat = await vscode.workspace.fs.stat(directoryUri);
    if (stat.type !== vscode.FileType.Directory) {
        throw new Error('Export RPA Directory only supports directories.');
    }

    const defaultName = archiveManager.getExportBaseNameFromVirtualUri(directoryUri);
    const targetUri = await selectExportTarget(defaultName, 'Export Directory');

    if (!targetUri) {
        return;
    }

    const exportedRoot = await archiveManager.exportDirectoryFromVirtualUri(directoryUri, targetUri);
    vscode.window.showInformationMessage(`Exported directory to ${exportedRoot.fsPath}.`);
}

async function exportRpycAsRpy(sourceUri) {
    const stat = await vscode.workspace.fs.stat(sourceUri);
    if (stat.type !== vscode.FileType.File) {
        throw new Error('Export as RPY only supports files.');
    }

    if (!String(sourceUri.path).toLowerCase().endsWith('.rpyc')) {
        throw new Error('Export as RPY only supports .rpyc files.');
    }

    const defaultName = getRpyOutputName(sourceUri);
    const targetUri = await selectExportTarget(defaultName, 'Export as RPY');

    if (!targetUri) {
        return;
    }

    const decompiled = await decompileRpycSource(sourceUri);
    await vscode.workspace.fs.writeFile(targetUri, Buffer.from(decompiled, 'utf8'));
    vscode.window.showInformationMessage(`Exported ${defaultName}.`);
}

async function exportMediaFile(sourceUri) {
    const stat = await vscode.workspace.fs.stat(sourceUri);
    if (stat.type !== vscode.FileType.File) {
        throw new Error('Export only supports files.');
    }

    const defaultName = path.posix.basename(sourceUri.path);
    const targetUri = await selectExportTarget(defaultName, 'Export File');

    if (!targetUri) {
        return;
    }

    const bytes = await vscode.workspace.fs.readFile(sourceUri);
    await vscode.workspace.fs.writeFile(targetUri, bytes);
    vscode.window.showInformationMessage(`Exported ${defaultName}.`);
}

function registerTempMediaPath(tempPath) {
    const existingTimer = tempMediaPaths.get(tempPath);
    if (existingTimer) {
        clearTimeout(existingTimer);
    }

    const timer = setTimeout(async () => {
        tempMediaPaths.delete(tempPath);
        try {
            await fs.unlink(tempPath);
        } catch (_) {}
    }, TEMP_MEDIA_TTL_MS);

    tempMediaPaths.set(tempPath, timer);
}

async function cleanupTempMediaPaths() {
    const entries = Array.from(tempMediaPaths.entries());
    tempMediaPaths.clear();

    await Promise.all(entries.map(async ([tempPath, timer]) => {
        clearTimeout(timer);
        try {
            await fs.unlink(tempPath);
        } catch (_) {}
    }));
}

async function materializeMediaFile(sourceUri) {
    if (sourceUri.scheme === 'file') {
        return sourceUri;
    }

    const bytes = await vscode.workspace.fs.readFile(sourceUri);
    const defaultName = path.posix.basename(sourceUri.path);
    const tempPath = path.join(os.tmpdir(), `rpaexplorer-media-${Date.now()}-${Math.random().toString(36).slice(2)}-${defaultName}`);
    await fs.writeFile(tempPath, Buffer.from(bytes));
    registerTempMediaPath(tempPath);
    return vscode.Uri.file(tempPath);
}

async function openMediaInBrowser(sourceUri) {
    const externalUri = await materializeMediaFile(sourceUri);
    const htmlPath = path.join(os.tmpdir(), `rpaexplorer-media-browser-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    const mediaUrl = externalUri.toString(true);
    await fs.writeFile(htmlPath, `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${path.posix.basename(sourceUri.path)}</title>
    <style>
        html, body {
            margin: 0;
            width: 100%;
            height: 100%;
            background: #000;
        }
        body {
            display: flex;
            align-items: center;
            justify-content: center;
        }
        video {
            width: 100%;
            height: 100%;
        }
    </style>
</head>
<body>
    <video controls autoplay playsinline src="${mediaUrl}"></video>
</body>
</html>`);
    registerTempMediaPath(htmlPath);
    const opened = await vscode.env.openExternal(vscode.Uri.file(htmlPath));
    if (!opened) {
        throw new Error('Failed to open media in browser.');
    }
}

async function openMediaExternally(sourceUri) {
    const externalUri = await materializeMediaFile(sourceUri);
    const opened = await vscode.env.openExternal(externalUri);
    if (!opened) {
        throw new Error('Failed to open media in local player.');
    }
}

function bindMediaPreviewActions(panel, sourceUri) {
    const existingListener = mediaPreviewMessageListeners.get(panel);
    existingListener?.dispose();

    const listener = panel.webview.onDidReceiveMessage(async (message) => {
        try {
            if (message?.type !== 'mediaAction') {
                return;
            }

            if (message.command === 'openExternal') {
                await openMediaExternally(sourceUri);
                return;
            }

            if (message.command === 'openInBrowser') {
                await openMediaInBrowser(sourceUri);
                return;
            }

            if (message.command === 'export') {
                await exportMediaFile(sourceUri);
            }
        } catch (error) {
            vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        }
    });

    mediaPreviewMessageListeners.set(panel, listener);
    panel.onDidDispose(() => {
        listener.dispose();
        mediaPreviewMessageListeners.delete(panel);
    }, null, []);
}

async function activate(context) {
    const archiveManager = new ArchiveManager();
    const archiveProvider = new RpaBrowserProvider(archiveManager, {
        onArchiveListChanged: async (sourceUris) => {
            if (shouldPersistArchiveList()) {
                await persistArchiveList(context, sourceUris);
                return;
            }

            await clearPersistedArchiveList(context);
        }
    });
    const explorerView = {
        browserProvider: archiveProvider,
        treeView: null
    };

    await showWelcomePageOnFirstInstall(context);

    context.subscriptions.push(
        vscode.workspace.registerFileSystemProvider('rpa', new RpaFileSystemProvider(archiveManager), {
            isReadonly: true
        })
    );

    explorerView.treeView = vscode.window.createTreeView(RpaBrowserProvider.explorerViewId, {
        treeDataProvider: archiveProvider,
        ...createViewOptions('rpaexplorer.openRpaInExplorer')
    });
    context.subscriptions.push(explorerView.treeView);

    await restorePersistedArchiveList(context, archiveProvider);

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(async (event) => {
            if (event.affectsConfiguration(`rpaexplorer.${PERSIST_ARCHIVE_LIST_SETTING}`)) {
                if (shouldPersistArchiveList()) {
                    await persistArchiveList(context, archiveProvider.archiveUris);
                } else {
                    await clearPersistedArchiveList(context);
                }
            }

            if (event.affectsConfiguration(`rpaexplorer.${SCRIPT_LANGUAGE_MODE_SETTING}`)) {
                return;
            }
        })
    );

    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            RpaPreviewProvider.viewType,
            new RpaPreviewProvider(),
            {
                supportsMultipleEditorsPerDocument: true,
                webviewOptions: {
                    retainContextWhenHidden: true
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            RpycPreviewProvider.viewType,
            new RpycPreviewProvider(),
            {
                supportsMultipleEditorsPerDocument: true,
                webviewOptions: {
                    retainContextWhenHidden: true
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(
            RpycTextDocumentProvider.scheme,
            new RpycTextDocumentProvider()
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.openRpaInExplorer', async (input) => {
            try {
                const sourceUri = getSourceFileUri(input);
                assertFileUri(sourceUri);
                await revealRpaExplorerArchive(explorerView, sourceUri);
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.refreshRpaInBrowser', async (input) => {
            try {
                const sourceUri = getSourceFileUri(input);
                await archiveManager.refreshArchive(sourceUri);
                archiveProvider.refresh();
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.removeRpaFromBrowser', async (input) => {
            try {
                const sourceUri = getSourceFileUri(input);
                archiveProvider.removeArchive(sourceUri);
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.openArchiveEntry', async (uri) => {
            try {
                await openArchiveEntry(getRpaVirtualUri(uri), vscode.ViewColumn.Active);
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.openScriptText', async (uri) => {
            try {
                await openScriptText(getScriptSourceUri(uri), vscode.ViewColumn.Active);
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.openRpycPreview', async (uri) => {
            try {
                await openRpycPreview(getRpycSourceUri(uri), vscode.ViewColumn.Active);
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.exportRpaArchive', async (uri) => {
            try {
                const sourceUri = getSourceFileUri(uri);
                assertFileUri(sourceUri);

                const defaultName = path.basename(sourceUri.fsPath, path.extname(sourceUri.fsPath));
                const targetUri = await selectExportTarget(defaultName, 'Export Archive');

                if (!targetUri) {
                    return;
                }

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: `Exporting ${path.basename(sourceUri.fsPath)}`,
                    cancellable: false
                }, async () => {
                    await archiveManager.exportArchive(sourceUri, targetUri);
                });

                vscode.window.showInformationMessage(`Exported archive to ${targetUri.fsPath}.`);
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.exportRpaEntry', async (uri) => {
            try {
                await exportRpaEntry(archiveManager, getRpaVirtualUri(uri));
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.exportRpaDirectory', async (uri) => {
            try {
                await exportRpaDirectory(archiveManager, getRpaVirtualUri(uri));
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('rpaexplorer.exportRpycAsRpy', async (uri) => {
            try {
                await exportRpycAsRpy(getRpycSourceUri(uri));
            } catch (error) {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            }
        })
    );
}

async function deactivate() {
    await cleanupTempMediaPaths();
}

module.exports = {
    activate,
    deactivate
};
