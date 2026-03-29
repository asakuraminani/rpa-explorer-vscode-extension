const vscode = require('vscode');

const SCRIPT_LANGUAGE_MODE_SETTING = 'scriptLanguageMode';
const SCRIPT_LANGUAGE_MODE_VALUES = ['Auto', 'Plain Text', 'Python', "Ren'Py"];
const LEGACY_SCRIPT_LANGUAGE_MODE_ALIASES = {
    auto: 'Auto',
    txt: 'Plain Text',
    python: 'Python',
    renpy: "Ren'Py"
};
const SCRIPT_LANGUAGE_IDS = {
    'Plain Text': 'plaintext',
    Python: 'python',
    "Ren'Py": 'renpy'
};
const AUTO_LANGUAGE_CANDIDATES = ['renpy', 'python', 'plaintext'];
const FORCED_LANGUAGE_FALLBACKS = {
    plaintext: ['plaintext'],
    python: ['python', 'plaintext'],
    renpy: ['renpy', 'python', 'plaintext']
};

function getConfiguredScriptLanguageMode() {
    const configuredValue = vscode.workspace.getConfiguration('rpaexplorer').get(SCRIPT_LANGUAGE_MODE_SETTING, 'Auto');
    const normalizedValue = LEGACY_SCRIPT_LANGUAGE_MODE_ALIASES[configuredValue] ?? configuredValue;
    return SCRIPT_LANGUAGE_MODE_VALUES.includes(normalizedValue) ? normalizedValue : 'Auto';
}

async function getAvailableLanguageIds() {
    return new Set(await vscode.languages.getLanguages());
}

function resolveFirstAvailableLanguageId(candidates, availableLanguageIds) {
    return candidates.find((languageId) => availableLanguageIds.has(languageId)) ?? 'plaintext';
}

async function resolveScriptLanguageId() {
    const mode = getConfiguredScriptLanguageMode();
    const availableLanguageIds = await getAvailableLanguageIds();

    if (mode === 'Auto') {
        return resolveFirstAvailableLanguageId(AUTO_LANGUAGE_CANDIDATES, availableLanguageIds);
    }

    return resolveFirstAvailableLanguageId(FORCED_LANGUAGE_FALLBACKS[SCRIPT_LANGUAGE_IDS[mode]], availableLanguageIds);
}

async function applyConfiguredScriptLanguage(textDocument) {
    const languageId = await resolveScriptLanguageId();
    return vscode.languages.setTextDocumentLanguage(textDocument, languageId);
}

module.exports = {
    SCRIPT_LANGUAGE_MODE_SETTING,
    SCRIPT_LANGUAGE_MODE_VALUES,
    getConfiguredScriptLanguageMode,
    resolveScriptLanguageId,
    applyConfiguredScriptLanguage
};
