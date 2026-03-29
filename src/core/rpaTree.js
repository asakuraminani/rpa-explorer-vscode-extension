function normalizeArchivePath(inputPath = '') {
    return String(inputPath).replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/$/, '');
}

function shouldExposeInMountedTree(archivePath) {
    const normalized = normalizeArchivePath(archivePath);
    return normalized !== '.vscode' && !normalized.startsWith('.vscode/');
}

function buildArchiveIndex(entries) {
    const directories = new Set(['']);
    const files = new Map();
    const children = new Map();

    function ensureDirectory(dirPath) {
        const normalized = normalizeArchivePath(dirPath);
        directories.add(normalized);
        if (!children.has(normalized)) {
            children.set(normalized, new Map());
        }
    }

    function addChild(parentPath, name, type) {
        ensureDirectory(parentPath);
        children.get(parentPath).set(name, type);
    }

    ensureDirectory('');

    for (const entry of entries) {
        const normalizedPath = normalizeArchivePath(entry.path);
        if (!shouldExposeInMountedTree(normalizedPath)) {
            continue;
        }

        const parts = normalizedPath.split('/').filter(Boolean);
        const fileName = parts.pop();

        let currentPath = '';
        for (const part of parts) {
            const parentPath = currentPath;
            currentPath = currentPath ? `${currentPath}/${part}` : part;
            ensureDirectory(currentPath);
            addChild(parentPath, part, 'directory');
        }

        files.set(normalizedPath, {
            ...entry,
            path: normalizedPath
        });
        addChild(currentPath, fileName, 'file');
    }

    return {
        directories,
        files,
        children
    };
}

module.exports = {
    normalizeArchivePath,
    buildArchiveIndex,
    shouldExposeInMountedTree
};
