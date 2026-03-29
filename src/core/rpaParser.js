const { getFflate, getPickleParser } = require('./moduleLoader');

function createHeaderText(buffer, maxHeaderSize = 8192) {
    const headerBytes = buffer.slice(0, Math.min(buffer.length, maxHeaderSize));
    return new TextDecoder().decode(headerBytes);
}

function getPrefixBytes(prefix) {
    if (!prefix) {
        return null;
    }

    if (prefix instanceof Uint8Array) {
        return prefix;
    }

    if (Array.isArray(prefix)) {
        return Uint8Array.from(prefix.map((value) => Number(value) & 0xff));
    }

    if (typeof prefix === 'string') {
        return Uint8Array.from([...prefix].map((char) => char.charCodeAt(0) & 0xff));
    }

    return null;
}

function toSafeArchiveNumber(value, label, entryPath) {
    const numericValue = typeof value === 'bigint' ? Number(value) : Number(value);
    if (!Number.isSafeInteger(numericValue) || numericValue < 0) {
        throw new Error(`Invalid ${label} for entry "${entryPath}".`);
    }

    return numericValue;
}

function parseRpaHeader(input, archiveLength = null) {
    const buffer = input instanceof Uint8Array ? input : new Uint8Array(input);
    const headerText = createHeaderText(buffer);
    const firstLine = headerText.split('\n')[0].trim();
    const parts = firstLine.split(/\s+/);

    if (parts.length < 2) {
        throw new Error('Invalid RPA header.');
    }

    let version;
    if (parts[0] === 'RPA-3.0') {
        version = 3.0;
    } else if (parts[0] === 'RPA-3.2') {
        version = 3.2;
    } else if (parts[0]?.startsWith('RPA-3')) {
        throw new Error(`Unsupported RPA version: ${parts[0]}.`);
    } else {
        throw new Error('Not a valid RPA-3.x file.');
    }

    const indexOffset = Number.parseInt(parts[1], 16);
    const maxArchiveLength = archiveLength ?? buffer.length;
    if (!Number.isSafeInteger(indexOffset) || indexOffset < 0 || indexOffset > maxArchiveLength) {
        throw new Error('Invalid index offset.');
    }

    let key = 0;
    const keyStartIndex = version === 3.2 ? 3 : 2;
    for (let i = keyStartIndex; i < parts.length; i += 1) {
        const value = Number.parseInt(parts[i], 16);
        if (!Number.isNaN(value)) {
            key ^= value;
        }
    }
    key >>>= 0;

    return {
        key,
        version,
        indexOffset,
        header: firstLine
    };
}

async function parseRpaIndex(compressedIndexBytes, key) {
    const compressed = compressedIndexBytes instanceof Uint8Array
        ? compressedIndexBytes
        : new Uint8Array(compressedIndexBytes);

    const { unzlibSync } = await getFflate();
    let decompressed;
    try {
        decompressed = unzlibSync(compressed);
    } catch (error) {
        throw new Error(`Index decompression failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    const { Parser } = await getPickleParser();
    const parser = new Parser();
    let data;
    try {
        data = parser.parse(decompressed);
    } catch (error) {
        throw new Error(`Pickle parsing failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    let fileEntries = [];
    if (data instanceof Map) {
        data.forEach((value, entryPath) => {
            fileEntries.push([entryPath, value]);
        });
    } else if (data && typeof data === 'object') {
        fileEntries = Object.entries(data);
    } else {
        throw new Error(`Unexpected pickle result type: ${typeof data}`);
    }

    const entries = [];

    for (const [entryPath, fileList] of fileEntries) {
        if (!Array.isArray(fileList) || fileList.length === 0) {
            continue;
        }

        let item = fileList[0];
        if (!Array.isArray(item) && fileList.length >= 2 && ['number', 'bigint'].includes(typeof fileList[0])) {
            item = fileList;
        }

        if (!Array.isArray(item) || item.length < 2) {
            continue;
        }

        let offset = item[0];
        let length = item[1];
        const prefixBytes = getPrefixBytes(item[2]);

        if (key !== 0) {
            const keyBigInt = BigInt(key);
            const offsetBigInt = typeof offset === 'bigint' ? offset : BigInt(offset);
            const lengthBigInt = typeof length === 'bigint' ? length : BigInt(length);
            offset = offsetBigInt ^ keyBigInt;
            length = lengthBigInt ^ keyBigInt;
        }

        const safeOffset = toSafeArchiveNumber(offset, 'offset', entryPath);
        const safeLength = toSafeArchiveNumber(length, 'size', entryPath);

        entries.push({
            path: String(entryPath),
            offset: safeOffset,
            size: safeLength,
            rawSize: safeLength,
            prefixBytes
        });
    }

    entries.sort((left, right) => left.path.localeCompare(right.path));
    return entries;
}

async function parseRpaParts(headerInput, compressedIndexInput, archiveLength = null) {
    const parsedHeader = parseRpaHeader(headerInput, archiveLength);
    const entries = await parseRpaIndex(compressedIndexInput, parsedHeader.key);

    return {
        ...parsedHeader,
        entries
    };
}

async function parseRpaBuffer(input) {
    const buffer = input instanceof Uint8Array ? input : new Uint8Array(input);
    const parsedHeader = parseRpaHeader(buffer, buffer.length);
    const entries = await parseRpaIndex(buffer.slice(parsedHeader.indexOffset), parsedHeader.key);

    return {
        ...parsedHeader,
        entries
    };
}

module.exports = {
    parseRpaBuffer,
    parseRpaHeader,
    parseRpaIndex,
    parseRpaParts
};
