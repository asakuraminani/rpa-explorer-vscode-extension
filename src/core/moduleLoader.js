const { createRequire } = require('module');
const { pathToFileURL } = require('url');

const requireFromHere = createRequire(__filename);

let fflateModulePromise;
let pickleParserModulePromise;
let unrpycBrowserModulePromise;

async function importResolvedModule(name) {
    const resolvedPath = requireFromHere.resolve(name);
    return import(pathToFileURL(resolvedPath).href);
}

async function getFflate() {
    if (!fflateModulePromise) {
        fflateModulePromise = Promise.resolve(requireFromHere('fflate'));
    }

    return fflateModulePromise;
}

async function getPickleParser() {
    if (!pickleParserModulePromise) {
        pickleParserModulePromise = Promise.resolve(requireFromHere('pickleparser'));
    }

    return pickleParserModulePromise;
}

async function getUnrpycBrowser() {
    if (!unrpycBrowserModulePromise) {
        unrpycBrowserModulePromise = importResolvedModule('unrpyc-pure/browser');
    }

    return unrpycBrowserModulePromise;
}

module.exports = {
    getFflate,
    getPickleParser,
    getUnrpycBrowser
};
