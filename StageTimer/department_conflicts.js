'use strict';

(() => {
    const STATE_TTL_MS = 10000;
    const states = new Map();
    const pending = new Map();

    function send(tabId, entries) {
        chrome.tabs.sendMessage(tabId, {
            action: 'STAGE_TIMER_DEPARTMENT_CONFLICT',
            data: { entries }
        }, () => { void chrome.runtime.lastError; });
    }

    function broadcast() {
        const now = Date.now();
        const sessions = new Map();
        for (const [tabId, state] of states) {
            if (now - state.updatedAt > STATE_TTL_MS) {
                states.delete(tabId);
                send(tabId, []);
            } else if (state.session) {
                const peers = sessions.get(state.session) || [];
                peers.push({ depid: state.depid, label: state.label, host: state.host });
                sessions.set(state.session, peers);
            }
        }
        for (const [tabId, state] of states) {
            send(tabId, sessions.get(state.session) || []);
        }
    }

    function remove(tabId) {
        pending.delete(tabId);
        if (states.delete(tabId)) broadcast();
    }

    async function report(sender, data) {
        const tab = sender.tab;
        if (!tab || sender.frameId !== 0 || !Number.isInteger(tab.id)) return;
        const depid = String(data?.depid || '').trim();
        const address = sender.url || tab.url;
        const host = address ? new URL(address).hostname : '';
        if (!depid || !host) {
            remove(tab.id);
            send(tab.id, []);
            return;
        }

        const ticket = {};
        pending.set(tab.id, ticket);
        const engine = globalThis.DupDepartmentSessionEngine;
        const browserContainer = tab.cookieStoreId?.startsWith('firefox-container-');
        const embeddedContainer = engine
            ? await engine.getTabContainer(tab.id).catch(() => true)
            : data.chromiumContainer === true;
        if (pending.get(tab.id) !== ticket) return;
        pending.delete(tab.id);
        states.set(tab.id, {
            depid,
            label: String(data.label || depid).replace(/\s+/g, ' ').trim() || depid,
            host,
            session: browserContainer || embeddedContainer ? '' : host + ':' + (tab.incognito ? 'private' : 'regular'),
            updatedAt: Date.now()
        });
        broadcast();
    }

    chrome.tabs.onRemoved.addListener(remove);
    chrome.tabs.onUpdated.addListener((tabId, change) => {
        if (change.status === 'loading' || change.url) remove(tabId);
    });
    globalThis.DupStageDepartmentConflicts = Object.freeze({ report });
})();
