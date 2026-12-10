'use strict';

const departments = document.querySelector('#departments');
const statusMessage = document.querySelector('#status');
const heading = document.querySelector('h1');

async function openDepartment(depid) {
    try {
        const response = await chrome.runtime.sendMessage({ action: 'DEPARTMENT_CONTAINER_ENTRY', depid });
        if (!response?.success) throw new Error(response?.error || 'Служба контейнеров недоступна.');
        return response;
    } catch (error) {
        heading.textContent = 'Не удалось открыть «Пирамиду»';
        statusMessage.textContent = error.message;
        return null;
    }
}

async function init() {
    const response = await openDepartment();
    if (!response?.options) {
        if (response?.success) heading.textContent = 'Открываем «Пирамиду»';
        return;
    }
    document.querySelector('#host').textContent = response.host;
    for (const { id, title } of response.options) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.depid = id;
        button.textContent = title;
        departments.appendChild(button);
    }
    departments.hidden = false;
    statusMessage.textContent = '';
    departments.firstElementChild?.focus({ preventScroll: true });
}

departments.addEventListener('click', async (event) => {
    const depid = event.target.closest('button')?.dataset.depid;
    if (!depid || departments.inert) return;
    departments.inert = true;
    statusMessage.textContent = 'Подготавливаем вкладку…';
    const result = await openDepartment(depid);
    if (!result) departments.inert = false;
});

void init();
