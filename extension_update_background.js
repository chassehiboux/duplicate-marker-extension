chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== 'update') return;

    void showExtensionUpdateNotices().catch((error) => {
        console.warn('Не удалось показать уведомления об обновлении расширения.', error);
    });
});

async function showExtensionUpdateNotices() {
    const manifest = chrome.runtime.getManifest();
    const url = [...new Set(manifest.content_scripts.flatMap(({ matches }) => matches))];
    const tabs = await chrome.tabs.query({ url, discarded: false });

    // Let the container engine restore tab assignments before users can reload a page.
    await globalThis.DupDepartmentChromium?.restoreTabAllowances(tabs).catch((error) => {
        console.warn('Не удалось восстановить правила перехода для вкладок Пирамиды.', error);
    });

    await Promise.allSettled(tabs.map(({ id }) => chrome.scripting.executeScript({
        target: { tabId: id },
        files: ['extension_ui_config.js', 'extension_update_toast.js']
    })));
}
