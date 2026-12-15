'use strict';

(() => {
    const SETTING = 'setting_department_containers';
    const GLOBAL_SETTINGS_CACHE = 'dup_global_settings_cache_v1';
    const engine = globalThis.DupDepartmentSessionEngine;
    if (!engine) return;
    const ENTRY_PAGE = 'department_container_entry.html';
    const ENTRY_URL = chrome.runtime.getURL(ENTRY_PAGE);
    const LOADING_URL = ENTRY_URL + '?loading=1';
    const ENTRY_RULE_START = 19120;
    const TAB_RULE_START = 1000000000;
    const { bases, departments, visibleOrder, testDepartmentIds } = globalThis.DupDepartmentCatalog;
    const TEST_HOST = 'pyrtest.vostok-electra.ru';
    const SSO_ORIGIN = 'https://pyramid.vostok-electra.ru';
    const DEFAULT_PAGE = '/ovzid/status/all';
    const SSO_PATH = '/login/pyrsso';
    const SSO_REDIRECT_PATH = SSO_PATH + '/redirect';
    const SSO_WAIT_MS = 25000;
    const scope = globalThis.DupDepartmentEngineScope;
    const { hosts } = scope;
    const entryRules = hosts.map((host, index) => ({
        id: ENTRY_RULE_START + index,
        priority: 2,
        action: { type: 'redirect', redirect: { regexSubstitution: ENTRY_URL + '#\\1' } },
        condition: {
            regexFilter: '^(https://' + host.replaceAll('.', '\\.') + '/.*)$',
            excludedInitiatorDomains: [...hosts, chrome.runtime.id],
            resourceTypes: ['main_frame'],
            requestMethods: ['get']
        }
    }));
    const dnr = chrome.declarativeNetRequest;
    const tabKey = (id) => 'departmentContainerTab:' + id;
    const loadingKey = (id) => 'departmentContainerLoading:' + id;

    function parseTarget(value) {
        return scope.accepts(value) && value.startsWith('https:') ? new URL(value) : null;
    }

    function parseExplicitDepartment(url) {
        return url.pathname.match(/^\/login\/department\/(\d+)(?:\/|$)/i)?.[1];
    }

    function getEntryPageUrl(value) {
        const url = parseTarget(value);
        return url ? ENTRY_URL + '#' + url.origin + DEFAULT_PAGE : null;
    }

    async function isEnabled() {
        const settings = await chrome.storage.local.get(SETTING);
        return settings[SETTING] !== false;
    }

    let updateQueue = Promise.resolve();
    function refreshEntryRule() {
        updateQueue = updateQueue.catch(() => {}).then(async () => {
            const enabled = await isEnabled();
            await dnr.updateDynamicRules({
                removeRuleIds: entryRules.map((rule) => rule.id),
                addRules: enabled ? entryRules : []
            });
        });
        return updateQueue.catch((error) => console.error('Правило контейнеров департаментов:', error));
    }

    let tabRuleQueue = Promise.resolve();
    function updateTabAllowance(tabId, hostname) {
        tabRuleQueue = tabRuleQueue.catch(() => {}).then(async () => {
            const rules = await dnr.getSessionRules();
            const removeRuleIds = [];
            const addRules = [];
            for (const [index, host] of hosts.entries()) {
                const id = TAB_RULE_START + index;
                const previous = rules.find((rule) => rule.id === id)?.condition.tabIds || [];
                const include = host === hostname;
                if (previous.includes(tabId) === include) continue;
                const tabIds = include ? [...previous, tabId] : previous.filter((id) => id !== tabId);
                removeRuleIds.push(id);
                if (tabIds.length) {
                    addRules.push({
                        id,
                        priority: 2,
                        action: { type: 'allow' },
                        condition: { urlFilter: '|https://' + host + '/', resourceTypes: ['main_frame'], tabIds }
                    });
                }
            }
            if (removeRuleIds.length) await dnr.updateSessionRules({ removeRuleIds, addRules });
        });
        return tabRuleQueue;
    }

    async function forgetTab(tabId) {
        const key = tabKey(tabId);
        const record = (await chrome.storage.session.get(key))[key];
        if (!record) return;
        await Promise.all([
            updateTabAllowance(tabId),
            chrome.storage.session.remove(key)
        ]);
    }

    async function restoreTabAllowances(tabs) {
        const assignedTabs = new Set((await engine.listTabs()).map(({ tabId }) => tabId));
        await Promise.all(tabs.map(({ id, url }) => {
            const target = assignedTabs.has(id) && parseTarget(url);
            return target ? updateTabAllowance(id, target.hostname) : undefined;
        }));
    }

    function containerName(depid, host) {
        if (host === TEST_HOST) return 'Пирамида Тестовая / ' + depid;
        if (departments[depid]?.host === host) return 'Пирамида / ' + depid;
        return 'Пирамида ' + bases[host] + ' / ' + depid;
    }

    function matchesDepartment(depid, host) {
        return host === TEST_HOST ? testDepartmentIds.includes(depid) : departments[depid]?.host === host;
    }

    function departmentLabel(host, depid) {
        const { title, menuLabel, testMenuLabel } = departments[depid] || {};
        return (host === TEST_HOST && testMenuLabel) || menuLabel || title || 'Департамент № ' + depid;
    }

    const menuKey = host => 'departmentContainerMenu:' + host;

    async function updateDepartmentMenu(targets, sender) {
        const source = parseTarget(sender.url);
        if (!source || !Array.isArray(targets) || targets.length > 1000) return { success: false };
        const menu = targets.flatMap(target => {
            const parsed = globalThis.DupDepartmentCatalog.parseDepartmentUrl(target?.url, target?.depid);
            return parsed ? [{
                host: parsed.url.hostname, id: parsed.depid,
                title: String(target.title || '').trim().slice(0, 160)
            }] : [];
        });
        if (menu.length) await chrome.storage.session.set({ [menuKey(source.hostname)]: menu });
        return { success: true };
    }

    async function getDepartmentSettings() {
        const stored = await chrome.storage.local.get(GLOBAL_SETTINGS_CACHE);
        return stored[GLOBAL_SETTINGS_CACHE]?.departments?.value;
    }

    function getDepartmentOrder(settings) {
        const order = Array.isArray(settings?.order) ? settings.order : visibleOrder;
        return [...new Set([...order, ...Object.keys(departments)])].filter((id) => Object.hasOwn(departments, id));
    }

    async function getBaseOptions() {
        const [settings, snapshots] = await Promise.all([
            getDepartmentSettings(), chrome.storage.session.get(hosts.map(menuKey))
        ]);
        const hidden = Array.isArray(settings?.hidden) ? new Set(settings.hidden) : null;
        const defaults = new Set(visibleOrder);
        return hosts.map(host => {
            const live = new Map(Object.values(snapshots).flat()
                .filter(item => item.host === host).map(({ id, title }) => [id, title]));
            const order = Array.isArray(settings?.order) ? settings.order : visibleOrder;
            const ids = new Set([...order, ...getDepartmentOrder(settings), ...live.keys()]);
            const options = [...ids].filter(id => {
                if (!live.has(id) && !matchesDepartment(id, host)) return false;
                return hidden ? !hidden.has(id) : defaults.has(id) || (live.has(id) && !matchesDepartment(id, host));
            }).map(id => ({ id, title: live.get(id) || departmentLabel(host, id) }));
            return { host, title: bases[host], options };
        });
    }

    async function placeDepartmentTab(windowId, tabId, host, depid) {
        await engine.waitForGroups();
        const [tabs, assignments, containers, settings] = await Promise.all([
            chrome.tabs.query({ windowId, pinned: false }),
            engine.listTabs(),
            engine.listContainers(),
            getDepartmentSettings()
        ]);
        const order = getDepartmentOrder(settings);
        const rank = (base, index) => hosts.indexOf(base) * order.length + index;
        const ranks = new Map(hosts.flatMap((base) => order.flatMap((id, index) =>
            matchesDepartment(id, base) ? [[containerName(id, base), rank(base, index)]] : [])));
        const ranksByContainer = new Map(containers.map(({ id, name }) => [id, ranks.get(name)]));
        const ranksByTab = new Map(assignments.map(({ tabId, containerId }) => [tabId, ranksByContainer.get(containerId)]));
        const targetRank = ranks.get(containerName(depid, host));
        const movingTab = tabs.find(({ id }) => id === tabId);
        if (!movingTab) return;
        const groupBounds = new Map();
        for (const { groupId, index } of tabs) {
            if (groupId < 0) continue;
            const bounds = groupBounds.get(groupId);
            groupBounds.set(groupId, bounds
                ? [Math.min(bounds[0], index), Math.max(bounds[1], index)]
                : [index, index]);
        }
        const movingGroup = groupBounds.get(movingTab.groupId);
        // The container engine already inserted the tab into its existing group.
        if (movingGroup && movingGroup[0] !== movingGroup[1]) return;

        let nextDepartmentIndex;
        let lastDepartmentIndex;
        for (const { id, index, groupId } of tabs.sort((left, right) => left.index - right.index)) {
            if (id === tabId) continue;
            const tabRank = ranksByTab.get(id);
            if (tabRank === undefined) continue;
            const [first, last] = groupBounds.get(groupId) || [index, index];
            if (tabRank > targetRank) {
                nextDepartmentIndex = first;
                break;
            }
            lastDepartmentIndex = last;
        }
        const insertion = nextDepartmentIndex ?? (lastDepartmentIndex === undefined ? undefined : lastDepartmentIndex + 1);
        if (insertion === undefined) return;
        const index = insertion > movingTab.index ? insertion - 1 : insertion;
        if (index === movingTab.index) return;
        if (movingGroup) await chrome.tabGroups.move(movingTab.groupId, { index });
        else await chrome.tabs.move(tabId, { index });
    }

    let departmentTabQueue = Promise.resolve();
    function queueDepartmentTab(operation) {
        const result = departmentTabQueue.then(operation);
        departmentTabQueue = result.catch(() => {});
        return result;
    }

    async function openInTab(tabId, url, depid, internal = false, expectedPage) {
        const key = tabKey(tabId);
        try {
            const container = await engine.ensureContainer(containerName(depid, url.hostname));
            const results = await Promise.allSettled([
                chrome.storage.session.set({ [key]: { depid, host: url.hostname, switchPending: !internal, internal } }),
                updateTabAllowance(tabId, url.hostname),
                engine.assignTab(tabId, container.id),
                engine.prepareNavigation(url.href)
            ]);
            const failure = results.find(result => result.status === 'rejected');
            if (failure) throw failure.reason;
        } catch (error) {
            await Promise.allSettled([engine.assignTab(tabId, null), forgetTab(tabId)]);
            throw new DepartmentContainerSetupError(error.message);
        }
        await checkExpectedPage(tabId, expectedPage);
        await chrome.tabs.update(tabId, { url: url.href });
    }

    class DepartmentContainerSetupError extends Error {}

    async function checkExpectedPage(tabId, expectedPage) {
        if (!expectedPage) return;
        const { url, pendingUrl } = await chrome.tabs.get(tabId);
        if (url !== expectedPage || (pendingUrl && pendingUrl !== expectedPage)) {
            throw new Error('Вкладка уже перешла на другую страницу.');
        }
    }

    async function openWithoutContainer(tabId, url, expectedPage, depid) {
        await checkExpectedPage(tabId, expectedPage);
        if (await engine.getTabContainer(tabId)) await engine.assignTab(tabId, null);
        if (await engine.getTabContainer(tabId)) throw new Error('Не удалось снять назначение контейнера.');
        const switchPending = Boolean(depid && !parseExplicitDepartment(url));
        await chrome.storage.session.set({ [tabKey(tabId)]: {
            host: url.hostname, depid, switchPending, fallback: true
        } });
        await updateTabAllowance(tabId, url.hostname);
        await checkExpectedPage(tabId, expectedPage);
        await chrome.tabs.update(tabId, { url: url.href });
    }

    async function openFromPage(data, sender) {
        if (!await isEnabled()) return { success: false };
        const url = parseTarget(data.url);
        const source = parseTarget(sender.url);
        if (!source || !url) return { success: false };
        if (sender.frameId !== 0 ||
            parseExplicitDepartment(url) !== data.depid) {
            throw new Error('Не удалось определить контейнер департамента.');
        }
        const { windowId } = sender.tab;
        const tab = await chrome.tabs.create({ windowId, active: false, url: 'about:blank' });
        try {
            // Сохраняем исходную ссылку в памяти сессии, в том числе для повтора после ошибки.
            await chrome.storage.session.set({ [loadingKey(tab.id)]: {
                url: url.href, depid: data.depid, title: data.title
            } });
            await chrome.tabs.update(tab.id, { url: LOADING_URL, active: true });
            return { success: true, tabId: tab.id };
        } catch (error) {
            await Promise.allSettled([chrome.tabs.remove(tab.id), chrome.storage.session.remove(loadingKey(tab.id))]);
            throw error;
        }
    }

    async function navigateEntryDepartment(tab, url, depid, expectedPage) {
        try {
            if (url.origin === SSO_ORIGIN && expectedPage) {
                return await startPyramidSignIn(tab, url, depid, expectedPage);
            }
            await queueDepartmentTab(async () => {
                await openInTab(tab.id, url, depid, false, expectedPage);
                await placeDepartmentTab(tab.windowId, tab.id, url.hostname, depid).catch(() => {});
            });
        } catch (error) {
            if (!(error instanceof DepartmentContainerSetupError)) throw error;
            await openWithoutContainer(tab.id, url, expectedPage, depid);
        }
        return { success: true };
    }

    function submitPyramidSignIn(loginUrl, redirectPath) {
        if (location.origin + location.pathname !== loginUrl) return false;
        const buttons = Array.from(document.querySelectorAll('button[type="submit"]')).filter((button) => {
            const form = button.form;
            if (!form || button.disabled || button.textContent.trim() !== 'Войти' || !button.getClientRects().length) return false;
            if (form.method !== 'get' || (form.target && form.target.toLowerCase() !== '_self') || button.hasAttribute('formaction') ||
                button.hasAttribute('formmethod') || button.hasAttribute('formtarget') ||
                form.querySelector('input[type="password"], input[type="email"], input[autocomplete="one-time-code"]')) return false;
            const action = new URL(form.action);
            return action.origin === location.origin && action.pathname === redirectPath;
        });
        if (buttons.length !== 1) return false;
        buttons[0].click();
        return true;
    }

    function waitForPyramidSignIn(tabId, foregroundId) {
        let submitted = false;
        let settled = false;
        let complete;
        let fail;
        const result = new Promise((resolve, reject) => {
            complete = resolve;
            fail = reject;
        });
        // The first navigation can fail before the caller starts awaiting the result.
        void result.catch(() => {});
        let visits = Promise.resolve();
        const timer = setTimeout(() => finish(), SSO_WAIT_MS);

        function finish(error) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            chrome.tabs.onUpdated.removeListener(onUpdated);
            chrome.tabs.onRemoved.removeListener(onRemoved);
            chrome.webNavigation.onErrorOccurred.removeListener(onError);
            if (error) fail(error);
            else complete();
        }

        async function onComplete(tab) {
            if (settled || tab.pendingUrl || tab.url === 'about:blank') return;
            const current = new URL(tab.url);
            if (current.origin !== SSO_ORIGIN) {
                finish();
                return;
            }
            if (current.pathname === SSO_REDIRECT_PATH) return;
            if (current.pathname !== SSO_PATH || submitted) {
                finish();
                return;
            }

            submitted = true;
            const [submission] = await chrome.scripting.executeScript({
                target: { tabId },
                func: submitPyramidSignIn,
                args: [SSO_ORIGIN + SSO_PATH, SSO_REDIRECT_PATH]
            });
            if (!submission?.result) finish();
        }

        function onUpdated(id, change, tab) {
            if (id !== tabId || change.status !== 'complete') return;
            visits = visits.then(() => onComplete(tab)).catch(() => finish());
        }

        function onRemoved(id) {
            if (id === tabId || id === foregroundId) finish(new Error('Вкладка входа была закрыта.'));
        }

        function onError({ tabId: id, frameId, error }) {
            if (id === tabId && frameId === 0 && error !== 'net::ERR_ABORTED') {
                finish(new Error('Не удалось загрузить страницу «Пирамиды».'));
            }
        }

        chrome.tabs.onUpdated.addListener(onUpdated);
        chrome.tabs.onRemoved.addListener(onRemoved);
        chrome.webNavigation.onErrorOccurred.addListener(onError);
        return { result, stop: finish };
    }

    const signInOperations = new Map();
    function startPyramidSignIn(tab, url, depid, expectedPage) {
        const existing = signInOperations.get(tab.id);
        if (existing) return existing;
        const attempt = navigateThroughSso(tab, url, depid, expectedPage).finally(() => signInOperations.delete(tab.id));
        signInOperations.set(tab.id, attempt);
        return attempt;
    }

    async function navigateThroughSso(foreground, url, depid, expectedPage) {
        await checkExpectedPage(foreground.id, expectedPage);
        try {
            const container = await engine.ensureContainer(containerName(depid, url.hostname));
            await engine.assignTab(foreground.id, container.id);
        } catch (error) {
            throw new DepartmentContainerSetupError(error.message);
        }
        // Пока вход выполняется в фоне, обе вкладки должны относиться к выбранному департаменту.
        await queueDepartmentTab(() => placeDepartmentTab(foreground.windowId, foreground.id, url.hostname, depid)).catch(() => {});

        const backgroundTab = await chrome.tabs.create({ windowId: foreground.windowId, active: false, url: 'about:blank' });
        const login = waitForPyramidSignIn(backgroundTab.id, foreground.id);
        try {
            await openInTab(backgroundTab.id, url, depid);
            await login.result;
            await queueDepartmentTab(() => placeDepartmentTab(foreground.windowId, backgroundTab.id, url.hostname, depid)).catch(() => {});
            const current = await chrome.tabs.get(foreground.id);
            if (current.url !== expectedPage || current.pendingUrl) {
                throw new Error('Вкладка уже перешла на другую страницу.');
            }
            if (current.active) await chrome.tabs.update(backgroundTab.id, { active: true });
            await chrome.tabs.remove(foreground.id);
            return { success: true };
        } catch (error) {
            await chrome.tabs.remove(backgroundTab.id).catch(() => {});
            throw error;
        } finally {
            login.stop();
        }
    }

    async function handleLoadingEntry(request, tab) {
        const key = loadingKey(tab.id);
        const pending = (await chrome.storage.session.get(key))[key];
        const url = pending && parseTarget(pending.url);
        if (!url || parseExplicitDepartment(url) !== pending.depid) {
            throw new Error('Переход устарел. Откройте департамент из меню «Пирамиды» ещё раз.');
        }
        if (!request.start) {
            return { success: true, base: bases[url.hostname], title: pending.title || departmentLabel(url.hostname, pending.depid) };
        }
        if (!await isEnabled()) throw new Error('Режим контейнеров департаментов отключён.');
        const current = await chrome.tabs.get(tab.id);
        if (current.url !== LOADING_URL || (current.pendingUrl && current.pendingUrl !== LOADING_URL)) {
            throw new Error('Вкладка уже перешла на другую страницу.');
        }
        const result = await navigateEntryDepartment(tab, url, pending.depid, LOADING_URL);
        await chrome.storage.session.remove(key).catch(() => {});
        return result;
    }

    async function updateInternalTab(tabId, properties, openerTabId) {
        const url = parseTarget(properties.url);
        if (url) {
            const key = tabKey(tabId);
            const record = (await chrome.storage.session.get(key))[key];
            if (!record) await chrome.storage.session.set({ [key]: { internal: true, host: url.hostname } });
            await updateTabAllowance(tabId, url.hostname);
            const sourceTabId = Number.isInteger(openerTabId) ? openerTabId : tabId;
            const containerId = await engine.getTabContainer(sourceTabId);
            if (containerId) {
                if (sourceTabId !== tabId) await engine.assignTab(tabId, containerId);
                await engine.prepareNavigation(url.href);
            }
        }
        return chrome.tabs.update(tabId, properties);
    }

    async function createInternalTab(properties) {
        if (!parseTarget(properties.url)) return chrome.tabs.create(properties);
        const tab = await chrome.tabs.create({ ...properties, url: 'about:blank' });
        try {
            return await updateInternalTab(tab.id, { url: properties.url }, properties.openerTabId);
        } catch (error) {
            await chrome.tabs.remove(tab.id).catch(() => {});
            throw error;
        }
    }

    async function usesDepartmentContainers(sourceTabId, sourceUrl) {
        if (!parseTarget(sourceUrl)) return false;
        return Boolean(await engine.getTabContainer(sourceTabId)) || await isEnabled();
    }

    async function createDepartmentTab(properties, depid, beforeNavigate, directUrl, allowFallback = false) {
        const url = parseTarget(properties.url);
        if (!url || parseExplicitDepartment(url) !== depid) {
            throw new Error('Адрес служебной вкладки не соответствует контейнеру департамента.');
        }
        const destination = directUrl ? parseTarget(directUrl) : url;
        if (destination?.origin !== url.origin) throw new Error('Адрес страницы относится к другой базе.');
        const tab = await chrome.tabs.create({ ...properties, active: false, url: 'about:blank' });
        try {
            if (beforeNavigate) await beforeNavigate(tab.id);
            try {
                await openInTab(tab.id, destination, depid, !properties.active);
            } catch (error) {
                if (!allowFallback || !(error instanceof DepartmentContainerSetupError)) throw error;
                await openWithoutContainer(tab.id, url, 'about:blank');
            }
        } catch (error) {
            await chrome.tabs.remove(tab.id).catch(() => {});
            throw error;
        }
        if (properties.active) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        return tab;
    }

    async function handleEntry(request, sender) {
        if (sender.url === LOADING_URL) return handleLoadingEntry(request, sender.tab);
        const entry = new URL(sender.url);
        const url = parseTarget(entry.searchParams.get('u') || entry.searchParams.get('url') || entry.hash.slice(1));
        if (!url) throw new Error('Адрес «Пирамиды» не распознан.');
        const tabId = sender.tab.id;
        if (!await isEnabled()) {
            await refreshEntryRule();
            await engine.assignTab(tabId, null);
            await chrome.tabs.update(tabId, { url: url.href });
            return { success: true };
        }
        const explicit = parseExplicitDepartment(url);
        if (explicit) {
            return navigateEntryDepartment(sender.tab, url, explicit, sender.url);
        }
        const baseOptions = await getBaseOptions();
        if (!request.depid) return { success: true, bases: baseOptions, host: url.hostname };
        const base = baseOptions.find(({ host }) => host === request.host);
        if (!base?.options.some(({ id }) => id === request.depid)) throw new Error('Выберите департамент этой базы.');
        // Ссылку для переключения департамента выдаёт сама целевая база после входа.
        // При переходе между базами не переносим исходный путь и его параметры.
        const isBareOrigin = url.pathname === '/' && !url.search && !url.hash;
        const destination = base.host === url.hostname && !isBareOrigin
            ? url
            : new URL(DEFAULT_PAGE, 'https://' + base.host);
        return navigateEntryDepartment(sender.tab, destination, request.depid, sender.url);
    }

    async function checkDepartment(request, sender) {
        const key = tabKey(sender.tab.id);
        let record = (await chrome.storage.session.get(key))[key];
        const url = parseTarget(sender.url);
        if (!url) return {};
        if (record?.internal) return { isolated: Boolean(await engine.getTabContainer(sender.tab.id)) };
        if (!record) {
            const containerId = await engine.getTabContainer(sender.tab.id);
            if (!containerId) return {};
            const containers = await engine.listContainers();
            const name = containers.find((container) => container.id === containerId)?.name;
            const depid = name?.match(/ \/ (\d+)$/)?.[1];
            if (!depid || name !== containerName(depid, url.hostname)) return { isolated: true };
            record = { depid, host: url.hostname, switchPending: true };
            await chrome.storage.session.set({ [key]: record });
            await updateTabAllowance(sender.tab.id, url.hostname);
        }
        const isolated = !record.fallback;
        if (record.host !== url.hostname) return { isolated };
        const switchPending = record.switchPending && request.current !== record.depid;
        if (record.switchPending && (!switchPending || request.claim === record.depid)) {
            await chrome.storage.session.set({ [key]: { ...record, switchPending: false } });
        }
        return { depid: record.depid, switchPending, isolated };
    }

    chrome.runtime.onMessage.addListener((request, sender, respond) => {
        if (!sender.tab || sender.frameId !== 0) return false;
        if (request?.action === 'DEPARTMENT_CONTAINER_UPDATE_MENU') {
            updateDepartmentMenu(request.targets, sender).then(respond, () => respond({ success: false }));
            return true;
        }
        const isEntry = request?.action === 'DEPARTMENT_CONTAINER_ENTRY' && sender.url?.split(/[?#]/, 1)[0] === ENTRY_URL;
        const isCheck = request?.action === 'DEPARTMENT_CONTAINER_CHECK_TAB' && parseTarget(sender.url);
        if (!isEntry && !isCheck) return false;
        const operation = isEntry ? handleEntry(request, sender) : checkDepartment(request, sender);
        operation.then(respond, (error) => respond({ success: false, error: error.message }));
        return true;
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
        void forgetTab(tabId).catch(() => {});
        void chrome.storage.session.remove(loadingKey(tabId)).catch(() => {});
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[SETTING]) refreshEntryRule();
    });
    chrome.runtime.onStartup.addListener(refreshEntryRule);
    chrome.runtime.onInstalled.addListener(refreshEntryRule);

    const retryPrefix = 'departmentNetworkRetry:';
    const transientErrors = new Set([
        'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_TIMED_OUT', 'net::ERR_CONNECTION_RESET',
        'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_INTERNET_DISCONNECTED',
        'net::ERR_NETWORK_CHANGED'
    ]);
    const retryOperations = new Map();
    function runRetryOperation(tabId, operation) {
        const next = (retryOperations.get(tabId) || Promise.resolve()).then(operation).catch(() => {});
        retryOperations.set(tabId, next);
        void next.then(() => {
            if (retryOperations.get(tabId) === next) retryOperations.delete(tabId);
        });
    }

    async function clearRetry(tabId) {
        const key = retryPrefix + tabId;
        await chrome.alarms.clear(key);
        await chrome.storage.session.remove(key);
    }

    const mainRequests = { urls: scope.matches, types: ['main_frame'] };
    chrome.webRequest.onErrorOccurred.addListener((details) => {
        const { tabId, method, url, error } = details;
        if (tabId < 0 || method !== 'GET' || !transientErrors.has(error) || !parseTarget(url)) return;
        runRetryOperation(tabId, async () => {
            const key = retryPrefix + tabId;
            const stateKey = tabKey(tabId);
            const record = (await chrome.storage.session.get(stateKey))[stateKey];
            if (record?.internal || (record && record.host !== new URL(url).hostname) || !await isEnabled()) return;
            const containerId = await engine.getTabContainer(tabId);
            if (!containerId) return;
            await chrome.storage.session.set({ [key]: { url, containerId } });
            await chrome.alarms.create(key, { delayInMinutes: 0.5 });
        });
    }, mainRequests);

    chrome.webRequest.onBeforeRequest.addListener(({ tabId }) => {
        if (tabId >= 0) runRetryOperation(tabId, () => clearRetry(tabId));
    }, mainRequests);
    chrome.tabs.onRemoved.addListener((tabId) => runRetryOperation(tabId, () => clearRetry(tabId)));

    chrome.alarms.onAlarm.addListener(({ name }) => {
        if (!name.startsWith(retryPrefix)) return;
        const tabId = Number(name.slice(retryPrefix.length));
        if (!Number.isInteger(tabId) || tabId < 0) return;
        runRetryOperation(tabId, async () => {
            const retry = (await chrome.storage.session.get(name))[name];
            if (!retry) return;
            await chrome.storage.session.remove(name);
            const target = parseTarget(retry.url);
            if (!target || !await isEnabled() || await engine.getTabContainer(tabId) !== retry.containerId) return;
            const canReload = async () => {
                const tab = await chrome.tabs.get(tabId);
                const current = tab.url && parseTarget(tab.url);
                if (!current || tab.pendingUrl || tab.status === 'loading') return false;
                current.hash = '';
                target.hash = '';
                return current.href === target.href;
            };
            if (!await canReload()) return;
            await Promise.all([updateTabAllowance(tabId, target.hostname), engine.prepareNavigation(target.href)]);
            if (await canReload() && await engine.getTabContainer(tabId) === retry.containerId) {
                await chrome.tabs.reload(tabId);
            }
        });
    });

    globalThis.DupDepartmentChromium = Object.freeze({
        openFromPage, createInternalTab, updateInternalTab, restoreTabAllowances,
        usesDepartmentContainers, createDepartmentTab, getEntryPageUrl
    });
})();
