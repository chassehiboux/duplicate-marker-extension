'use strict';

const departments = document.querySelector('#departments');
const statusMessage = document.querySelector('#status');
const heading = document.querySelector('h1');
const GLOBAL_SETTINGS_CACHE = 'dup_global_settings_cache_v1';
let refreshVersion = 0;
let refreshPending = false;

async function openDepartment(host, depid) {
    try {
        const response = await chrome.runtime.sendMessage({ action: 'DEPARTMENT_CONTAINER_ENTRY', host, depid });
        if (!response?.success) throw new Error(response?.error || 'Служба контейнеров недоступна.');
        return response;
    } catch (error) {
        heading.textContent = 'Не удалось открыть «Пирамиду»';
        statusMessage.textContent = error.message;
        return null;
    }
}

function renderBases(response) {
    const previouslyFocused = document.activeElement?.dataset;
    const columns = document.createDocumentFragment();
    departments.style.setProperty('--rows', Math.max(1, ...response.bases.map(({ options }) => options.length)));
    let activeButton;
    let restoredFocus;
    for (const { host, title, options } of response.bases) {
        const column = document.createElement('section');
        const label = document.createElement('h2');
        label.id = 'base-' + host;
        label.textContent = title;
        column.setAttribute('aria-labelledby', label.id);
        const current = host === response.host;
        column.toggleAttribute('data-current', current);
        if (current) label.setAttribute('aria-current', 'true');
        column.appendChild(label);

        const buttons = document.createElement('div');
        buttons.className = 'department-buttons';
        for (const { id, title, fullTitle } of options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.host = host;
            button.dataset.depid = id;
            button.textContent = title;
            button.title = fullTitle || title;
            if (fullTitle && fullTitle !== title) button.setAttribute('aria-description', fullTitle);
            buttons.appendChild(button);
            if (current && !activeButton) activeButton = button;
            if (previouslyFocused?.host === host && previouslyFocused.depid === id) restoredFocus = button;
        }
        if (!options.length) {
            const empty = document.createElement('p');
            empty.className = 'empty';
            empty.textContent = 'Нет видимых департаментов';
            buttons.appendChild(empty);
        }
        column.appendChild(buttons);
        columns.appendChild(column);
    }
    const initial = departments.hidden;
    departments.replaceChildren(columns);
    departments.hidden = false;
    heading.textContent = 'Выберите департамент';
    statusMessage.textContent = '';
    (restoredFocus || (initial || previouslyFocused?.depid ? activeButton : null))?.focus({ preventScroll: true });
}

async function refreshBases() {
    if (departments.inert) {
        refreshPending = true;
        return;
    }
    const version = ++refreshVersion;
    const response = await openDepartment();
    if (version !== refreshVersion || departments.inert) return;
    if (response?.bases) renderBases(response);
    else if (response?.success) heading.textContent = 'Открываем «Пирамиду»';
}

departments.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button || departments.inert) return;
    departments.inert = true;
    statusMessage.textContent = 'Подготавливаем вкладку…';
    const result = await openDepartment(button.dataset.host, button.dataset.depid);
    if (!result) {
        departments.inert = false;
        button.focus({ preventScroll: true });
        if (refreshPending) {
            refreshPending = false;
            void refreshBases();
        }
    }
});

chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[GLOBAL_SETTINGS_CACHE];
    if (area === 'local' && change?.oldValue?.departments?.revision !== change?.newValue?.departments?.revision) {
        void refreshBases();
    }
});

function pullSettings() {
    void chrome.runtime.sendMessage({ action: 'DUP_GLOBAL_SETTINGS_PULL' }).catch(() => {});
}

void refreshBases();
pullSettings();
window.addEventListener('focus', pullSettings);
window.setInterval(pullSettings, 45000);
