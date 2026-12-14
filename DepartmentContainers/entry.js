'use strict';

const departments = document.querySelector('#departments');
const statusMessage = document.querySelector('#status');
const chooser = document.querySelector('main');
const transition = document.querySelector('#transition');
const transitionTitle = document.querySelector('#transition-title');
const transitionIcon = document.querySelector('#transition-icon');
const transitionError = document.querySelector('#transition-error');
const transitionActions = document.querySelector('#transition-actions');
const registrySkeleton = document.querySelector('#registry-skeleton');
const retryButton = document.querySelector('#transition-retry');
const backButton = document.querySelector('#transition-back');
const isLoadingPage = new URLSearchParams(location.search).get('loading') === '1';
const GLOBAL_SETTINGS_CACHE = 'dup_global_settings_cache_v1';
let refreshVersion = 0;
let returnFocus;

async function requestEntry(data) {
    const response = await chrome.runtime.sendMessage({ action: 'DEPARTMENT_CONTAINER_ENTRY', ...data });
    if (!response?.success) throw new Error(response?.error || 'Служба контейнеров недоступна.');
    return response;
}

function showTransition(base = '', title = '', registry = false) {
    chooser.hidden = true;
    transition.hidden = false;
    transition.classList.toggle('registry-loading', registry);
    registrySkeleton.hidden = !registry;
    transitionIcon.hidden = registry;
    transitionIcon.className = 'transition-spinner';
    transitionIcon.textContent = '';
    transitionTitle.textContent = registry ? 'ОВЗИД · Все доступные записи' : 'Открываем «Пирамиду»…';
    document.title = transitionTitle.textContent;
    document.querySelector('#transition-base').textContent = base ? 'База «' + base + '»' : '';
    document.querySelector('#transition-name').textContent = title;
    transitionError.hidden = true;
    transitionActions.hidden = true;
}

function showError(error, retry) {
    transition.classList.remove('registry-loading');
    registrySkeleton.hidden = true;
    transitionIcon.hidden = false;
    transitionIcon.className = 'transition-error-icon';
    transitionIcon.textContent = '!';
    transitionTitle.textContent = 'Не удалось открыть «Пирамиду»';
    document.title = transitionTitle.textContent;
    transitionError.textContent = error.message;
    transitionError.hidden = false;
    transitionActions.hidden = false;
    retryButton.onclick = retry;
    retryButton.focus();
}

async function runTransition(base, title, data, registry = false) {
    showTransition(base, title, registry);
    try {
        await requestEntry(data);
    } catch (error) {
        showError(error, () => void runTransition(base, title, data, registry));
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
        for (const { id, title } of options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.host = host;
            button.dataset.depid = id;
            button.dataset.base = label.textContent;
            button.dataset.registry = String(!current || response.registry);
            button.textContent = title;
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
    statusMessage.textContent = '';
    (restoredFocus || (initial || previouslyFocused?.depid ? activeButton : null))?.focus({ preventScroll: true });
}

async function refreshBases() {
    if (chooser.hidden || isLoadingPage) return;
    const version = ++refreshVersion;
    try {
        const response = await requestEntry();
        if (version !== refreshVersion || chooser.hidden) return;
        if (response.bases) renderBases(response);
        else showTransition();
    } catch (error) {
        if (version === refreshVersion && !chooser.hidden && departments.hidden) {
            showTransition();
            showError(error, () => returnToChooser());
        }
    }
}

function returnToChooser() {
    chooser.hidden = false;
    transition.hidden = true;
    document.title = 'Департаменты «Пирамиды»';
    returnFocus?.focus({ preventScroll: true });
    void refreshBases();
}

departments.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || chooser.hidden) return;
    returnFocus = button;
    const { base, host, depid, registry } = button.dataset;
    void runTransition(base, button.textContent, { host, depid }, registry === 'true');
});

backButton.hidden = isLoadingPage;
backButton.addEventListener('click', returnToChooser);

chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[GLOBAL_SETTINGS_CACHE];
    if (area === 'local' && change?.oldValue?.departments?.revision !== change?.newValue?.departments?.revision) {
        void refreshBases();
    }
});

function pullSettings() {
    void chrome.runtime.sendMessage({ action: 'DUP_GLOBAL_SETTINGS_PULL' }).catch(() => {});
}

async function startLoadingPage() {
    showTransition();
    try {
        const { base, title, registry } = await requestEntry();
        await runTransition(base, title, { start: true }, registry);
    } catch (error) {
        showError(error, () => void startLoadingPage());
    }
}

if (isLoadingPage) {
    void startLoadingPage();
} else {
    void refreshBases();
    pullSettings();
    window.addEventListener('focus', pullSettings);
    window.setInterval(pullSettings, 45000);
}
