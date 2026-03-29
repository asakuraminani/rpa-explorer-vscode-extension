const fs = require('fs/promises');
const path = require('path');
const vscode = require('vscode');

const { parseRpaHeader, parseRpaIndex } = require('./rpaParser');
const { decodeRpaEntryData, validateEntryBounds } = require('./rpaFileHelper');
const { buildArchiveIndex, normalizeArchivePath, shouldExposeInMountedTree } = require('./rpaTree');

const MAX_BUFFER_LENGTH = 0x7fffffff;

class ArchiveManager {
    constructor() {
        this.cache = new Map();
        this.loadingArchives = new Map();
    }

    getCacheKey(sourceUri) {
        return sourceUri.toString();
    }

    getSourceFingerprint(sourceStat) {
        return `${sourceStat.mtime}:${sourceStat.size}`;
    }

    clearCacheForSourceUri(sourceUri) {
        const cacheKey = this.getCacheKey(sourceUri);
        this.cache.delete(cacheKey);
        this.loadingArchives.delete(cacheKey);
    }

    getSourceUriFromVirtualUri(uri) {
        const params = new URLSearchParams(uri.query);
        const source = params.get('source');
        if (!source) {
            throw new Error('Missing source archive reference.');
        }

        return vscode.Uri.parse(source);
    }

    getVirtualEntryUri(sourceUri, archivePath) {
        return vscode.Uri.from({
            scheme: 'rpa',
            path: `/${normalizeArchivePath(archivePath)}`,
            query: `source=${encodeURIComponent(sourceUri.toString())}`
        });
    }

    getExportBaseNameFromVirtualUri(virtualUri) {
        const normalizedPath = normalizeArchivePath(virtualUri.path);
        if (normalizedPath) {
            return path.posix.basename(normalizedPath);
        }

        const sourceUri = this.getSourceUriFromVirtualUri(virtualUri);
        const archiveName = path.basename(sourceUri.fsPath || sourceUri.path);
        return archiveName.replace(/\.rpa$/i, '') || archiveName;
    }

    async statSourceArchive(sourceUri) {
        const sourceStat = await vscode.workspace.fs.stat(sourceUri);
        if (sourceStat.type !== vscode.FileType.File) {
            throw new Error('This command only supports local .rpa files.');
        }

        return sourceStat;
    }

    getCachedArchive(cacheKey, sourceFingerprint) {
        const cached = this.cache.get(cacheKey);
        if (cached?.sourceFingerprint === sourceFingerprint) {
            return cached;
        }

        if (cached) {
            this.cache.delete(cacheKey);
        }

        return null;
    }

    getLocalArchivePath(sourceUri) {
        if (!sourceUri || sourceUri.scheme !== 'file') {
            throw new Error('This command only supports local .rpa files.');
        }

        return sourceUri.fsPath || sourceUri.path;
    }

    async openArchiveHandle(sourceUri) {
        return fs.open(this.getLocalArchivePath(sourceUri), 'r');
    }

    async readBytesFromHandle(fileHandle, offset, length, label = 'archive data') {
        if (!Number.isSafeInteger(offset) || offset < 0) {
            throw new Error(`Invalid ${label} offset.`);
        }

        if (!Number.isSafeInteger(length) || length < 0) {
            throw new Error(`Invalid ${label} length.`);
        }

        if (length === 0) {
            return new Uint8Array();
        }

        if (length > MAX_BUFFER_LENGTH) {
            throw new Error(`${label} is too large to load into memory.`);
        }

        const buffer = new Uint8Array(length);
        let totalBytesRead = 0;

        while (totalBytesRead < length) {
            const { bytesRead } = await fileHandle.read(
                buffer,
                totalBytesRead,
                length - totalBytesRead,
                offset + totalBytesRead
            );

            if (bytesRead === 0) {
                throw new Error(`Unexpected end of file while reading ${label}.`);
            }

            totalBytesRead += bytesRead;
        }

        return buffer;
    }

    async loadArchive(sourceUri, sourceStat, sourceFingerprint) {
        const fileHandle = await this.openArchiveHandle(sourceUri);

        try {
            const headerBytes = await this.readBytesFromHandle(
                fileHandle,
                0,
                Math.min(sourceStat.size, 8192),
                'RPA header'
            );

            const parsedHeader = parseRpaHeader(headerBytes, sourceStat.size);

            const compressedIndexBytes = await this.readBytesFromHandle(
                fileHandle,
                parsedHeader.indexOffset,
                sourceStat.size - parsedHeader.indexOffset,
                'RPA index'
            );

            const entries = await parseRpaIndex(compressedIndexBytes, parsedHeader.key);
            const index = buildArchiveIndex(entries);

            return {
                sourceUri,
                sourceFingerprint,
                sourceMtime: sourceStat.mtime,
                sourceSize: sourceStat.size,
                ...parsedHeader,
                entries,
                ...index
            };
        } finally {
            await fileHandle.close();
        }
    }

    async getArchive(sourceUri) {
        const cacheKey = this.getCacheKey(sourceUri);
        const sourceStat = await this.statSourceArchive(sourceUri);
        const sourceFingerprint = this.getSourceFingerprint(sourceStat);
        const cachedArchive = this.getCachedArchive(cacheKey, sourceFingerprint);
        if (cachedArchive) {
            return cachedArchive;
        }

        const pending = this.loadingArchives.get(cacheKey);
        if (pending?.sourceFingerprint === sourceFingerprint) {
            return pending.promise;
        }

        this.clearCacheForSourceUri(sourceUri);

        const promise = this.loadArchive(sourceUri, sourceStat, sourceFingerprint);
        this.loadingArchives.set(cacheKey, {
            sourceFingerprint,
            promise
        });

        try {
            const archive = await promise;
            this.cache.set(cacheKey, archive);
            return archive;
        } finally {
            const current = this.loadingArchives.get(cacheKey);
            if (current?.promise === promise) {
                this.loadingArchives.delete(cacheKey);
            }
        }
    }

