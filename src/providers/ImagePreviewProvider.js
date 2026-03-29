const path = require('path');
const vscode = require('vscode');

const { detectKnownType } = require('../core/rpaFileHelper');

class ImagePreviewProvider {
    static async open(panel, uri) {
        const bytes = await vscode.workspace.fs.readFile(uri);
        const mimeType = await getImageMimeType(uri, bytes);
        if (!mimeType) {
            throw new Error('The selected file is not a supported image.');
        }

        panel.title = path.posix.basename(uri.path);
        ensureImagePreviewHtml(panel);
        panel.webview.postMessage({
            type: 'image',
            fileName: panel.title,
            mimeType,
            bytes: Array.from(bytes)
        });
    }
}

async function getImageMimeType(uri, bytes) {
    const detectedType = await detectKnownType(bytes);
    const detectedMimeType = getMimeTypeFromType(detectedType);
    if (detectedMimeType) {
        return detectedMimeType;
    }

    if (looksLikeSvg(bytes)) {
        return 'image/svg+xml';
    }

    const extension = path.posix.extname(String(uri.path).toLowerCase());
    return getMimeTypeFromType(extension.startsWith('.') ? extension.slice(1) : extension);
}

function getMimeTypeFromType(type) {
    switch (type) {
        case 'png':
            return 'image/png';
        case 'jpg':
        case 'jpeg':
            return 'image/jpeg';
        case 'gif':
            return 'image/gif';
        case 'webp':
            return 'image/webp';
        case 'bmp':
            return 'image/bmp';
        case 'svg':
            return 'image/svg+xml';
        case 'ico':
            return 'image/x-icon';
        case 'avif':
            return 'image/avif';
        default:
            return null;
    }
}

function looksLikeSvg(bytes) {
    const text = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 2048))).toString('utf8').trimStart().toLowerCase();
    return text.includes('<svg') || (text.startsWith('<?xml') && text.includes('<svg'));
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function ensureImagePreviewHtml(panel) {
    if (panel.webview.html) {
        return;
    }

    const nonce = getNonce();
    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Image Preview</title>
    <style>
        html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            background: #1e1e1e;
        }
        body {
            display: flex;
            align-items: center;
            justify-content: center;
            overflow: hidden;
        }
        img {
            max-width: 100%;
            max-height: 100%;
            object-fit: contain;
        }
    </style>
</head>
<body>
    <img id="preview" alt="">
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const image = document.getElementById('preview');
        let currentUrl = null;

        window.addEventListener('message', (event) => {
            const message = event.data;
            if (!message || message.type !== 'image') {
                return;
            }

            if (currentUrl) {
                URL.revokeObjectURL(currentUrl);
            }

            const bytes = new Uint8Array(message.bytes);
            const blob = new Blob([bytes], { type: message.mimeType });
            currentUrl = URL.createObjectURL(blob);
            image.src = currentUrl;
            image.alt = message.fileName;
            document.title = message.fileName;
        });

        window.addEventListener('unload', () => {
            if (currentUrl) {
                URL.revokeObjectURL(currentUrl);
            }
        }, { once: true });
    </script>
</body>
</html>`;
}

function getNonce() {
    return `${Date.now()}${Math.random().toString(36).slice(2)}`;
}

module.exports = {
    ImagePreviewProvider
};
