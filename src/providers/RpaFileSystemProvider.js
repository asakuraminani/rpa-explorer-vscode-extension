const vscode = require('vscode');

class RpaFileSystemProvider {
    constructor(archiveManager) {
        this.archiveManager = archiveManager;
        this._emitter = new vscode.EventEmitter();
        this.onDidChangeFile = this._emitter.event;
    }

    watch() {
        return new vscode.Disposable(() => {});
    }

    async stat(uri) {
        return this.archiveManager.statVirtualUri(uri);
    }

    async readDirectory(uri) {
        return this.archiveManager.readDirectory(uri);
    }

    async readFile(uri) {
        return this.archiveManager.readFile(uri);
    }

    createDirectory() {
        throw vscode.FileSystemError.NoPermissions('RPA archives are read-only.');
    }

    writeFile() {
        throw vscode.FileSystemError.NoPermissions('RPA archives are read-only.');
    }

    delete() {
        throw vscode.FileSystemError.NoPermissions('RPA archives are read-only.');
    }

    rename() {
        throw vscode.FileSystemError.NoPermissions('RPA archives are read-only.');
    }
}

module.exports = {
    RpaFileSystemProvider
};
