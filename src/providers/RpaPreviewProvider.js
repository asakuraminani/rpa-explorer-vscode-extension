const vscode = require('vscode');

const { CustomDocument } = require('./CustomDocument');

class RpaPreviewProvider {
    static viewType = 'rpaexplorer.rpaPreview';

    async openCustomDocument(uri) {
        return new CustomDocument(uri);
    }

    async resolveCustomEditor(document, webviewPanel) {
        try {
            await vscode.commands.executeCommand('rpaexplorer.openRpaInExplorer', document.uri);
        } finally {
            setTimeout(() => {
                try {
                    webviewPanel.dispose();
                } catch (_) {
                    // Ignore disposal races while redirecting to the selected archive view.
                }
            }, 0);
        }
    }
}

module.exports = {
    RpaPreviewProvider
};
