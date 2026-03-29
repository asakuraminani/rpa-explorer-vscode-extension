let fileTypeModulePromise = null;

async function loadFileTypeModule() {
    fileTypeModulePromise ??= import('file-type');
    return fileTypeModulePromise;
}

function startsWithBytes(buffer, bytes) {
    if (buffer.length < bytes.length) {
        return false;
    }

    for (let index = 0; index < bytes.length; index += 1) {
        if (buffer[index] !== bytes[index]) {
            return false;
        }
    }

    return true;
}

function detectCustomType(buffer) {
    if (startsWithBytes(buffer, [0x52, 0x45, 0x4e, 0x50, 0x59])) {
        return 'rpyc';
    }

    if (buffer.length >= 2 && buffer[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(buffer[1])) {
        return 'zlib';
    }

    return null;
}

async function detectKnownFileInfo(buffer) {
    const customType = detectCustomType(buffer);
    if (customType) {
        return {
            ext: customType,
            mime: null
        };
    }

    const { fileTypeFromBuffer } = await loadFileTypeModule();
    const detected = await fileTypeFromBuffer(buffer);
    if (!detected?.ext) {
        return null;
    }

    return {
        ext: detected.ext === 'jpeg' ? 'jpg' : detected.ext,
        mime: detected.mime ?? null
    };
}

async function detectKnownType(buffer) {
    const detected = await detectKnownFileInfo(buffer);
    return detected?.ext ?? null;
}

function getExpectedTypeFromPath(entryPath) {
    const extension = String(entryPath).split('.').pop().toLowerCase();
    return extension === 'jpeg' ? 'jpg' : extension;
}

function countReadableBytes(buffer) {
    const length = Math.min(buffer.length, 256);
    if (length === 0) {
        return {
            printable: 0,
            length: 0
        };
    }

    let printable = 0;
    for (let index = 0; index < length; index += 1) {
        const value = buffer[index];
        if ((value >= 32 && value <= 126) || value === 9 || value === 10 || value === 13) {
            printable += 1;
        }
    }

    return {
        printable,
        length
    };
}

async function choosePreferredBuffer(raw, xored, expectedType) {
    const [rawType, xoredType] = await Promise.all([
        detectKnownType(raw),
        detectKnownType(xored)
    ]);

    if (xoredType && !rawType) {
        return xored;
    }

    if (rawType && !xoredType) {
        return raw;
    }

    if (rawType || xoredType) {
        if (xoredType === expectedType && rawType !== expectedType) {
            return xored;
        }

        if (rawType === expectedType && xoredType !== expectedType) {
            return raw;
        }

        return xored;
    }

    const rawReadable = countReadableBytes(raw);
    const xoredReadable = countReadableBytes(xored);

    if (xoredReadable.printable > rawReadable.printable && xoredReadable.printable > xoredReadable.length * 0.7) {
        return xored;
    }

    if (rawReadable.printable < rawReadable.length * 0.3 && xoredReadable.printable > xoredReadable.length * 0.3) {
        return xored;
    }

    return raw;
}

async function maybeDeobfuscate(entryBuffer, entryPath, key) {
    if (!key) {
        return entryBuffer;
    }

    const raw = entryBuffer instanceof Uint8Array ? entryBuffer : new Uint8Array(entryBuffer);
    const xored = new Uint8Array(raw.length);

    for (let index = 0; index < raw.length; index += 1) {
        const shift = (index % 4) * 8;
        const xorByte = (key >> shift) & 0xff;
        xored[index] = raw[index] ^ xorByte;
    }

    const expectedType = getExpectedTypeFromPath(entryPath);
    return choosePreferredBuffer(raw, xored, expectedType);
}

function applyPrefix(buffer, prefixBytes) {
    if (!prefixBytes || prefixBytes.length === 0) {
        return buffer;
    }

    const combined = new Uint8Array(prefixBytes.length + buffer.length);
    combined.set(prefixBytes, 0);
    combined.set(buffer, prefixBytes.length);
    return combined;
}

function validateEntryBounds(archiveLength, entry) {
    const start = Number(entry.offset);
    const size = Number(entry.rawSize ?? entry.size ?? 0);

    if (!Number.isSafeInteger(start) || start < 0) {
        throw new Error(`Invalid entry offset for "${entry.path}".`);
    }

    if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`Invalid entry size for "${entry.path}".`);
    }

    const end = start + size;
    if (!Number.isSafeInteger(end) || end < start || end > archiveLength) {
        throw new Error(`Entry "${entry.path}" exceeds archive bounds.`);
    }

    return {
        start,
        end
    };
}

async function decodeRpaEntryData(entryBuffer, entry, key) {
    const rawSlice = entryBuffer instanceof Uint8Array ? entryBuffer : new Uint8Array(entryBuffer);
    const deobfuscated = await maybeDeobfuscate(rawSlice, entry.path, key);
    return applyPrefix(deobfuscated, entry.prefixBytes);
}

module.exports = {
    decodeRpaEntryData,
    detectKnownFileInfo,
    detectKnownType,
    validateEntryBounds
};
