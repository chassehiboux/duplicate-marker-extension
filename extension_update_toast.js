(() => {
    const config = window.PYRAMID_EXTENSION_UI_CONFIG;
    if (config?.globalEnabled === false) return;

    const root = document.documentElement;
    if (!(root instanceof HTMLElement)) return;

    const runtime = (globalThis.browser ?? chrome).runtime;
    const id = `dup-extension-update-${runtime.id}`;
    document.getElementById(id)?.remove();

    const toast = document.createElement('div');
    toast.id = id;
    toast.lang = 'ru';
    const shadow = toast.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
        :host {
            all: initial;
            position: fixed;
            inset: 16px 16px auto auto;
            z-index: 2147483647;
            width: min(320px, calc(100vw - 32px));
            pointer-events: none;
            color: #1d2923;
            font: 14px/1.45 "Segoe UI", sans-serif;
        }
        :host([hidden]) { display: none !important; }
        section {
            padding: 14px 16px;
            background: #fff;
            border: 1px solid #d5ded8;
            border-inline-start: 4px solid #237448;
            border-radius: 10px;
            box-shadow: 0 6px 24px #17291e26;
        }
        strong { font-weight: 700; }
        p { margin: 4px 0 12px; }
        .actions { display: flex; flex-wrap: wrap; gap: 8px; }
        button {
            pointer-events: auto;
            border: 0;
            border-radius: 6px;
            padding: 6px 12px;
            background: #e8ebea;
            color: #343c37;
            cursor: pointer;
            font: inherit;
            font-weight: 600;
        }
        button:hover { background: #dce1de; }
        button.primary { background: #206a42; color: #fff; }
        button.primary:hover { background: #165332; }
        button.update-all { background: #e9f4ed; color: #215635; }
        button.update-all:hover { background: #d7ecdf; }
        button:disabled { opacity: .65; cursor: wait; }
        button:focus-visible { outline: 2px solid #1e6b45; outline-offset: 2px; }
    `);
    shadow.adoptedStyleSheets = [sheet];

    const card = document.createElement('section');
    card.innerHTML = `
        <div role="status">
            <strong>Расширение обновлено</strong>
            <p>Чтобы изменения вступили в силу, перезагрузите страницу.</p>
        </div>
        <div class="actions">
            <button type="button" class="primary">Обновить</button>
            <button type="button" class="skip">Пропустить</button>
            <button type="button" class="update-all">Обновить во всех вкладках</button>
        </div>
    `;
    shadow.append(card);

    const syncVisibility = () => {
        toast.hidden = root.classList.contains('dup-ext-screenshot-mode');
    };
    const watcher = new MutationObserver(() => {
        if (toast.isConnected) syncVisibility();
        else dismiss();
    });
    const dismiss = () => {
        watcher.disconnect();
        runtime.onMessage.removeListener(reloadOnBroadcast);
        toast.remove();
    };

    function reloadPage() {
        if (!toast.isConnected) return;
        dismiss();
        window.location.reload();
    }

    function reloadOnBroadcast(message, sender, respond) {
        if (message?.action !== 'EXTENSION_UPDATE_RELOAD_PAGE' ||
            sender.id !== runtime.id || !toast.isConnected) return;
        respond(true);
        reloadPage();
    }

    card.querySelector('.primary').addEventListener('click', (event) => {
        if (event.isTrusted) reloadPage();
    });
    card.querySelector('.skip').addEventListener('click', dismiss);
    const updateAll = card.querySelector('.update-all');
    updateAll.addEventListener('click', async (event) => {
        if (!event.isTrusted) return;
        updateAll.disabled = true;
        const updated = await runtime.sendMessage({ action: 'EXTENSION_UPDATE_RELOAD_ALL' }).catch(() => false);
        if (updated) {
            reloadPage();
        } else {
            updateAll.disabled = false;
            card.querySelector('[role="status"] p').textContent =
                'Не удалось обновить все вкладки. Попробуйте ещё раз.';
        }
    });

    syncVisibility();
    root.append(toast);
    runtime.onMessage.addListener(reloadOnBroadcast);
    watcher.observe(root, { attributes: true, attributeFilter: ['class'], childList: true });
})();
