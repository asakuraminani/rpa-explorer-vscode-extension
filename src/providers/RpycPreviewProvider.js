const vscode = require('vscode');

const { applyConfiguredScriptLanguage } = require('../core/scriptLanguage');
const { CustomDocument } = require('./CustomDocument');
const { getPreviewUriForSource } = require('./RpycTextDocumentProvider');

class RpycPreviewProvider {
    static viewType = 'rpaexplorer.rpycPreview';

    async openCustomDocument(uri) {
        return new CustomDocument(uri);
    }

    async resolveCustomEditor(document, webviewPanel) {
        const previewUri = getPreviewUriForSource(document.uri);

        try {
            let textDocument = await vscode.workspace.openTextDocument(previewUri);
            textDocument = await applyConfiguredScriptLanguage(textDocument);

            await vscode.window.showTextDocument(textDocument, {
                preview: true,
                viewColumn: webviewPanel.viewColumn,
                preserveFocus: false
            });
        } finally {
            setTimeout(() => {
                try {
                    webviewPanel.dispose();
                } catch (_) {
                    // Ignore disposal races while redirecting to the text editor.
                }
            }, 0);
        }
    }
}

module.exports = {
    RpycPreviewProvider
};
