const path = require('path');

class MediaPreviewProvider {
    static async open(panel, vscode, uri, mimeType, kind) {
        const fileName = path.posix.basename(uri.path);
        ensureMediaPreviewHtml(panel);
        panel.title = fileName;

        const bytes = await vscode.workspace.fs.readFile(uri);
        panel.webview.postMessage({
            type: 'media',
            fileName,
            mimeType,
            kind,
            bytes: Array.from(bytes),
            actions: kind === 'video'
        });
    }
}

function ensureMediaPreviewHtml(panel) {
    if (panel.webview.html) {
        return;
    }

    const nonce = getNonce();
    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src ${panel.webview.cspSource} blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Media Preview</title>
    <style>
        html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            background: #1e1e1e;
            color: #cccccc;
            font-family: sans-serif;
        }
        body {
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .container {
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 12px;
            padding: 16px;
            box-sizing: border-box;
        }
        video, audio {
            max-width: 100%;
        }
        video {
            max-height: calc(100vh - 96px);
        }
        .hint {
            font-size: 12px;
            opacity: 0.8;
            text-align: center;
        }
        .actions {
            display: flex;
            gap: 8px;
            flex-wrap: wrap;
            justify-content: center;
        }
        .actions[hidden] {
            display: none;
        }
        button {
            border: 1px solid rgba(255, 255, 255, 0.16);
            background: #2a2d2e;
            color: inherit;
            padding: 6px 12px;
            border-radius: 6px;
            cursor: pointer;
        }
        button:hover {
            background: #323537;
        }
    </style>
</head>
<body>
    <div class="container">
        <audio id="audioPlayer" controls hidden></audio>
        <video id="videoPlayer" controls playsinline hidden></video>
        <div id="videoActions" class="actions" hidden>
            <button type="button" id="openLocalPlayerButton">Open in Local Player</button>
            <button type="button" id="openBrowserButton">Open in Browser</button>
            <button type="button" id="exportButton">Export</button>
        </div>
        <div class="hint">If playback fails, the media codec may not be supported by the VS Code webview runtime.</div>
    </div>
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        let currentUrl = null;
        let canUseVideoActions = false;
        let mediaRequestId = 0;
        const audioPlayer = document.getElementById('audioPlayer');
        const videoPlayer = document.getElementById('videoPlayer');
        const videoActions = document.getElementById('videoActions');
        const openLocalPlayerButton = document.getElementById('openLocalPlayerButton');
        const openBrowserButton = document.getElementById('openBrowserButton');
        const exportButton = document.getElementById('exportButton');

        function clearPlayer(player) {
            player.pause();
            player.removeAttribute('src');
            player.load();
            player.hidden = true;
        }

        function revokeCurrentUrl() {
            if (currentUrl) {
                URL.revokeObjectURL(currentUrl);
                currentUrl = null;
            }
        }

        function postAction(command) {
            if (!canUseVideoActions) {
                return;
            }
            vscode.postMessage({ type: 'mediaAction', command });
        }

        openLocalPlayerButton.addEventListener('click', () => postAction('openExternal'));
        openBrowserButton.addEventListener('click', () => postAction('openInBrowser'));
        exportButton.addEventListener('click', () => postAction('export'));

        videoPlayer.addEventListener('error', () => {
            revokeCurrentUrl();
            if (canUseVideoActions) {
                videoPlayer.hidden = true;
            }
        });

        window.addEventListener('message', (event) => {
            const message = event.data;
            if (!message || message.type !== 'media') {
                return;
            }

            mediaRequestId += 1;
            const requestId = mediaRequestId;
            const previousUrl = currentUrl;
            const player = message.kind === 'audio' ? audioPlayer : videoPlayer;
            const otherPlayer = message.kind === 'audio' ? videoPlayer : audioPlayer;
            const bytes = new Uint8Array(message.bytes);
            const blob = new Blob([bytes], { type: message.mimeType });
            const nextUrl = URL.createObjectURL(blob);

            canUseVideoActions = Boolean(message.actions);
            videoActions.hidden = !canUseVideoActions;
            clearPlayer(otherPlayer);

            const finalizeSwap = () => {
                if (requestId !== mediaRequestId) {
                    URL.revokeObjectURL(nextUrl);
                    return;
                }

                if (previousUrl && previousUrl !== nextUrl) {
                    URL.revokeObjectURL(previousUrl);
                }
                currentUrl = nextUrl;
                player.hidden = false;
            };

            player.src = nextUrl;
            if (message.kind === 'video') {
                player.addEventListener('loadeddata', finalizeSwap, { once: true });
            } else {
                finalizeSwap();
            }

            document.title = message.fileName;
        });

        window.addEventListener('unload', () => {
            revokeCurrentUrl();
        }, { once: true });
    </script>
</body>
</html>`;
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getNonce() {
    return `${Date.now()}${Math.random().toString(36).slice(2)}`;
}

module.exports = {
    MediaPreviewProvider
};
