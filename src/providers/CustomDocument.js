const vscode = require('vscode');

class CustomDocument {
    constructor(uri) {
        this.uri = uri;
        this._onDidDispose = new vscode.EventEmitter();
        this.onDidDispose = this._onDidDispose.event;
    }

    dispose() {
        this._onDidDispose.fire();
        this._onDidDispose.dispose();
    }
}

module.exports = {
    CustomDocument
};
