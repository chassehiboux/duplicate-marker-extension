const extensionUpdateApi = globalThis.browser ?? chrome;

extensionUpdateApi.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== 'update') return;

    void showExtensionUpdateNotices().catch((error) => {
        console.warn('Не удалось показать уведомления об обновлении расширения.', error);
    });
});

function queryExtensionUpdateTabs() {
    const manifest = extensionUpdateApi.runtime.getManifest();
    // Global helper scripts do not make a site eligible for the update notice.
    const url = [...new Set(manifest.content_scripts.flatMap(({ matches }) => matches))]
        .filter((pattern) => pattern !== '<all_urls>');
    return url.length ? extensionUpdateApi.tabs.query({ url, discarded: false }) : Promise.resolve([]);
}

async function showExtensionUpdateNotices() {
    const tabs = await queryExtensionUpdateTabs();

    // Let the container engine restore tab assignments before users can reload a page.
    await globalThis.DupDepartmentChromium?.restoreTabAllowances(tabs).catch((error) => {
        console.warn('Не удалось восстановить правила перехода для вкладок Пирамиды.', error);
    });

    await Promise.allSettled(tabs.map(({ id }) => extensionUpdateApi.scripting.executeScript({
        target: { tabId: id },
        files: ['extension_ui_config.js', 'extension_update_toast.js']
    })));
}

extensionUpdateApi.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.action !== 'EXTENSION_UPDATE_RELOAD_ALL' ||
        sender.id !== extensionUpdateApi.runtime.id || sender.frameId !== 0 ||
        !Number.isInteger(sender.tab?.id)) return false;

    void reloadOtherExtensionUpdateTabs(sender.tab.id).then(
        () => respond(true),
        (error) => {
            console.warn('Не удалось обновить вкладки расширения.', error);
            respond(false);
        }
    );
    return true;
});

async function reloadOtherExtensionUpdateTabs(sourceTabId) {
    const tabs = await queryExtensionUpdateTabs();
    const otherTabs = tabs.filter(({ id }) => id !== sourceTabId);
    await Promise.allSettled(otherTabs.map(({ id }) => extensionUpdateApi.tabs.sendMessage(
        id, { action: 'EXTENSION_UPDATE_RELOAD_PAGE' }, { frameId: 0 }
    )));
}
