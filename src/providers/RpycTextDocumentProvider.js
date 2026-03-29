const path = require('path');
const vscode = require('vscode');

const { getUnrpycBrowser } = require('../core/moduleLoader');

function getSourceUriFromPreviewUri(uri) {
    const params = new URLSearchParams(uri.query);
    const source = params.get('source');
    if (!source) {
        throw new Error('Missing RPYC source reference.');
    }

    return vscode.Uri.parse(source);
}

function getPreviewUriForSource(sourceUri) {
    return vscode.Uri.from({
        scheme: 'rpaexplorer-preview',
        path: sourceUri.path,
        query: `source=${encodeURIComponent(sourceUri.toString())}`
    });
}

function getRpyOutputName(sourceUri) {
    return path.basename(sourceUri.path).replace(/\.rpyc$/i, '.rpy');
}

async function decompileRpycSource(sourceUri) {
    const bytes = await vscode.workspace.fs.readFile(sourceUri);
    const { decompileRpyc } = await getUnrpycBrowser();
    return decompileRpyc(bytes, {
        relativePath: getRpyOutputName(sourceUri)
    });
}

class RpycTextDocumentProvider {
    static scheme = 'rpaexplorer-preview';

    constructor() {
        this._emitter = new vscode.EventEmitter();
        this.onDidChange = this._emitter.event;
    }

    async provideTextDocumentContent(uri) {
        const sourceUri = getSourceUriFromPreviewUri(uri);
        return decompileRpycSource(sourceUri);
    }
}

module.exports = {
    RpycTextDocumentProvider,
    decompileRpycSource,
    getPreviewUriForSource,
    getRpyOutputName,
    getSourceUriFromPreviewUri
};