    async refreshArchive(sourceUri) {
        this.clearCacheForSourceUri(sourceUri);
        return this.getArchive(sourceUri);
    }

    async statVirtualUri(uri) {
        const sourceUri = this.getSourceUriFromVirtualUri(uri);
        const archive = await this.getArchive(sourceUri);
        const archivePath = normalizeArchivePath(uri.path);

        if (archivePath && !shouldExposeInMountedTree(archivePath)) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }

        if (!archivePath) {
            return {
                type: vscode.FileType.Directory,
                ctime: 0,
                mtime: archive.sourceMtime,
                size: 0
            };
        }

        if (archive.files.has(archivePath)) {
            const entry = archive.files.get(archivePath);
            return {
                type: vscode.FileType.File,
                ctime: 0,
                mtime: archive.sourceMtime,
                size: entry.size ?? entry.rawSize ?? 0
            };
        }

        if (archive.directories.has(archivePath)) {
            return {
                type: vscode.FileType.Directory,
                ctime: 0,
                mtime: archive.sourceMtime,
                size: 0
            };
        }

        throw vscode.FileSystemError.FileNotFound(uri);
    }

    async readDirectory(uri) {
        const sourceUri = this.getSourceUriFromVirtualUri(uri);
        const archive = await this.getArchive(sourceUri);
        const archivePath = normalizeArchivePath(uri.path);

        if (archivePath && !shouldExposeInMountedTree(archivePath)) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }

        const children = archive.children.get(archivePath);

        if (!children) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }

        return Array.from(children.entries())
            .sort(([leftName, leftType], [rightName, rightType]) => {
                if (leftType !== rightType) {
                    return leftType === 'directory' ? -1 : 1;
                }
                return leftName.localeCompare(rightName);
            })
            .map(([name, type]) => [name, type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File]);
    }

    async readEntryBytes(entry, archive, fileHandle = null) {
        const { start, end } = validateEntryBounds(archive.sourceSize, entry);
        const ownHandle = fileHandle ? null : await this.openArchiveHandle(archive.sourceUri);
        const handle = fileHandle ?? ownHandle;

        try {
            const rawBytes = await this.readBytesFromHandle(handle, start, end - start, `entry "${entry.path}"`);
            return decodeRpaEntryData(rawBytes, entry, archive.key);
        } finally {
            await ownHandle?.close();
        }
    }

    async readFile(uri) {
        const sourceUri = this.getSourceUriFromVirtualUri(uri);
        const archivePath = normalizeArchivePath(uri.path);

        if (archivePath && !shouldExposeInMountedTree(archivePath)) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }

        const archive = await this.getArchive(sourceUri);
        const entry = archive.files.get(archivePath);

        if (!entry) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }

        return this.readEntryBytes(entry, archive);
    }

    async exportArchive(sourceUri, targetFolderUri) {
        const archive = await this.getArchive(sourceUri);
        const fileHandle = await this.openArchiveHandle(sourceUri);

        try {
            for (const entry of archive.entries) {
                const normalizedPath = normalizeArchivePath(entry.path);
                const parentPath = path.posix.dirname(normalizedPath);
                const fileUri = vscode.Uri.joinPath(targetFolderUri, ...normalizedPath.split('/'));
                if (parentPath && parentPath !== '.') {
                    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(targetFolderUri, ...parentPath.split('/')));
                }
                const bytes = await this.readEntryBytes(entry, archive, fileHandle);
                await vscode.workspace.fs.writeFile(fileUri, bytes);
            }
        } finally {
            await fileHandle.close();
        }
    }

    async exportEntryFromVirtualUri(virtualUri, targetFileUri) {
        const bytes = await this.readFile(virtualUri);
        await vscode.workspace.fs.writeFile(targetFileUri, bytes);
    }

    async exportDirectoryFromVirtualUri(virtualUri, targetDirectoryUri) {
        const stat = await this.statVirtualUri(virtualUri);
        if (stat.type !== vscode.FileType.Directory) {
            throw new Error('Export RPA Directory only supports directories.');
        }

        const sourceUri = this.getSourceUriFromVirtualUri(virtualUri);
        const archive = await this.getArchive(sourceUri);
        const directoryPath = normalizeArchivePath(virtualUri.path);
        const targetRootUri = targetDirectoryUri;

        await vscode.workspace.fs.createDirectory(targetRootUri);

        const fileHandle = await this.openArchiveHandle(sourceUri);

        try {
            for (const entry of archive.entries) {
                const normalizedPath = normalizeArchivePath(entry.path);
                if (!shouldExposeInMountedTree(normalizedPath)) {
                    continue;
                }

                if (directoryPath && normalizedPath !== directoryPath && !normalizedPath.startsWith(`${directoryPath}/`)) {
                    continue;
                }

                const relativePath = directoryPath
                    ? normalizedPath.slice(directoryPath.length + 1)
                    : normalizedPath;

                if (!relativePath) {
                    continue;
                }

                const pathParts = relativePath.split('/').filter(Boolean);
                const fileUri = vscode.Uri.joinPath(targetRootUri, ...pathParts);
                const parentParts = pathParts.slice(0, -1);
                if (parentParts.length > 0) {
                    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(targetRootUri, ...parentParts));
                }

                const bytes = await this.readEntryBytes(entry, archive, fileHandle);
                await vscode.workspace.fs.writeFile(fileUri, bytes);
            }
        } finally {
            await fileHandle.close();
        }

        return targetRootUri;
    }
}

module.exports = {
    ArchiveManager
};
