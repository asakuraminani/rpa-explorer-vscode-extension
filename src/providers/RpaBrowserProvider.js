const path = require('path');
const vscode = require('vscode');

const { normalizeArchivePath } = require('../core/rpaTree');

function getOpenFileCommand(resourceUri, label) {
    const extension = path.posix.extname(String(label).toLowerCase());
    if (extension === '.rpyc') {
        return {
            command: 'rpaexplorer.openRpycPreview',
            title: 'Open RPYC Preview',
            arguments: [resourceUri]
        };
    }

    if (extension === '.rpy') {
        return {
            command: 'rpaexplorer.openScriptText',
            title: 'Open Script Text',
            arguments: [resourceUri]
        };
    }

    return {
        command: 'rpaexplorer.openArchiveEntry',
        title: 'Open Archive File',
        arguments: [resourceUri]
    };
}

function parseUriList(value) {
    return String(value)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => {
            try {
                return vscode.Uri.parse(line);
            } catch (_) {
                return null;
            }
        })
        .filter(Boolean);
}

class RpaArchiveDropController {
    constructor(openCommand) {
        this.openCommand = openCommand;
        this.dropMimeTypes = ['text/uri-list'];
        this.dragMimeTypes = [];
    }

    async handleDrop(_target, dataTransfer) {
        const item = dataTransfer.get('text/uri-list');
        if (!item) {
            return;
        }

        const droppedUris = parseUriList(await item.asString())
            .filter((uri) => uri.scheme === 'file' && uri.path.toLowerCase().endsWith('.rpa'));

        for (const uri of droppedUris) {
            await vscode.commands.executeCommand(this.openCommand, uri);
        }
    }

    handleDrag() {}
}

function createViewOptions(openCommand) {
    return openCommand
        ? {
            showCollapseAll: true,
            dragAndDropController: new RpaArchiveDropController(openCommand)
        }
        : {
            showCollapseAll: true
        };
}

function dedupeArchiveUris(sourceUris) {
    const uniqueUris = new Map();
    for (const sourceUri of sourceUris) {
        if (!sourceUri) {
            continue;
        }

        uniqueUris.set(sourceUri.toString(), sourceUri);
    }

    return Array.from(uniqueUris.values());
}

class RpaBrowserNode {
    constructor(options) {
        Object.assign(this, options);
    }
}

class RpaBrowserProvider {
    static explorerViewId = 'unrpyc.explorerArchives';

    constructor(archiveManager, options = {}) {
        this.archiveManager = archiveManager;
        this._emitter = new vscode.EventEmitter();
        this.onDidChangeTreeData = this._emitter.event;
        this.archiveUris = [];
        this.onArchiveListChanged = options.onArchiveListChanged;
    }

    refresh() {
        this._emitter.fire();
    }

    setArchiveUris(sourceUris) {
        this.archiveUris = dedupeArchiveUris(sourceUris);
        this.refresh();
        this.onArchiveListChanged?.(this.archiveUris);
    }

    async addArchive(sourceUri, options = {}) {
        const nextArchiveUris = [
            sourceUri,
            ...this.archiveUris
        ];
        this.archiveUris = dedupeArchiveUris(nextArchiveUris);
        this.refresh();

        if (!options.skipPersist) {
            this.onArchiveListChanged?.(this.archiveUris);
        }

        this.archiveManager.getArchive(sourceUri)
            .then(() => {
                this.refresh();
            })
            .catch((error) => {
                vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
            });
    }

    removeArchive(sourceUri) {
        const key = sourceUri.toString();
        this.archiveUris = this.archiveUris.filter((uri) => uri.toString() !== key);
        this.refresh();
        this.onArchiveListChanged?.(this.archiveUris);
    }

    getArchiveNode(sourceUri) {
        return new RpaBrowserNode({
            kind: 'archive',
            sourceUri,
            label: path.basename(sourceUri.fsPath || sourceUri.path)
        });
    }

    getParent(element) {
        if (!element || element.kind === 'archive') {
            return undefined;
        }

        const archivePath = normalizeArchivePath(element.archivePath);
        const parentPath = path.posix.dirname(archivePath);
        if (!archivePath || parentPath === '.' || !parentPath) {
            return this.getArchiveNode(element.sourceUri);
        }

        const parentVirtualUri = this.archiveManager.getVirtualEntryUri(element.sourceUri, parentPath);
        return new RpaBrowserNode({
            kind: 'directory',
            sourceUri: element.sourceUri,
            archivePath: parentPath,
            virtualUri: parentVirtualUri,
            label: path.posix.basename(parentPath)
        });
    }

    async getTreeItem(element) {
        if (element.kind === 'archive') {
            const treeItem = new vscode.TreeItem(
                element.label,
                vscode.TreeItemCollapsibleState.Collapsed
            );
            treeItem.contextValue = 'rpaArchiveRoot';
            treeItem.resourceUri = element.sourceUri;
            treeItem.tooltip = element.sourceUri.fsPath || element.sourceUri.path;
            treeItem.iconPath = vscode.ThemeIcon.File;
            return treeItem;
        }

        if (element.kind === 'directory') {
            const treeItem = new vscode.TreeItem(
                element.label,
                vscode.TreeItemCollapsibleState.Collapsed
            );
            treeItem.contextValue = 'rpaDirectory';
            treeItem.resourceUri = element.virtualUri;
            treeItem.tooltip = element.archivePath;
            treeItem.iconPath = vscode.ThemeIcon.Folder;
            return treeItem;
        }

        const treeItem = new vscode.TreeItem(
            element.label,
            vscode.TreeItemCollapsibleState.None
        );
        treeItem.contextValue = element.label.toLowerCase().endsWith('.rpyc') ? 'rpaRpycFile' : 'rpaFile';
        treeItem.resourceUri = element.virtualUri;
        treeItem.tooltip = element.archivePath;
        treeItem.command = getOpenFileCommand(element.virtualUri, element.label);
        treeItem.iconPath = vscode.ThemeIcon.File;
        return treeItem;
    }

    async getChildren(element) {
        if (!element) {
            return this.archiveUris.map((sourceUri) => this.getArchiveNode(sourceUri));
        }

        if (element.kind === 'file') {
            return [];
        }

        const archive = await this.archiveManager.getArchive(element.sourceUri);
        const basePath = element.kind === 'archive' ? '' : normalizeArchivePath(element.archivePath);
        const children = archive.children.get(basePath);
        if (!children) {
            return [];
        }

        return Array.from(children.entries())
            .sort(([leftName, leftType], [rightName, rightType]) => {
                if (leftType !== rightType) {
                    return leftType === 'directory' ? -1 : 1;
                }
                return leftName.localeCompare(rightName);
            })
            .map(([name, type]) => {
                const archivePath = basePath ? `${basePath}/${name}` : name;
                const virtualUri = this.archiveManager.getVirtualEntryUri(element.sourceUri, archivePath);

                return new RpaBrowserNode({
                    kind: type === 'directory' ? 'directory' : 'file',
                    sourceUri: element.sourceUri,
                    archivePath,
                    virtualUri,
                    label: name
                });
            });
    }
}

module.exports = {
    RpaBrowserProvider,
    createViewOptions
};
