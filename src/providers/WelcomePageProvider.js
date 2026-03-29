const crypto = require('crypto');
const vscode = require('vscode');

const LEGACY_WELCOME_SHOWN_KEY = 'welcomePage.shown';
const WELCOME_SHOWN_VERSION_KEY = 'welcomePage.shownVersion';
const DO_NOT_SHOW_AGAIN_KEY = 'welcomePage.doNotShowAgain';
const { version, publisher, name, contributes } = require('../../package.json');

function createNonce() {
    return crypto.randomBytes(16).toString('base64');
}

function escapeHtml(value) {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function getWelcomeVersionTag() {
    return String(version);
}

function getSettingLabel(key) {
    return key
        .replace(/^rpaexplorer\./, '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/^./, (char) => char.toUpperCase());
}

function getConfigurationProperties() {
    return contributes?.configuration?.properties ?? {};
}

function isSupportedWelcomeSetting(key, definition) {
    if (!key.startsWith('rpaexplorer.') || !definition) {
        return false;
    }

    if (definition.type === 'boolean') {
        return true;
    }

    return definition.type === 'string' && Array.isArray(definition.enum) && definition.enum.length > 0;
}

function getOrderedWelcomeSettingEntries() {
    const properties = getConfigurationProperties();

    return Object.keys(properties)
        .filter((key) => isSupportedWelcomeSetting(key, properties[key]))
        .map((key) => [key, properties[key]]);
}

function getWelcomeSettings() {
    return getOrderedWelcomeSettingEntries()
        .map(([key, definition]) => ({
            key,
            type: definition.type,
            label: getSettingLabel(key),
            description: definition.description ?? key,
            defaultValue: definition.default,
            enumValues: Array.isArray(definition.enum) ? definition.enum : [],
            enumDescriptions: Array.isArray(definition.enumDescriptions) ? definition.enumDescriptions : []
        }));
}

function getWelcomeSettingKeys() {
    return getWelcomeSettings().map((setting) => setting.key);
}

const EXTENSION_SETTINGS_ID = `@ext:${publisher}.${name}`;

function getWelcomeSettingMap() {
    return new Map(getWelcomeSettings().map((setting) => [setting.key, setting]));
}

function getWelcomeState(context) {
    const configuration = vscode.workspace.getConfiguration('rpaexplorer');
    const settings = getWelcomeSettings().map((setting) => ({
        ...setting,
        value: configuration.get(setting.key.replace(/^rpaexplorer\./, ''), setting.defaultValue)
    }));

    return {
        version,
        settings,
        doNotShowAgain: Boolean(context.globalState.get(DO_NOT_SHOW_AGAIN_KEY, false))
    };
}

function renderBooleanSetting(setting) {
    return `
    <div class="setting-item setting-item-boolean">
      <label class="checkbox-row">
        <input type="checkbox" data-setting-key="${escapeHtml(setting.key)}" data-setting-type="boolean" ${setting.value ? 'checked' : ''}>
        <span class="setting-main">
          <span class="setting-title">${escapeHtml(setting.label)}</span>
          <span class="setting-description">${escapeHtml(setting.description)}</span>
        </span>
      </label>
    </div>`;
}

function renderEnumSetting(setting) {
    const optionsHtml = setting.enumValues.map((option, index) => {
        const selected = option === setting.value;
        const description = setting.enumDescriptions[index];
        const descriptionAttribute = description ? ` title="${escapeHtml(description)}"` : '';
        return `
            <option value="${escapeHtml(option)}" ${selected ? 'selected' : ''}${descriptionAttribute}>${escapeHtml(option)}</option>`;
    }).join('');

    const optionHintsHtml = setting.enumDescriptions
        .map((description, index) => description
            ? `<li><code>${escapeHtml(setting.enumValues[index])}</code> — ${escapeHtml(description)}</li>`
            : '')
        .filter(Boolean)
        .join('');

    return `
    <div class="setting-item setting-item-select">
      <div class="setting-copy">
        <label class="setting-title" for="setting-${escapeHtml(setting.key)}">${escapeHtml(setting.label)}</label>
        <div class="setting-description">${escapeHtml(setting.description)}</div>
        ${optionHintsHtml ? `<ul class="setting-enum-hints">${optionHintsHtml}</ul>` : ''}
      </div>
      <div class="setting-control">
        <select id="setting-${escapeHtml(setting.key)}" data-setting-key="${escapeHtml(setting.key)}" data-setting-type="string">${optionsHtml}
        </select>
      </div>
    </div>`;
}

function getWelcomeHtml(state, webview, nonce) {
    const settingsHtml = state.settings.map((setting) => {
        if (setting.type === 'boolean') {
            return renderBooleanSetting(setting);
        }

        return renderEnumSetting(setting);
    }).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Welcome to Ren'Py Archive Explorer</title>
<style>
  :root {
    color-scheme: light dark;
  }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    margin: 0;
    padding: 32px 48px 48px;
  }
  .page {
    max-width: 880px;
  }
  h1 {
    font-size: 1.8em;
    font-weight: 600;
    margin: 0 0 4px;
  }
  .version {
    color: var(--vscode-descriptionForeground);
    font-size: 0.9em;
    margin-bottom: 28px;
  }
  .intro-note {
    color: var(--vscode-descriptionForeground);
    margin-bottom: 16px;
    line-height: 1.6;
  }
  .settings-panel,
  .welcome-panel {
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background);
    border-radius: 8px;
    overflow: hidden;
  }
  .setting-item,
  .welcome-item {
    padding: 16px 18px;
  }
  .setting-item + .setting-item,
  .welcome-item {
    border-top: 1px solid var(--vscode-panel-border);
  }
  .setting-item-select {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 16px;
    align-items: start;
  }
  .checkbox-row {
    display: flex;
    gap: 12px;
    align-items: start;
    cursor: pointer;
  }
  .checkbox-row input[type="checkbox"] {
    margin: 2px 0 0;
    accent-color: var(--vscode-button-background);
  }
  .setting-main,
  .setting-copy {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .setting-title {
    font-weight: 600;
    color: var(--vscode-foreground);
  }
  .setting-description {
    color: var(--vscode-descriptionForeground);
    line-height: 1.5;
  }
  .setting-control {
    min-width: 220px;
  }
  .setting-control select {
    width: 100%;
    min-height: 28px;
    padding: 4px 8px;
    border-radius: 4px;
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
    background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
    outline: none;
  }
  .setting-control select:hover {
    background: var(--vscode-list-hoverBackground, var(--vscode-dropdown-background));
  }
  .setting-control select:focus {
    border-color: var(--vscode-focusBorder);
    box-shadow: 0 0 0 1px var(--vscode-focusBorder);
  }
  .setting-enum-hints {
    margin: 8px 0 0;
    padding-left: 18px;
    color: var(--vscode-descriptionForeground);
  }
  .setting-enum-hints li {
    margin-bottom: 4px;
    line-height: 1.5;
  }
  code {
    background: var(--vscode-textCodeBlock-background);
    border-radius: 3px;
    padding: 1px 5px;
    font-family: var(--vscode-editor-font-family);
    font-size: 0.92em;
  }
  .welcome-panel {
    margin-top: 16px;
  }
  .actions {
    display: flex;
    gap: 10px;
    margin-top: 16px;
  }
  button {
    border: 1px solid var(--vscode-button-border, transparent);
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border-radius: 4px;
    padding: 6px 12px;
    cursor: pointer;
  }
  button:hover {
    background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
  }
  button:focus {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }
  button.secondary {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  button.secondary:hover {
    background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground));
  }
</style>
</head>
<body>
  <div class="page">
    <h1>Welcome to Ren'Py Archive Explorer</h1>
    <div class="version">Version ${escapeHtml(state.version)}</div>

    <div class="intro-note">You can configure these settings now, or just close this page and start using the extension.</div>
    <div class="settings-panel">
      ${settingsHtml}
    </div>

    <div class="welcome-panel">
      <div class="welcome-item">
        <label class="checkbox-row">
          <input type="checkbox" id="do-not-show-again" ${state.doNotShowAgain ? 'checked' : ''}>
          <span class="setting-main">
            <span class="setting-title">Do not show this welcome page again</span>
            <span class="setting-description">When enabled, the welcome page will stay hidden for future updates too.</span>
          </span>
        </label>
        <div class="actions">
          <button type="button" id="open-settings" class="secondary">Open extension settings</button>
        </div>
      </div>
    </div>
  </div>

  <script type="application/json" id="welcome-state">${JSON.stringify(state)}</script>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const state = JSON.parse(document.getElementById('welcome-state').textContent);

    for (const control of document.querySelectorAll('[data-setting-key]')) {
      control.addEventListener('change', (event) => {
        const target = event.target;
        vscode.postMessage({
          type: 'updateSetting',
          key: target.dataset.settingKey,
          settingType: target.dataset.settingType,
          value: target.dataset.settingType === 'boolean' ? target.checked : target.value
        });
      });
    }

    document.getElementById('do-not-show-again').addEventListener('change', (event) => {
      vscode.postMessage({
        type: 'updateWelcomePreference',
        value: event.target.checked
      });
    });

    document.getElementById('open-settings').addEventListener('click', () => {
      vscode.postMessage({ type: 'openSettings' });
    });

    vscode.setState(state);
  </script>
</body>
</html>`;
}

async function updateExtensionSetting(key, value) {
    const setting = getWelcomeSettingMap().get(key);
    if (!setting) {
        return;
    }

    const section = key.replace(/^rpaexplorer\./, '');
    if (setting.type === 'boolean') {
        await vscode.workspace.getConfiguration('rpaexplorer').update(section, Boolean(value), vscode.ConfigurationTarget.Global);
        return;
    }

    if (setting.type === 'string' && setting.enumValues.includes(value)) {
        await vscode.workspace.getConfiguration('rpaexplorer').update(section, value, vscode.ConfigurationTarget.Global);
    }
}

function shouldShowWelcomePage(context) {
    if (context.globalState.get(DO_NOT_SHOW_AGAIN_KEY, false)) {
        return false;
    }

    const shownVersion = context.globalState.get(WELCOME_SHOWN_VERSION_KEY);
    if (typeof shownVersion === 'string') {
        return shownVersion !== getWelcomeVersionTag();
    }

    return !context.globalState.get(LEGACY_WELCOME_SHOWN_KEY, false);
}

async function markWelcomePageShown(context) {
    await context.globalState.update(WELCOME_SHOWN_VERSION_KEY, getWelcomeVersionTag());
    await context.globalState.update(LEGACY_WELCOME_SHOWN_KEY, true);
}

async function migrateLegacyWelcomeState(context) {
    if (typeof context.globalState.get(WELCOME_SHOWN_VERSION_KEY) === 'string') {
        return;
    }

    if (!context.globalState.get(LEGACY_WELCOME_SHOWN_KEY, false)) {
        return;
    }

    await context.globalState.update(WELCOME_SHOWN_VERSION_KEY, getWelcomeVersionTag());
}

async function showWelcomePageOnFirstInstall(context) {
    await migrateLegacyWelcomeState(context);
    if (!shouldShowWelcomePage(context)) {
        return;
    }

    await markWelcomePageShown(context);

    const nonce = createNonce();
    const panel = vscode.window.createWebviewPanel(
        'rpaexplorer.welcome',
        'Welcome to Ren\'Py Archive Explorer',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            localResourceRoots: []
        }
    );

    const render = () => {
        panel.webview.html = getWelcomeHtml(getWelcomeState(context), panel.webview, nonce);
    };

    const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
        if (getWelcomeSettingKeys().some((key) => event.affectsConfiguration(key))) {
            render();
        }
    });

    const messageListener = panel.webview.onDidReceiveMessage(async (message) => {
        try {
            if (message?.type === 'updateSetting') {
                await updateExtensionSetting(message.key, message.value);
                return;
            }

            if (message?.type === 'updateWelcomePreference') {
                await context.globalState.update(DO_NOT_SHOW_AGAIN_KEY, Boolean(message.value));
                return;
            }

            if (message?.type === 'openSettings') {
                await vscode.commands.executeCommand('workbench.action.openSettings', EXTENSION_SETTINGS_ID);
                return;
            }
        } catch (error) {
            vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        }
    });

    panel.onDidDispose(() => {
        configListener.dispose();
        messageListener.dispose();
    });

    render();
}

module.exports = { showWelcomePageOnFirstInstall };
