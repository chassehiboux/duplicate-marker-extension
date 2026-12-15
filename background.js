// Этот скрипт обрабатывает фоновые операции расширения.

// --- Подключение модулей ---
try {
    importScripts('SupabaseSync/supabase_sync.js');
    importScripts('Check_INN_DeathDate/inn_death_background.js');
    importScripts('support/support_background.js');
    importScripts('GoogleSheets/problem_picker_background.js');
    importScripts('IdCardServiceInfo/status_lookup_background.js');
    importScripts('FsspRegistrySearch/fssp_registry_search_background.js');
    importScripts('StageTimer/department_conflicts.js');
    importScripts(
        'department_containers_catalog.js',
        'DepartmentContainers/engine_scope.js',
        'DepartmentContainers/engine/worker.js',
        'department_containers_chromium.js'
    );
    importScripts('extension_update_background.js');
    // importScripts('StageTimer/telemetry_background.js'); // Логика интегрирована внутрь
} catch (e) {
    console.error("Ошибка импорта скриптов в background.js:", e);
}

// === КОНФИГУРАЦИЯ GOOGLE ТАБЛИЦЫ ===
const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzkP1L4n2Qc_GR1RigdEnX1kiG4Hw4eE5V3cDNrm3VV4ZYT8db8yTUUKLng1Pvj4Cp7/exec';
const TELEMETRY_RETRIES = 3;
const telemetryQueue = [];
let isTelemetryQueueRunning = false;
const VZID_CAPTURE_TTL_MS = 30 * 60 * 1000;
const vzidCaptureStore = new Map();

function cleanupVzidCaptureStore() {
    const now = Date.now();
    for (const [token, payload] of vzidCaptureStore.entries()) {
        if (!payload || !payload.createdAtMs || (now - payload.createdAtMs) > VZID_CAPTURE_TTL_MS) {
            vzidCaptureStore.delete(token);
        }
    }
}

function createVzidToken() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    return `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

// --- Утилита для логирования ---
const LOG_KEY = 'extension_logs'; // Ключ для хранения логов в chrome.storage
const MAX_LOG_ENTRIES = 100; // Максимальное количество записей в логе
const DEPARTMENT_CONTAINER_STORAGE_KEY = 'dup_department_container_cookie_stores_v1';
const ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY = 'idCardCheckFailedReturnsByTab';
const ID_CARD_CHECK_TAB_SESSION_PREFIX = 'idCardCheckTabSession:';

// Не используем общий session-helper: Firefox-сборка переводит его в storage.local.
function idCardCheckTabSessionStorage(method, argument) {
    return new Promise((resolve, reject) => {
        const storage = chrome.storage && chrome.storage['session'];
        if (!storage) {
            reject(new Error('TAB_SESSION_STORAGE_UNAVAILABLE'));
            return;
        }
        storage[method](argument, (result) => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(result);
        });
    });
}

function normalizeIdCardCheckTabSession(raw, tabId) {
    const edocIds = [...new Set((Array.isArray(raw && raw.edocIds) ? raw.edocIds : [])
        .map((id) => String(id || '').trim()).filter(Boolean))];
    return {
        version: 1,
        tabId,
        edocIds,
        currentIndex: Math.min(Math.max(Math.trunc(Number(raw && raw.currentIndex) || 0), 0), Math.max(edocIds.length - 1, 0)),
        updatedAt: Number(raw && raw.updatedAt) || Date.now()
    };
}
const DEPARTMENT_CONTAINER_ICON = 'briefcase';

const addLog = (message) => {
  try {
    const timestamp = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const logEntry = `${timestamp}: ${message}`;
    
    chrome.storage.local.get(LOG_KEY, (data) => {
      let logs = data[LOG_KEY] || [];
      logs.unshift(logEntry);
      if (logs.length > MAX_LOG_ENTRIES) {
        logs.length = MAX_LOG_ENTRIES;
      }
      chrome.storage.local.set({ [LOG_KEY]: logs });
    });
  } catch(e) {
    console.error("Не удалось записать в лог расширения:", e);
  }
};

function createExtensionNotification(options) {
    if (!chrome.notifications || typeof chrome.notifications.create !== 'function') return;

    try {
        chrome.notifications.create(options, () => {
            if (chrome.runtime.lastError) {
                addLog(`Ошибка уведомления: ${chrome.runtime.lastError.message}`);
            }
        });
    } catch (e) {
        addLog(`Ошибка уведомления: ${e.message}`);
    }
}

function getContextualIdentitiesApi() {
    if (typeof browser !== 'undefined' && browser.contextualIdentities) {
        return { api: browser.contextualIdentities, promise: true };
    }
    if (typeof chrome !== 'undefined' && chrome.contextualIdentities) {
        return { api: chrome.contextualIdentities, promise: false };
    }
    return null;
}

function isDepartmentContainerSupported() {
    return !!(
        getContextualIdentitiesApi() &&
        chrome.tabs &&
        typeof chrome.tabs.create === 'function'
    );
}

function callContextualIdentityApi(method, ...args) {
    const apiInfo = getContextualIdentitiesApi();
    if (!apiInfo || typeof apiInfo.api[method] !== 'function') {
        return Promise.reject(new Error('CONTEXTUAL_IDENTITIES_UNSUPPORTED'));
    }

    if (apiInfo.promise) {
        return apiInfo.api[method](...args);
    }

    return new Promise((resolve, reject) => {
        try {
            apiInfo.api[method](...args, (result) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(result);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function chromeStorageGetAsync(keys) {
    return new Promise((resolve) => {
        try {
            chrome.storage.local.get(keys, (result) => resolve(result || {}));
        } catch (error) {
            resolve({});
        }
    });
}

function chromeStorageSetAsync(values) {
    return new Promise((resolve) => {
        try {
            chrome.storage.local.set(values, () => resolve(true));
        } catch (error) {
            resolve(false);
        }
    });
}

function chromeSessionStorageGetAsync(keys) {
    return new Promise((resolve) => {
        try {
            if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.get !== 'function') {
                resolve({});
                return;
            }
            chrome.storage.session.get(keys, (result) => resolve(result || {}));
        } catch (error) {
            resolve({});
        }
    });
}

function chromeSessionStorageSetAsync(values) {
    return new Promise((resolve) => {
        try {
            if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.set !== 'function') {
                resolve(false);
                return;
            }
            chrome.storage.session.set(values, () => resolve(!chrome.runtime.lastError));
        } catch (error) {
            resolve(false);
        }
    });
}

function delayAsync(timeoutMs) {
    return new Promise((resolve) => setTimeout(resolve, timeoutMs));
}

async function waitForTabCompleteAsync(tabId, timeoutMs = 15000) {
    const safeTimeoutMs = Math.max(1000, Number(timeoutMs) || 15000);
    const startedAt = Date.now();

    while ((Date.now() - startedAt) <= safeTimeoutMs) {
        try {
            const tab = await getTabAsync(tabId);
            if (tab && tab.status === 'complete') return tab;
        } catch (error) {
            // tab may still be initializing, keep waiting until timeout
        }
        await delayAsync(150);
    }

    return getTabAsync(tabId);
}

function getDupSyncStore() {
    return globalThis.__dupSupabaseSync || null;
}

async function dupSyncSetActionRule(path, status, tag, options = {}) {
    const store = getDupSyncStore();
    if (store && typeof store.setActionRule === 'function') {
        return store.setActionRule(path, status, tag, options);
    }
    return { success: false, error: 'SYNC_STORE_UNAVAILABLE' };
}

async function dupSyncAddProcessedEdocids(dateIso, dateKey, edocids, options = {}) {
    const store = getDupSyncStore();
    if (store && typeof store.addProcessedEdocids === 'function') {
        return store.addProcessedEdocids(dateIso, dateKey, edocids, options);
    }
    return { success: false, error: 'SYNC_STORE_UNAVAILABLE' };
}

async function dupSyncAddProcessedEditEdocid(dateIso, dateKey, path, edocid, options = {}) {
    const store = getDupSyncStore();
    if (store && typeof store.addProcessedEditEdocid === 'function') {
        return store.addProcessedEditEdocid(dateIso, dateKey, path, edocid, options);
    }
    return { success: false, error: 'SYNC_STORE_UNAVAILABLE' };
}

function normalizeDepartmentContainerTarget(data) {
    const raw = data && typeof data === 'object' ? data : {};
    const depid = String(raw.depid || '').trim();
    const url = String(raw.url || '').trim();
    const title = String(raw.title || '').trim();
    const color = String(raw.color || '').trim();
    const allowedColors = new Set(['blue', 'turquoise', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'toolbar']);

    if (!depid || !url || !title || !allowedColors.has(color)) return null;

    try {
        const parsedUrl = new URL(url);
        if (parsedUrl.protocol !== 'https:') return null;
    } catch (error) {
        return null;
    }

    return {
        depid,
        url,
        title,
        color,
        icon: DEPARTMENT_CONTAINER_ICON
    };
}

async function getDepartmentContainerMap() {
    const stored = await chromeStorageGetAsync(DEPARTMENT_CONTAINER_STORAGE_KEY);
    const rawMap = stored[DEPARTMENT_CONTAINER_STORAGE_KEY];
    return rawMap && typeof rawMap === 'object' ? rawMap : {};
}

async function setDepartmentContainerMap(nextMap) {
    await chromeStorageSetAsync({ [DEPARTMENT_CONTAINER_STORAGE_KEY]: nextMap || {} });
}

async function queryAllContextualIdentities() {
    try {
        const identities = await callContextualIdentityApi('query', {});
        return Array.isArray(identities) ? identities : [];
    } catch (error) {
        return [];
    }
}

let departmentContainerQueue = Promise.resolve();

function ensureDepartmentContainer(target) {
    const operation = departmentContainerQueue.then(() => resolveDepartmentContainer(target));
    departmentContainerQueue = operation.catch(() => {});
    return operation;
}

async function resolveDepartmentContainer(target) {
    if (!isDepartmentContainerSupported()) {
        throw new Error('CONTEXTUAL_IDENTITIES_UNSUPPORTED');
    }

    const map = await getDepartmentContainerMap();
    const identities = await queryAllContextualIdentities();
    const storedCookieStoreId = String(map[target.depid] || '').trim();
    let identity = storedCookieStoreId
        ? identities.find((item) => item && item.cookieStoreId === storedCookieStoreId)
        : null;

    if (!identity) {
        identity = identities.find((item) => item && item.name === target.title) || null;
    }

    if (identity && identity.cookieStoreId) {
        if (identity.name !== target.title || identity.color !== target.color || identity.icon !== target.icon) {
            try {
                identity = await callContextualIdentityApi('update', identity.cookieStoreId, {
                    name: target.title,
                    color: target.color,
                    icon: target.icon
                });
            } catch (error) {
                addLog(`Не удалось обновить контейнер ${target.title}: ${error.message || error}`);
            }
        }
        if (map[target.depid] !== identity.cookieStoreId) {
            map[target.depid] = identity.cookieStoreId;
            await setDepartmentContainerMap(map);
        }
        return identity;
    }

    const created = await callContextualIdentityApi('create', {
        name: target.title,
        color: target.color,
        icon: target.icon
    });
    if (!created || !created.cookieStoreId) {
        throw new Error('CONTAINER_CREATE_FAILED');
    }

    map[target.depid] = created.cookieStoreId;
    await setDepartmentContainerMap(map);
    return created;
}

function createTabAsync(createProperties) {
    const chromium = globalThis.DupDepartmentChromium;
    if (chromium) return chromium.createInternalTab(createProperties);
    return new Promise((resolve, reject) => {
        try {
            chrome.tabs.create(createProperties, (tab) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(tab || null);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function updateTabAsync(tabId, updateProperties, openerTabId) {
    const chromium = globalThis.DupDepartmentChromium;
    if (chromium) return chromium.updateInternalTab(tabId, updateProperties, openerTabId);
    return new Promise((resolve, reject) => {
        try {
            chrome.tabs.update(tabId, updateProperties, (tab) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(tab || null);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function removeTabAsync(tabId) {
    return new Promise((resolve, reject) => {
        try {
            chrome.tabs.remove(tabId, () => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(true);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function sendTabMessageAsync(tabId, message) {
    return new Promise((resolve) => {
        try {
            chrome.tabs.sendMessage(tabId, message, (response) => {
                void (chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '');
                resolve(response || null);
            });
        } catch (error) {
            resolve(null);
        }
    });
}

function getTabAsync(tabId) {
    return new Promise((resolve, reject) => {
        try {
            chrome.tabs.get(tabId, (tab) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(tab || null);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function queryTabsAsync(queryInfo = {}) {
    return new Promise((resolve, reject) => {
        try {
            chrome.tabs.query(queryInfo, (tabs) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(Array.isArray(tabs) ? tabs : []);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function normalizeEpguRegistryScanUrl(value, expectedHost) {
    const rawValue = String(value || '').trim();
    const normalizedHost = String(expectedHost || '').trim().toLowerCase();
    if (!rawValue || !normalizedHost) return '';

    try {
        const parsed = new URL(rawValue);
        if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== normalizedHost) return '';
        return parsed.toString();
    } catch (error) {
        return '';
    }
}

function normalizeEpguRegistryScanRequest(data) {
    const raw = data && typeof data === 'object' ? data : {};
    const baseHost = String(raw.baseHost || '').trim().toLowerCase();
    const checkDate = String(raw.checkDate || '').trim();
    const restoreDepid = String(raw.restoreDepid || '').trim();
    const restoreUrl = normalizeEpguRegistryScanUrl(raw.restoreUrl, baseHost);
    const rawDepartments = Array.isArray(raw.departments) ? raw.departments : [];
    const departments = [];
    const usedDepids = new Set();

    for (const item of rawDepartments) {
        const depid = String(item && item.depid || '').trim();
        const label = String(item && item.label || '').replace(/\s+/g, ' ').trim();
        const switchUrl = normalizeEpguRegistryScanUrl(item && item.switchUrl, baseHost);
        if (!depid || !label || !switchUrl || usedDepids.has(depid)) continue;
        usedDepids.add(depid);
        departments.push({ depid, label, switchUrl });
    }

    if (
        !baseHost ||
        !/^\d{2}\.\d{2}\.\d{4}$/.test(checkDate) ||
        !restoreDepid ||
        !restoreUrl ||
        departments.length < 1
    ) {
        return null;
    }

    return { baseHost, checkDate, restoreDepid, restoreUrl, departments };
}

function normalizeEpguRequestsWeekLoadRequest(data, sourceTab) {
    const raw = data && typeof data === 'object' ? data : {};
    const baseHost = String(raw.baseHost || '').trim().toLowerCase();
    const minDateKey = String(raw.minDateKey || '').trim();
    const maxDateKey = String(raw.maxDateKey || '').trim();
    let sourceHost = '';

    try {
        sourceHost = String(new URL(sourceTab && sourceTab.url || '').hostname || '').trim().toLowerCase();
    } catch (error) {
        sourceHost = '';
    }

    if (
        !baseHost ||
        baseHost !== sourceHost ||
        !/^\d{2}-\d{2}-\d{4}$/.test(minDateKey) ||
        !/^\d{2}-\d{2}-\d{4}$/.test(maxDateKey)
    ) {
        return null;
    }

    return { baseHost, minDateKey, maxDateKey };
}

async function collectEpguRequestsWeekRowsInTab(tabId, requestData) {
    const result = await executeScriptInTabAsync(tabId, async (payload) => {
        const normalizeText = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
        const toComparableDate = (value) => {
            const match = normalizeText(value).match(/^(\d{2})-(\d{2})-(\d{4})/);
            return match ? `${match[3]}${match[2]}${match[1]}` : '';
        };
        const minComparable = toComparableDate(payload.minDateKey);
        const maxComparable = toComparableDate(payload.maxDateKey);
        if (!minComparable || !maxComparable || minComparable > maxComparable) {
            return { success: false, error: 'INVALID_DATE_RANGE' };
        }
        if (String(window.location.hostname || '').trim().toLowerCase() !== payload.baseHost) {
            return { success: false, error: 'WRONG_BASE_HOST' };
        }

        const endpoint = new URL('/ovzid/epgurequests/data', window.location.origin);
        const collectedRows = [];

        try {
            const readPage = async (pageNo) => {
                const target = new URL(endpoint.toString());
                const params = {
                    _search: 'false',
                    rows: 300,
                    page: pageNo,
                    sidx: 'DateAdd',
                    sord: 'desc'
                };
                Object.entries(params).forEach(([key, value]) => target.searchParams.set(key, String(value)));
                const response = await fetch(target.toString(), {
                    method: 'GET',
                    credentials: 'include',
                    headers: { 'X-Requested-With': 'XMLHttpRequest' }
                });
                const responseText = await response.text();
                if (!response.ok) throw new Error(`HTTP_${response.status}`);

                let data = null;
                try {
                    data = JSON.parse(responseText);
                } catch (error) {
                    throw new Error('INVALID_JSON');
                }

                if (!Array.isArray(data?.rows)) throw new Error('INVALID_REQUEST_ROWS');
                const sourceRows = data.rows;
                const oldestComparable = sourceRows.reduce((oldest, item) => {
                    const date = toComparableDate(item?.cell?.CreateDate);
                    return date && (!oldest || date < oldest) ? date : oldest;
                }, '');
                return { data, sourceRows, oldestComparable };
            };

            let pageNo = 1;
            let page = await readPage(pageNo);
            const singleDay = minComparable === maxComparable;
            const reportedPages = Math.max(1, Number(page.data?.total || 1));
            const totalPages = singleDay ? reportedPages : Math.min(100, reportedPages);
            const totalRecords = Math.max(0, Number(page.data?.records || 0));
            if (singleDay && page.oldestComparable > maxComparable) {
                // Find the first page that can contain the requested day in the descending journal.
                let first = 2;
                let last = totalPages;
                let firstMatchingPage = null;
                while (first <= last) {
                    const middle = Math.floor((first + last) / 2);
                    const candidate = await readPage(middle);
                    if (candidate.oldestComparable > maxComparable) {
                        first = middle + 1;
                    } else {
                        firstMatchingPage = candidate;
                        pageNo = middle;
                        last = middle - 1;
                    }
                }
                if (!firstMatchingPage) return { success: true, rows: collectedRows, totalRecords };
                page = firstMatchingPage;
            }

            for (; pageNo <= totalPages; pageNo += 1) {
                page.sourceRows.forEach((item) => {
                    const cell = item && item.cell && typeof item.cell === 'object' ? item.cell : {};
                    const createDate = normalizeText(cell.CreateDate);
                    const comparableDate = toComparableDate(createDate);
                    if (!comparableDate) return;
                    if (comparableDate < minComparable || comparableDate > maxComparable) return;
                    collectedRows.push({
                        id: normalizeText(cell.Id || (item && item.id)),
                        orderId: normalizeText(cell.OrderId),
                        claimant: normalizeText(cell.Claimant),
                        statusName: normalizeText(cell.StatusName),
                        message: normalizeText(cell.Message),
                        createDate
                    });
                });

                if (page.oldestComparable && page.oldestComparable < minComparable) break;
                if (pageNo < totalPages) page = await readPage(pageNo + 1);
            }

            return { success: true, rows: collectedRows, totalRecords };
        } catch (error) {
            return {
                success: false,
                error: error && error.message ? error.message : 'FETCH_FAILED'
            };
        }
    }, [requestData], { world: 'MAIN' });

    if (!result || result.success !== true || !Array.isArray(result.rows)) {
        throw new Error(result && result.error ? result.error : 'EPGU_REQUEST_ROWS_UNAVAILABLE');
    }
    return result;
}

function normalizeEpguRegistryConductRequest(data) {
    const raw = data && typeof data === 'object' ? data : {};
    const baseHost = String(raw.baseHost || '').trim().toLowerCase();
    const checkDate = String(raw.checkDate || '').trim();
    const restoreDepid = String(raw.restoreDepid || '').trim();
    const targetDepid = String(raw.targetDepid || '').trim();
    const targetDepartment = String(raw.targetDepartment || '').replace(/\s+/g, ' ').trim();
    const restoreUrl = normalizeEpguRegistryScanUrl(raw.restoreUrl, baseHost);
    const targetUrl = normalizeEpguRegistryScanUrl(raw.targetUrl, baseHost);
    const registryId = String(raw.registryId || '').replace(/\s+/g, ' ').trim();
    const fileName = String(raw.fileName || '').replace(/\s+/g, ' ').trim();
    const typeName = String(raw.typeName || '').replace(/\s+/g, ' ').trim();
    const expectedStatusNames = Array.from(new Set(
        (Array.isArray(raw.expectedStatusNames) ? raw.expectedStatusNames : [])
            .map((value) => String(value || '').replace(/\s+/g, ' ').trim())
            .filter(Boolean)
    ));

    if (
        !baseHost ||
        !/^\d{2}\.\d{2}\.\d{4}$/.test(checkDate) ||
        !restoreDepid ||
        !targetDepid ||
        !targetDepartment ||
        !restoreUrl ||
        !targetUrl ||
        !registryId ||
        !fileName ||
        !typeName
    ) {
        return null;
    }

    return {
        baseHost,
        checkDate,
        restoreDepid,
        restoreUrl,
        targetDepid,
        targetDepartment,
        targetUrl,
        registryId,
        fileName,
        typeName,
        expectedStatusNames
    };
}

async function conductEpguRegistryInTab(tabId, requestData) {
    const result = await executeScriptInTabAsync(tabId, async (payload) => {
        const normalizeText = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
        const normalizeKey = (value) => normalizeText(value).replace(/[«»]/g, '"').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
        const delay = (timeoutMs) => new Promise((resolve) => setTimeout(resolve, timeoutMs));
        const isVisible = (element) => {
            if (!(element instanceof HTMLElement)) return false;
            const style = window.getComputedStyle(element);
            return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
        };
        const waitFor = async (getter, timeoutMs, errorCode) => {
            const startedAt = Date.now();
            while ((Date.now() - startedAt) <= timeoutMs) {
                try {
                    const value = getter();
                    if (value) return value;
                } catch (error) {
                    // The target can be rebuilt while jqGrid or the dialog is loading.
                }
                await delay(150);
            }
            throw new Error(errorCode);
        };
        const getCellText = (row, columnName) => {
            if (!(row instanceof HTMLElement)) return '';
            const cell = row.querySelector(`td[aria-describedby="list_${columnName}"]`);
            return normalizeText(cell && (cell.textContent || cell.innerText));
        };
        const getGridRows = () => Array.from(document.querySelectorAll('#list tbody > tr.jqgrow'));
        const findRegistryRow = () => {
            return getGridRows().find((row) => {
                const rowId = getCellText(row, 'Id');
                const fileName = getCellText(row, 'FileName');
                const typeName = getCellText(row, 'TypeName');
                return rowId === payload.registryId &&
                    normalizeKey(fileName) === normalizeKey(payload.fileName) &&
                    normalizeKey(typeName) === normalizeKey(payload.typeName);
            }) || null;
        };
        const getConductDialog = () => {
            for (const dialog of document.querySelectorAll('[role="dialog"], .ui-dialog')) {
                if (!isVisible(dialog)) continue;
                for (const iframe of dialog.querySelectorAll('iframe[src]')) {
                    const url = new URL(iframe.src, window.location.href);
                    if (url.origin === window.location.origin && url.pathname === '/ovzid/fsspreestr/process' &&
                        url.searchParams.get('Id') === payload.registryId) return { dialog, iframe };
                }
            }
            return null;
        };

        try {
            if (String(window.location.hostname || '').trim().toLowerCase() !== payload.baseHost) {
                throw new Error('Открылась другая база Пирамиды.');
            }

            const { grid, idFilter } = await waitFor(() => {
                const grid = document.getElementById('list');
                const idFilter = document.querySelector('#gs_list_Id, #gs_Id');
                return grid?.grid?.hDiv && !grid.grid.hDiv.loading &&
                    typeof window.jQuery === 'function' && idFilter instanceof HTMLInputElement
                    ? { grid, idFilter } : null;
            }, 20000, 'Не удалось открыть фильтр ID в журнале реестров.');
            const gridEvents = window.jQuery(grid);
            let searchCompleted = false;
            const onSearchComplete = () => { searchCompleted = true; };
            gridEvents.on('jqGridLoadComplete.epguRegistryConduct', onSearchComplete);
            try {
                idFilter.focus();
                idFilter.value = payload.registryId;
                idFilter.dispatchEvent(new Event('input', { bubbles: true }));
                idFilter.dispatchEvent(new Event('change', { bubbles: true }));
                const enterKey = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
                for (const eventType of ['keydown', 'keypress', 'keyup']) {
                    idFilter.dispatchEvent(new KeyboardEvent(eventType, enterKey));
                }
                await waitFor(
                    () => searchCompleted && !grid.grid.hDiv.loading,
                    30000,
                    `Пирамида не завершила поиск реестра № ${payload.registryId} по ID.`
                );
            } finally {
                gridEvents.off('jqGridLoadComplete.epguRegistryConduct', onSearchComplete);
            }

            const targetRow = findRegistryRow();
            if (!targetRow) throw new Error(`Не найден реестр № ${payload.registryId} с указанным именем файла и типом.`);
            const expectedStatuses = new Set(payload.expectedStatusNames.map(normalizeKey));
            const statusName = getCellText(targetRow, 'StatusName');
            if (expectedStatuses.size && !expectedStatuses.has(normalizeKey(statusName))) {
                throw new Error(`Статус реестра № ${payload.registryId} изменился: «${statusName}». Запустите проверку реестров ещё раз.`);
            }
            const checkbox = targetRow.querySelector('input.cbox[type="checkbox"], input[id^="jqg_list_"]');
            if (!(checkbox instanceof HTMLInputElement)) throw new Error('Не найден флажок выбора реестра.');
            if (!checkbox.checked) checkbox.click();
            const selected = document.querySelectorAll('#list tbody > tr.jqgrow input.cbox:checked');
            if (selected.length !== 1 || selected[0] !== checkbox) {
                throw new Error('В журнале должен быть выбран только указанный реестр.');
            }

            const conductToolbarButton = await waitFor(() => (
                Array.from(document.querySelectorAll('button, [role="button"]')).find((button) => {
                    const text = normalizeText(button.textContent || button.innerText);
                    return isVisible(button) &&
                        text.includes('Проведение реестра') &&
                        !text.includes('Отменить проведение реестра') &&
                        !button.disabled;
                }) || null
            ), 10000, 'Не найдена кнопка «Проведение реестра».');
            conductToolbarButton.click();

            const confirmButton = await waitFor(() => {
                const iframe = getConductDialog()?.iframe;
                const currentDocument = iframe?.contentDocument;
                if (!currentDocument || currentDocument.URL !== iframe.src || currentDocument.readyState === 'loading') return null;
                const button = currentDocument.querySelector('button#singlebutton');
                return button && !button.disabled && normalizeText(button.textContent) === 'Провести реестр'
                    ? button : null;
            }, 45000, `Не загрузилась кнопка «Провести реестр» для реестра № ${payload.registryId}.`);
            confirmButton.click();

            const message = await waitFor(() => {
                const currentDocument = getConductDialog()?.iframe.contentDocument;
                if (!currentDocument || !currentDocument.body) return '';
                const alerts = Array.from(currentDocument.querySelectorAll('[role="alert"], .alert'));
                const alertText = alerts.map((alert) => normalizeText(alert.textContent || alert.innerText)).find(Boolean);
                return alertText || '';
            }, 120000, 'Пирамида не сообщила результат проведения реестра.');
            const successPattern = new RegExp(`Реестр\\s+${payload.registryId}\\s*-\\s*Реестр провед[её]н`, 'i');
            if (!successPattern.test(message)) throw new Error(message);

            const closeButton = Array.from(getConductDialog()?.dialog.querySelectorAll('button') || []).find((button) => (
                normalizeText(button.textContent || button.innerText) === 'Закрыть'
            ));
            if (closeButton instanceof HTMLButtonElement) closeButton.click();

            return {
                success: true,
                registryId: payload.registryId,
                message
            };
        } catch (error) {
            return {
                success: false,
                error: error && error.message ? error.message : 'Не удалось провести реестр.'
            };
        }
    }, [requestData], { world: 'MAIN' });

    if (!result || result.success !== true) {
        throw new Error(result && result.error ? result.error : 'Не удалось провести реестр.');
    }
    return result;
}

async function collectEpguRegistryRowsInTab(tabId, requestData, detailCache = new Map(), onProgress = async () => {}) {
    const read = async (payload) => executeScriptInTabAsync(tabId, async (payload) => {
        const normalizeText = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
        if (String(window.location.hostname || '').trim().toLowerCase() !== payload.baseHost) {
            return { success: false, error: 'WRONG_BASE_HOST' };
        }

        const endpoint = new URL('/ovzid/fsspreestr/data', window.location.origin);
        const filters = {
            groupOp: 'AND',
            rules: [{
                field: 'CreateDate',
                op: 'cn',
                data: `${payload.checkDate}-${payload.checkDate}`
            }]
        };

        const fetchPage = async (pageNo) => {
            const target = new URL(endpoint.toString());
            const params = {
                page: pageNo,
                rows: 300,
                sidx: 'Id',
                sord: 'desc',
                _search: 'true',
                filters: JSON.stringify(filters)
            };
            Object.entries(params).forEach(([key, value]) => target.searchParams.set(key, String(value)));
            const response = await fetch(target.toString(), {
                method: 'GET',
                credentials: 'include',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            });
            const responseText = await response.text();
            if (!response.ok) {
                throw new Error(`HTTP_${response.status}`);
            }
            try {
                return JSON.parse(responseText);
            } catch (error) {
                throw new Error('INVALID_JSON');
            }
        };

        try {
            let rows = payload.detailRows;
            let totalPages = 0;
            if (!Array.isArray(rows)) {
            const firstPage = await fetchPage(1);
            if (!Array.isArray(firstPage.rows) || !Number.isInteger(Number(firstPage.total)) ||
                !Number.isInteger(Number(firstPage.records))) throw new Error('INVALID_REGISTRY_DATA');
            totalPages = Math.max(1, Number(firstPage && firstPage.total || 1));
            const sourceRows = Array.isArray(firstPage && firstPage.rows) ? firstPage.rows.slice() : [];
            for (let pageNo = 2; pageNo <= totalPages; pageNo += 1) {
                const nextPage = await fetchPage(pageNo);
                if (!Array.isArray(nextPage.rows) || Number(nextPage.records) !== Number(firstPage.records) ||
                    Number(nextPage.total) !== Number(firstPage.total)) throw new Error('REGISTRIES_CHANGED_DURING_SCAN');
                if (Array.isArray(nextPage && nextPage.rows)) sourceRows.push(...nextPage.rows);
            }

            if (sourceRows.length !== Number(firstPage.records)) throw new Error('INCOMPLETE_REGISTRY_ROWS');
            rows = sourceRows.map((item) => {
                const cell = item && item.cell && typeof item.cell === 'object' ? item.cell : {};
                return {
                    registryId: normalizeText(cell.Id || (item && item.id)),
                    statusName: normalizeText(cell.StatusName),
                    claimantName: normalizeText(cell.ClaimantName),
                    typeName: normalizeText(cell.TypeName),
                    fileName: normalizeText(cell.FileName),
                    createDate: normalizeText(cell.CreateDate)
                };
            }).filter((item) => (
                item.createDate.split(' ')[0] === payload.checkDate && (item.registryId || item.fileName) &&
                (!payload.registryId || item.registryId === payload.registryId)
            ));

            }
            if (payload.listOnly) return { success: true, rows, totalPages };
            for (const row of rows) {
                if (!row.registryId) throw new Error('REGISTRY_ID_MISSING');
                const statuses = new Set();
                let received = 0;
                let expected = null;
                let total = 1;
                for (let page = 1; page <= total; page += 1) {
                    const url = new URL(`/ovzid/fsspreestr/${encodeURIComponent(row.registryId)}/typedata`, window.location.origin);
                    Object.entries({ _search: false, rows: 2000, page, sidx: 'Id', sord: 'asc' })
                        .forEach(([key, value]) => url.searchParams.set(key, String(value)));
                    const response = await fetch(url.toString(), {
                        credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' }
                    });
                    if (!response.ok) throw new Error(`DETAIL_HTTP_${response.status}`);
                    const data = await response.json();
                    if (!Array.isArray(data.rows) || !Number.isInteger(Number(data.total)) ||
                        !Number.isInteger(Number(data.records)) || Number(data.records) < 0 || Number(data.total) < 0) {
                        throw new Error('INVALID_DETAIL_DATA');
                    }
                    if (page === 1) {
                        total = Math.max(1, Number(data.total));
                        expected = Number(data.records);
                    } else if (Number(data.records) !== expected || Math.max(1, Number(data.total)) !== total) {
                        throw new Error('DETAIL_CHANGED_DURING_SCAN');
                    }
                    received += data.rows.length;
                    for (const item of data.rows) {
                        const cell = item && item.cell;
                        if (!cell || typeof cell.StatusName !== 'string') throw new Error('DETAIL_STATUS_MISSING');
                        const status = normalizeText(cell.StatusName)
                            .replace(/^[\p{Pd}\u2212\s]+|[\p{Pd}\u2212\s]+$/gu, '')
                            .toLowerCase()
                            .replace(/ё/g, 'е');
                        statuses.add(status);
                    }
                }
                if (received !== expected) throw new Error('INCOMPLETE_DETAIL_ROWS');
                row.rowCount = received;
                row.hasUnknown = statuses.has('неизвестно');
                row.hasCaseSearch = statuses.has('поиск дела произведен');
            }

            return { success: true, rows, totalPages };
        } catch (error) {
            return {
                success: false,
                error: error && error.message ? error.message : 'FETCH_FAILED'
            };
        }
    }, [payload], { world: 'MAIN' });

    const result = await read({ ...requestData, listOnly: true });
    if (!result || result.success !== true || !Array.isArray(result.rows)) {
        throw new Error(result && result.error ? result.error : 'REGISTRY_ROWS_UNAVAILABLE');
    }
    const rows = result.rows;
    let reused = 0;
    await onProgress({ registryCurrent: 0, registryTotal: rows.length, registryReused: reused });
    let next = 0;
    let completed = 0;
    let failure = null;
    const workers = Array.from({ length: Math.min(4, rows.length) }, async () => {
        while (!failure && next < rows.length) {
            const row = rows[next++];
            try {
                if (!row.registryId) throw new Error('REGISTRY_ID_MISSING');
                const key = `${requestData.baseHost}|${row.registryId}`;
                if (detailCache.has(key)) {
                    reused += 1;
                } else {
                    // Cache the in-flight promise too: simultaneous copies share one request.
                    detailCache.set(key, read({ ...requestData, detailRows: [row] }).then((checked) => {
                        if (!checked || checked.success !== true || !checked.rows || checked.rows.length !== 1) {
                            throw new Error(checked && checked.error ? checked.error : 'REGISTRY_DETAILS_UNAVAILABLE');
                        }
                        const [details] = checked.rows;
                        return {
                            rowCount: details.rowCount,
                            hasUnknown: details.hasUnknown,
                            hasCaseSearch: details.hasCaseSearch
                        };
                    }).catch((error) => {
                        detailCache.delete(key);
                        throw error;
                    }));
                }
                Object.assign(row, await detailCache.get(key));
                completed += 1;
                await onProgress({ registryCurrent: completed, registryTotal: rows.length, registryReused: reused });
            } catch (error) {
                failure = failure || error;
            }
        }
    });
    // Drain all requests before changing department, including on failure.
    await Promise.all(workers);
    if (failure) throw failure;
    return rows;
}

async function verifyEpguRegistryDepartmentInTab(tabId, depid) {
    const activeDepid = await executeScriptInTabAsync(tabId, () => {
        const activeLink = document.querySelector('a.department-switch.active');
        if (!(activeLink instanceof HTMLAnchorElement)) return '';
        const attrDepid = String(activeLink.getAttribute('data-depid') || activeLink.getAttribute('depid') || '').trim();
        if (attrDepid) return attrDepid;
        try {
            const match = String(new URL(activeLink.href, window.location.origin).pathname || '')
                .match(/\/login\/department\/(\d+)(?:\/|$)/i);
            return match ? match[1] : '';
        } catch (error) {
            return '';
        }
    }, [], { world: 'MAIN' });
    return String(activeDepid || '').trim() === String(depid || '').trim();
}

async function navigateEpguRegistryWorkerTab(tabId, targetUrl, expectedDepid) {
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
            await updateTabAsync(tabId, { url: targetUrl, active: false });
            await waitForTabCompleteAsync(tabId, 30000);
            await delayAsync(350);
            if (!expectedDepid || await verifyEpguRegistryDepartmentInTab(tabId, expectedDepid)) return true;
            lastError = new Error('DEPARTMENT_NOT_SELECTED');
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('DEPARTMENT_NAVIGATION_FAILED');
}

let epguRegistrySaveQueue = Promise.resolve();

function saveEpguRegistryDay({ host, dateKey, retainedDates, result, dailyVolume }) {
    const storageKey = 'dup_epgu_registry_check_cache_v1';
    const save = epguRegistrySaveQueue.then(async () => {
        const stored = await chromeStorageGetAsync([storageKey]);
        const previous = stored[storageKey] || {};
        const dates = Object.fromEntries(Object.entries(previous.dates || {})
            .filter(([key]) => retainedDates.includes(key)));
        if (retainedDates.includes(previous.dateKey) && previous.bases && !dates[previous.dateKey]) {
            dates[previous.dateKey] = { bases: previous.bases };
        }
        if (retainedDates.includes(dateKey)) {
            dates[dateKey] = { bases: { ...dates[dateKey]?.bases, [host]: result } };
        }
        const volumeByBase = { ...previous.volumeByBase };
        if (dailyVolume) {
            volumeByBase[host] = { ...volumeByBase[host], [dateKey]: dailyVolume };
        }
        const cache = { dates, volumeByBase };
        await new Promise((resolve, reject) => {
            chrome.storage.local.set({ [storageKey]: cache }, () => {
                const error = chrome.runtime.lastError;
                if (error) reject(new Error(error.message));
                else resolve();
            });
        });
        return cache;
    });
    epguRegistrySaveQueue = save.catch(() => {});
    return save;
}

async function usesDepartmentTaskContainers(sourceTab, url = sourceTab.url) {
    const chromium = globalThis.DupDepartmentChromium;
    if (chromium) return chromium.usesDepartmentContainers(sourceTab.id, url || '');
    if (!isDepartmentContainerSupported() || !url) return false;
    const host = new URL(url).hostname;
    if (!globalThis.DupDepartmentCatalog.colors[host]) return false;
    if (sourceTab.cookieStoreId?.startsWith('firefox-container-')) return true;
    const settings = await chromeStorageGetAsync('setting_department_containers');
    return settings.setting_department_containers !== false;
}

async function createDepartmentTaskTab(sourceTab, url, depid, beforeNavigate, directUrl = url) {
    const properties = { url, active: Boolean(beforeNavigate) };
    if (Number.isInteger(sourceTab.windowId)) properties.windowId = sourceTab.windowId;
    const chromium = globalThis.DupDepartmentChromium;
    if (chromium) return chromium.createDepartmentTab(properties, depid, beforeNavigate, directUrl);
    const targetUrl = new URL(url);
    const { departments, colors } = globalThis.DupDepartmentCatalog;
    const department = departments[depid];
    if (department?.host !== targetUrl.hostname ||
        targetUrl.pathname.match(/^\/login\/department\/(\d+)(?:\/|$)/i)?.[1] !== depid) {
        throw new Error('Адрес вкладки не соответствует контейнеру департамента.');
    }
    if (new URL(directUrl).origin !== targetUrl.origin) throw new Error('Адрес страницы относится к другой базе.');
    const identity = await ensureDepartmentContainer({
        depid, title: department.title, color: colors[department.host], icon: DEPARTMENT_CONTAINER_ICON
    });
    properties.cookieStoreId = identity.cookieStoreId;
    if (!beforeNavigate) return createTabAsync({ ...properties, url: directUrl });
    const tab = await createTabAsync({ ...properties, url: 'about:blank', active: false });
    if (!Number.isInteger(tab?.id)) throw new Error('Не удалось открыть вкладку департамента.');
    try {
        await beforeNavigate(tab.id);
        await updateTabAsync(tab.id, { url: directUrl });
    } catch (error) {
        await removeTabAsync(tab.id).catch(() => {});
        throw error;
    }
    await updateTabAsync(tab.id, { active: true }).catch(() => {});
    return tab;
}

async function createEpguRegistryWorkerTab(sourceTab, url, depid, directUrl) {
    if (depid) return createDepartmentTaskTab(sourceTab, url, depid, undefined, directUrl);
    const properties = { url, active: false, openerTabId: sourceTab.id };
    if (Number.isInteger(sourceTab.windowId)) properties.windowId = sourceTab.windowId;
    if (sourceTab.cookieStoreId) properties.cookieStoreId = sourceTab.cookieStoreId;
    return createTabAsync(properties);
}

const epguSummaryReopenKey = (tabId) => `epguSummaryReopen:${tabId}`;
const epguSummaryReopenTtl = 15 * 60 * 1000;
const epguSummaryPath = /^\/ovzid\/epgurequests\/?$/i;
let epguSummaryReopenReads = Promise.resolve();

async function prepareEpguSummaryReopen(sender, data) {
    const source = new URL(sender.url);
    const target = data?.url ? new URL(data.url) : source;
    const depid = String(data?.depid || '');
    const selectedDateKey = String(data?.selectedDateKey || '');
    const department = globalThis.DupDepartmentCatalog.departments[depid];
    const targetPath = data?.url
        ? target.pathname.match(/^\/login\/department\/(\d+)(\/.*)$/i)
        : [null, depid, source.pathname];
    if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !epguSummaryPath.test(source.pathname) ||
        !/^\d{2}-\d{2}-\d{4}$/.test(selectedDateKey) || (data?.url ? department?.host !== target.hostname : !/^\d+$/.test(depid)) ||
        target.protocol !== 'https:' || target.username || target.password ||
        targetPath?.[1] !== depid || !epguSummaryPath.test(targetPath[2])) {
        throw new Error('Не удалось определить вкладку и департамент для открытия сводки.');
    }

    const pending = { depid, host: target.host, selectedDateKey, expiresAt: Date.now() + epguSummaryReopenTtl };
    const save = (tabId) => idCardCheckTabSessionStorage('set', { [epguSummaryReopenKey(tabId)]: pending });
    if (data.url && await usesDepartmentTaskContainers(sender.tab, target.href)) {
        const tab = await createDepartmentTaskTab(sender.tab, target.href, depid, save);
        return { success: true, tabId: tab.id };
    }
    await save(sender.tab.id);
    return { success: true, tabId: sender.tab.id, navigateInPlace: true };
}

function readEpguSummaryReopen(sender, depid) {
    const operation = epguSummaryReopenReads.then(async () => {
        const source = new URL(sender.url);
        if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !epguSummaryPath.test(source.pathname)) return null;
        const key = epguSummaryReopenKey(sender.tab.id);
        const pending = (await idCardCheckTabSessionStorage('get', key))?.[key];
        if (!pending) return null;
        if (Date.now() >= pending.expiresAt) {
            await idCardCheckTabSessionStorage('remove', key);
            return null;
        }
        if (source.host !== pending.host || (depid && depid !== pending.depid)) return null;
        if (depid) await idCardCheckTabSessionStorage('remove', key);
        return pending;
    });
    epguSummaryReopenReads = operation.catch(() => {});
    return operation;
}

async function waitForEpguDepartmentWorker(tabId, depid, label) {
    const tab = await waitForTabCompleteAsync(tabId, 30000);
    if (tab?.status === 'complete' && await verifyEpguRegistryDepartmentInTab(tabId, depid)) return;
    throw new Error(`Откройте департамент «${label}» через меню «Пирамиды», войдите в его контейнер и повторите операцию.`);
}

function getEpguRegistryWorkerSwitchUrl(switchUrl) {
    const url = new URL(switchUrl);
    url.pathname = url.pathname.replace(/^(\/login\/department\/\d+)(?:\/.*)?$/i, '$1/ovzid/fsspreestr');
    url.hash = '';
    return url.href;
}

async function openEpguRegistryListInContainer(tabId, directUrl, switchUrl, department) {
    const tab = await waitForTabCompleteAsync(tabId, 30000);
    const loadedUrl = tab?.url ? new URL(tab.url) : null;
    if (tab?.status === 'complete' && loadedUrl?.origin === new URL(directUrl).origin &&
        /^\/ovzid\/fsspreestr\/?$/i.test(loadedUrl.pathname) &&
        await verifyEpguRegistryDepartmentInTab(tabId, department.depid)) return;
    await updateTabAsync(tabId, { url: switchUrl, active: false });
    await waitForEpguDepartmentWorker(tabId, department.depid, department.label);
}

async function runEpguRegistryScan(sourceTab, scanRequest) {
    const sourceTabId = sourceTab && Number.isInteger(sourceTab.id) ? sourceTab.id : null;
    if (!Number.isInteger(sourceTabId)) throw new Error('NO_SOURCE_TAB');

    const isolated = await usesDepartmentTaskContainers(sourceTab);
    let workerTabId = null;
    let restoreCompleted = false;
    let scanError = null;
    let cleanupWarning = '';
    const collectedRows = [];
    const detailCache = new Map();

    try {
        if (!isolated) {
            const worker = await createEpguRegistryWorkerTab(sourceTab, 'about:blank');
            workerTabId = worker?.id;
            if (!Number.isInteger(workerTabId)) throw new Error('NO_WORKER_TAB');
        }

        for (let index = 0; index < scanRequest.departments.length; index += 1) {
            const department = scanRequest.departments[index];
            await sendTabMessageAsync(sourceTabId, {
                action: 'EPGU_REGISTRY_SCAN_PROGRESS',
                data: {
                    current: index,
                    total: scanRequest.departments.length,
                    department: department.label
                }
            });

            let departmentRows = null;
            try {
                const switchUrl = getEpguRegistryWorkerSwitchUrl(department.switchUrl);
                if (isolated) {
                    const directUrl = new URL('/ovzid/fsspreestr', switchUrl).href;
                    const worker = await createEpguRegistryWorkerTab(sourceTab, switchUrl, department.depid, directUrl);
                    workerTabId = worker?.id;
                    if (!Number.isInteger(workerTabId)) throw new Error('NO_WORKER_TAB');
                    await openEpguRegistryListInContainer(workerTabId, directUrl, switchUrl, department);
                } else {
                    await navigateEpguRegistryWorkerTab(workerTabId, switchUrl, department.depid);
                }
                let lastFetchError = null;
                for (let attempt = 1; attempt <= 2; attempt += 1) {
                    try {
                        departmentRows = await collectEpguRegistryRowsInTab(workerTabId, {
                            baseHost: scanRequest.baseHost,
                            checkDate: scanRequest.checkDate
                        }, detailCache, async (counts) => {
                            await sendTabMessageAsync(sourceTabId, {
                                action: 'EPGU_REGISTRY_SCAN_PROGRESS',
                                data: { current: index, total: scanRequest.departments.length,
                                    department: department.label, ...counts }
                            });
                        });
                        break;
                    } catch (error) {
                        lastFetchError = error;
                        if (attempt < 2) await delayAsync(500);
                    }
                }
                if (!Array.isArray(departmentRows)) throw lastFetchError || new Error('REGISTRY_FETCH_FAILED');
            } catch (error) {
                throw new Error(
                    `Не удалось проверить департамент «${department.label}»: ${error && error.message ? error.message : error}`
                );
            } finally {
                if (isolated && Number.isInteger(workerTabId)) {
                    try {
                        await removeTabAsync(workerTabId);
                    } catch {
                        cleanupWarning = 'Не удалось закрыть служебную вкладку.';
                    }
                    workerTabId = null;
                }
            }
            departmentRows.forEach((row) => {
                collectedRows.push({
                    ...row,
                    department: department.label,
                    depid: department.depid
                });
            });

            await sendTabMessageAsync(sourceTabId, {
                action: 'EPGU_REGISTRY_SCAN_PROGRESS',
                data: {
                    current: index + 1,
                    total: scanRequest.departments.length,
                    department: department.label
                }
            });
        }
    } catch (error) {
        scanError = error;
    } finally {
        if (Number.isInteger(workerTabId)) {
            try {
                await sendTabMessageAsync(sourceTabId, {
                    action: 'EPGU_REGISTRY_SCAN_PROGRESS',
                    data: {
                        current: scanRequest.departments.length,
                        total: scanRequest.departments.length,
                        department: 'Возврат исходного департамента',
                        restoring: true
                    }
                });
                await navigateEpguRegistryWorkerTab(workerTabId, scanRequest.restoreUrl, scanRequest.restoreDepid);
                restoreCompleted = true;
            } catch {
                cleanupWarning = 'Не удалось подтвердить возврат исходного департамента. Служебная вкладка оставлена открытой.';
            }

            if (restoreCompleted) {
                try {
                    await removeTabAsync(workerTabId);
                } catch {
                    cleanupWarning = 'Не удалось закрыть служебную вкладку.';
                }
            } else {
                try {
                    await updateTabAsync(workerTabId, { active: true });
                } catch (error) {
                    // The cleanup warning still explains that the department was not restored.
                }
            }
        } else {
            restoreCompleted = true;
        }

        if (restoreCompleted) {
            try {
                await updateTabAsync(sourceTabId, { active: true });
            } catch (error) {
                // The scan result can still be returned if the source tab was closed meanwhile.
            }
        }
    }

    if (scanError) {
        if (cleanupWarning) throw new Error(`${scanError.message} ${cleanupWarning}`);
        throw scanError;
    }

    return {
        rows: collectedRows,
        departmentCount: scanRequest.departments.length,
        cleanupWarning
    };
}

async function runEpguRegistryConduct(sourceTab, conductRequest) {
    const sourceTabId = sourceTab && Number.isInteger(sourceTab.id) ? sourceTab.id : null;
    if (!Number.isInteger(sourceTabId)) throw new Error('NO_SOURCE_TAB');

    const isolated = await usesDepartmentTaskContainers(sourceTab);
    let workerTabId = null;
    let restoreCompleted = false;
    let conductError = null;
    let conductResult = null;

    try {
        const workerTab = await createEpguRegistryWorkerTab(
            sourceTab, conductRequest.targetUrl, isolated ? conductRequest.targetDepid : undefined
        );
        workerTabId = workerTab && Number.isInteger(workerTab.id) ? workerTab.id : null;
        if (!Number.isInteger(workerTabId)) throw new Error('Не удалось открыть служебную вкладку.');

        if (isolated) {
            await waitForEpguDepartmentWorker(workerTabId, conductRequest.targetDepid, conductRequest.targetDepartment);
        } else {
            await navigateEpguRegistryWorkerTab(workerTabId, conductRequest.targetUrl, conductRequest.targetDepid);
        }
        conductResult = await conductEpguRegistryInTab(workerTabId, conductRequest);
        const checkedRows = await collectEpguRegistryRowsInTab(workerTabId, conductRequest);
        const checkedRegistry = checkedRows.find((row) => row.registryId === conductRequest.registryId);
        if (!checkedRegistry?.statusName) throw new Error('После проведения не удалось прочитать статус реестра. Повторите проверку.');
        conductResult.statusName = checkedRegistry.statusName;
        conductResult.rowCount = checkedRegistry.rowCount;
        conductResult.hasUnknown = checkedRegistry.hasUnknown;
        conductResult.hasCaseSearch = checkedRegistry.hasCaseSearch;
    } catch (error) {
        conductError = error;
    } finally {
        if (Number.isInteger(workerTabId)) {
            try {
                if (!isolated) {
                    await navigateEpguRegistryWorkerTab(workerTabId, conductRequest.restoreUrl, conductRequest.restoreDepid);
                }
                restoreCompleted = true;
            } catch (error) {
                if (!conductError) {
                    conductError = new Error(`Не удалось вернуть исходный департамент: ${error && error.message ? error.message : error}`);
                }
            }

            if (restoreCompleted) {
                try {
                    await removeTabAsync(workerTabId);
                } catch (error) {
                    if (!conductError) conductError = error;
                }
            } else {
                try {
                    await updateTabAsync(workerTabId, { active: true });
                } catch (error) {
                    // The error below tells the user that manual restoration is required.
                }
            }
        } else {
            restoreCompleted = true;
        }

        if (restoreCompleted) {
            try {
                await updateTabAsync(sourceTabId, { active: true });
            } catch (error) {
                // The result can still be returned if the source tab was closed meanwhile.
            }
        }
    }

    if (!restoreCompleted) {
        throw new Error('Не удалось подтвердить возврат исходного департамента. Служебная вкладка оставлена открытой.');
    }
    if (conductError) throw conductError;
    if (!conductResult) throw new Error('Пирамида не вернула результат проведения реестра.');
    return conductResult;
}

function executeScriptInTabAsync(tabId, func, args = [], options = {}) {
    return new Promise((resolve, reject) => {
        try {
            const request = {
                target: { tabId: Number(tabId) },
                func,
                args: Array.isArray(args) ? args : []
            };
            if (options && options.world) {
                request.world = options.world;
            }

            chrome.scripting.executeScript(request, (results) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(Array.isArray(results) && results[0] ? results[0].result : null);
            });
        } catch (error) {
            reject(error);
        }
    });
}

function executeScriptInAllFramesAsync(tabId, func, args = [], options = {}) {
    return new Promise((resolve, reject) => {
        try {
            const request = {
                target: { tabId: Number(tabId), allFrames: true },
                func,
                args: Array.isArray(args) ? args : []
            };
            if (options && options.world) {
                request.world = options.world;
            }

            chrome.scripting.executeScript(request, (results) => {
                const runtimeError = chrome.runtime && chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : '';
                if (runtimeError) {
                    reject(new Error(runtimeError));
                    return;
                }
                resolve(Array.isArray(results) ? results.map((entry) => entry && entry.result) : []);
            });
        } catch (error) {
            reject(error);
        }
    });
}

async function prepareIdCardCheckEditedocReturnAsync(tabId, edocId, transitionText, timeoutMs = 20000) {
    await waitForTabCompleteAsync(tabId, Math.min(Math.max(1000, Number(timeoutMs) || 20000), 15000));

    const result = await executeScriptInTabAsync(
        tabId,
        (expectedEdocId, actionText) => {
            const HISTORY_PREFIX = 'Документ пришел с ';

            const normalizeText = (value) => String(value === undefined || value === null ? '' : value).trim();
            const normalizeStageText = (value) => String(value || '')
                .toLowerCase()
                .replace(/ё/g, 'е')
                .replace(/[,.;:!?()"`'«»\[\]{}]/g, ' ')
                .replace(/\bоконченые\b/g, 'оконченные')
                .replace(/\bвовзращенн/g, 'возвращенн')
                .replace(/\bвозвращеные\b/g, 'возвращенные')
                .replace(/\s+/g, ' ')
                .trim();
            const formatTm = (stage, status) => {
                const normalizedStage = normalizeText(stage);
                const normalizedStatus = normalizeText(status);
                if (normalizedStage && normalizedStatus) return `${normalizedStage}\\${normalizedStatus}`;
                return normalizedStage || normalizedStatus;
            };
            const splitTmValue = (tmText) => {
                const normalizedTmText = normalizeText(tmText);
                const separatorIndex = normalizedTmText.indexOf('\\');
                if (separatorIndex < 0) {
                    return {
                        tmText: normalizedTmText,
                        stage: normalizedTmText,
                        status: ''
                    };
                }
                return {
                    tmText: normalizedTmText,
                    stage: normalizedTmText.slice(0, separatorIndex).trim(),
                    status: normalizedTmText.slice(separatorIndex + 1).trim()
                };
            };
            const parseOptionText = (text) => {
                const normalizedOptionText = normalizeText(text);
                const separatorIndex = normalizedOptionText.indexOf(' / ');
                if (separatorIndex < 0) {
                    return {
                        text: normalizedOptionText,
                        stage: normalizedOptionText,
                        status: ''
                    };
                }
                return {
                    text: normalizedOptionText,
                    stage: normalizedOptionText.slice(0, separatorIndex).trim(),
                    status: normalizedOptionText.slice(separatorIndex + 3).trim()
                };
            };
            const collectTransitionCandidates = (text) => {
                const normalizedActionText = normalizeText(text);
                if (!normalizedActionText.startsWith(HISTORY_PREFIX)) return [];

                const body = normalizedActionText.slice(HISTORY_PREFIX.length).trim();
                const candidates = [];
                const seen = new Set();
                let searchIndex = 0;

                while (searchIndex >= 0 && searchIndex < body.length) {
                    const separatorIndex = body.indexOf(' на ', searchIndex);
                    if (separatorIndex < 0) break;

                    const previousTm = body.slice(0, separatorIndex).trim();
                    const currentTm = body.slice(separatorIndex + 4).trim();
                    const previous = splitTmValue(previousTm);
                    const current = splitTmValue(currentTm);
                    if (previous.stage && previous.status && current.stage && current.status) {
                        const key = `${previous.tmText}|||${current.tmText}`;
                        if (!seen.has(key)) {
                            seen.add(key);
                            candidates.push({
                                previousTm: previous.tmText,
                                previousStage: previous.stage,
                                previousStatus: previous.status,
                                currentTm: current.tmText,
                                currentStage: current.stage,
                                currentStatus: current.status
                            });
                        }
                    }

                    searchIndex = separatorIndex + 4;
                }

                return candidates;
            };
            const getEditedocEdocId = () => {
                try {
                    return normalizeText(new URL(window.location.href).searchParams.get('edocid'));
                } catch (error) {
                    return '';
                }
            };
            const getDocumentSummary = () => {
                const title = normalizeText(document.title || '');
                const href = normalizeText(window.location.href || '');
                const bodyText = normalizeText((document.body && document.body.textContent) ? document.body.textContent : '').slice(0, 240);
                return [title ? `title=${title}` : '', href ? `url=${href}` : '', bodyText ? `body=${bodyText}` : '']
                    .filter(Boolean)
                    .join(', ');
            };
            const isEditedocLocation = () => {
                const pathname = String(window.location.pathname || '').toLowerCase();
                if (!pathname.includes('/ovzid/actions/editedoc')) return false;
                const currentEdocId = getEditedocEdocId();
                return !normalizeText(expectedEdocId) || currentEdocId === normalizeText(expectedEdocId);
            };
            const collectStatusOptions = () => {
                const select = document.querySelector('select[name="StatusID"]');
                if (!(select instanceof HTMLSelectElement)) return [];
                return Array.from(select.options).map((option) => {
                    const parsed = parseOptionText(option.textContent || '');
                    return {
                        value: normalizeText(option.value),
                        text: parsed.text,
                        stage: parsed.stage,
                        status: parsed.status,
                        normalizedStage: normalizeStageText(parsed.stage),
                        normalizedStatus: normalizeStageText(parsed.status),
                        selected: option.selected === true
                    };
                });
            };
            const isStatusOptionMatch = (option, stage, status) => (
                !!(
                    option &&
                    option.value &&
                    option.normalizedStage === normalizeStageText(stage) &&
                    option.normalizedStatus === normalizeStageText(status)
                )
            );
            const findStatusOption = (options, stage, status) => {
                return (Array.isArray(options) ? options : []).find((option) => (
                    isStatusOptionMatch(option, stage, status)
                )) || null;
            };
            const getSelectedCurrentOption = (options) => (
                (Array.isArray(options) ? options : []).find((option) => option && option.selected) || null
            );
            const getSubmitButton = () => Array.from(document.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]')).find((element) => {
                if (!(element instanceof HTMLButtonElement) && !(element instanceof HTMLInputElement)) return false;
                const text = normalizeStageText(element.textContent || element.getAttribute('value') || '');
                return text.includes(normalizeStageText('Сохранить'));
            }) || null;
            const triggerReturn = (statusOptionValue) => {
                const select = document.querySelector('select[name="StatusID"]');
                const submitButton = getSubmitButton();
                const form = select instanceof HTMLSelectElement ? select.closest('form') : null;

                if (!(select instanceof HTMLSelectElement) || !(form instanceof HTMLFormElement)) {
                    throw new Error('На форме editedoc не найдены нужные элементы.');
                }

                select.value = normalizeText(statusOptionValue);
                select.dispatchEvent(new Event('input', { bubbles: true }));
                select.dispatchEvent(new Event('change', { bubbles: true }));

                if (typeof form.requestSubmit === 'function') {
                    form.requestSubmit(
                        submitButton instanceof HTMLButtonElement || submitButton instanceof HTMLInputElement
                            ? submitButton
                            : undefined
                    );
                    return;
                }

                if (submitButton instanceof HTMLButtonElement || submitButton instanceof HTMLInputElement) {
                    submitButton.click();
                    return;
                }

                form.submit();
            };

            if (!isEditedocLocation()) {
                return {
                    success: false,
                    error: `Во вкладке EdocID ${normalizeText(expectedEdocId)} не открыта форма editedoc. ${getDocumentSummary()}`
                };
            }

            const statusOptions = collectStatusOptions();
            if (!statusOptions.length) {
                return {
                    success: false,
                    error: 'На форме editedoc не найден dropdown со стадиями/статусами.'
                };
            }

            const candidates = collectTransitionCandidates(actionText);
            if (!candidates.length) {
                return {
                    success: false,
                    error: `Не удалось разобрать предыдущую ТМ из action_history: ${normalizeText(actionText)}`
                };
            }

            const selectedCurrentOption = getSelectedCurrentOption(statusOptions);
            const resolvedCandidates = candidates.map((candidate) => ({
                ...candidate,
                matchedOption: findStatusOption(statusOptions, candidate.previousStage, candidate.previousStatus),
                currentMatchesSelected: !!selectedCurrentOption && isStatusOptionMatch(
                    selectedCurrentOption,
                    candidate.currentStage,
                    candidate.currentStatus
                )
            }));
            const resolvedPreviousTm = resolvedCandidates.find((candidate) => (
                candidate.currentMatchesSelected && candidate.matchedOption
            )) || resolvedCandidates.find((candidate) => (
                candidate.currentMatchesSelected
            )) || resolvedCandidates.find((candidate) => (
                candidate.matchedOption
            )) || resolvedCandidates[0] || null;

            const previousTmText = formatTm(
                resolvedPreviousTm && resolvedPreviousTm.previousStage,
                resolvedPreviousTm && resolvedPreviousTm.previousStatus
            );
            if (!resolvedPreviousTm || !resolvedPreviousTm.matchedOption) {
                return {
                    success: true,
                    submitted: false,
                    previousTmText
                };
            }

            setTimeout(() => {
                try {
                    triggerReturn(resolvedPreviousTm.matchedOption.value);
                } catch (error) {
                    console.error('Не удалось отправить форму editedoc для возврата на предыдущую ТМ.', error);
                }
            }, 0);

            return {
                success: true,
                submitted: true,
                previousTmText
            };
        },
        [edocId, transitionText]
    );

    if (!result || result.success !== true) {
        throw new Error(result && result.error ? result.error : `Не удалось подготовить editedoc для EdocID ${String(edocId || '').trim()}.`);
    }
    return result;
}

async function confirmIdCardCheckEditedocReturnAsync(tabId, edocId, timeoutMs = 30000) {
    const safeTimeoutMs = Math.max(1000, Number(timeoutMs) || 30000);
    const startedAt = Date.now();
    let lastSummary = '';

    while ((Date.now() - startedAt) <= safeTimeoutMs) {
        try {
            await waitForTabCompleteAsync(tabId, Math.min(5000, Math.max(1000, safeTimeoutMs - (Date.now() - startedAt))));
        } catch (error) {
            // tab may be navigating between checks
        }

        const result = await executeScriptInTabAsync(
            tabId,
            (expectedEdocId) => {
                const normalizeText = (value) => String(value === undefined || value === null ? '' : value).trim();
                const normalizeStageText = (value) => String(value || '')
                    .toLowerCase()
                    .replace(/ё/g, 'е')
                    .replace(/[,.;:!?()"`'«»\[\]{}]/g, ' ')
                    .replace(/\bоконченые\b/g, 'оконченные')
                    .replace(/\bвовзращенн/g, 'возвращенн')
                    .replace(/\bвозвращеные\b/g, 'возвращенные')
                    .replace(/\s+/g, ' ')
                    .trim();
                const getDocumentSummary = () => {
                    const title = normalizeText(document.title || '');
                    const href = normalizeText(window.location.href || '');
                    const bodyText = normalizeText((document.body && document.body.textContent) ? document.body.textContent : '').slice(0, 240);
                    return [title ? `title=${title}` : '', href ? `url=${href}` : '', bodyText ? `body=${bodyText}` : '']
                        .filter(Boolean)
                        .join(', ');
                };
                const isLoginDocument = () => {
                    const pathname = String(window.location.pathname || '').toLowerCase();
                    return pathname.includes('/login/');
                };
                const getEditedocEdocId = () => {
                    try {
                        return normalizeText(new URL(window.location.href).searchParams.get('edocid'));
                    } catch (error) {
                        return '';
                    }
                };
                const isEditedocLocation = () => {
                    const pathname = String(window.location.pathname || '').toLowerCase();
                    if (!pathname.includes('/ovzid/actions/editedoc')) return false;
                    const currentEdocId = getEditedocEdocId();
                    return !normalizeText(expectedEdocId) || currentEdocId === normalizeText(expectedEdocId);
                };

                if (String(document.readyState || '').toLowerCase() === 'loading') {
                    return { state: 'pending', summary: getDocumentSummary() };
                }

                if (isLoginDocument()) {
                    return {
                        state: 'error',
                        error: 'Сайт вернул страницу логина вместо подтверждения сохранения.',
                        summary: getDocumentSummary()
                    };
                }

                const normalizedBodyText = normalizeStageText(document.body ? document.body.textContent || '' : '');
                if (
                    normalizedBodyText.includes(normalizeStageText('Информация успешно обновлена')) &&
                    normalizedBodyText.includes(normalizeStageText('Вы можете закрыть это окно'))
                ) {
                    return { state: 'success', summary: getDocumentSummary() };
                }

                const rawBodyText = normalizeText(document.body ? document.body.textContent || '' : '');
                if (rawBodyText.includes('ERROR EXCEPTION') || rawBodyText.includes('No query results for model')) {
                    return {
                        state: 'error',
                        error: `Форма editedoc не подтвердила сохранение: ${getDocumentSummary()}`,
                        summary: getDocumentSummary()
                    };
                }

                if (!isEditedocLocation()) {
                    return { state: 'pending', summary: getDocumentSummary() };
                }

                return { state: 'pending', summary: getDocumentSummary() };
            },
            [edocId]
        );

        if (result && typeof result.summary === 'string' && result.summary.trim()) {
            lastSummary = result.summary.trim();
        }

        if (result && result.state === 'success') {
            return true;
        }

        if (result && result.state === 'error') {
            throw new Error(result.error || `Форма editedoc не подтвердила сохранение для EdocID ${String(edocId || '').trim()}.`);
        }

        await delayAsync(200);
    }

    throw new Error(
        lastSummary
            ? `Форма editedoc не подтвердила сохранение: ${lastSummary}`
            : `Истек таймаут ожидания подтверждения editedoc для EdocID ${String(edocId || '').trim()}.`
    );
}

// --- Функция надежной отправки (POST + Retry) ---
async function sendWithRetry(url, payload, retries = TELEMETRY_RETRIES) {
    for (let i = 0; i < retries; i++) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/plain;charset=utf-8'
                },
                body: JSON.stringify(payload),
                keepalive: true, 
                credentials: 'omit'
            });

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const text = await response.text();
            
            if (text.includes("Busy")) {
                console.warn(`[TELEMETRY] Server busy. Retry ${i + 1}/${retries}`);
                await new Promise(r => setTimeout(r, 2000 * (i + 1))); 
                continue;
            }

            console.log(`[TELEMETRY] Success: ${payload.stageName}`);
            return true;

        } catch (err) {
            console.error(`[TELEMETRY] Attempt ${i + 1} failed:`, err);
            if (i < retries - 1) {
                await new Promise(r => setTimeout(r, 2000 * (i + 1)));
            }
        }
    }
    console.error(`[TELEMETRY] Failed to send data after ${retries} attempts.`);
    return false;
}

function enqueueTelemetry(payload) {
    if (!payload) return;
    if (!GOOGLE_SCRIPT_URL) {
        console.error("[TELEMETRY] URL для отправки данных не задан.");
        return;
    }
    telemetryQueue.push(payload);
    if (!isTelemetryQueueRunning) {
        processTelemetryQueue().catch((err) => {
            console.error("[TELEMETRY] Telemetry queue crash:", err);
        });
    }
}

async function processTelemetryQueue() {
    if (isTelemetryQueueRunning) return;
    isTelemetryQueueRunning = true;
    try {
        while (telemetryQueue.length > 0) {
            const payload = telemetryQueue.shift();
            await sendWithRetry(GOOGLE_SCRIPT_URL, payload, TELEMETRY_RETRIES);
        }
    } finally {
        isTelemetryQueueRunning = false;
        if (telemetryQueue.length > 0) {
            processTelemetryQueue().catch((err) => {
                console.error("[TELEMETRY] Telemetry queue restart error:", err);
            });
        }
    }
}


// === STAGE TIMER LOGIC (NETWORK BASED) ===
// Отслеживаем загрузку данных (GET) для таймера стадий
const STAGE_URL_PATTERNS = [
    "*://*/ovzid/*/data*", 
    "*://*/ovzid/actions/editedoc*", 
    "*://*/ovzid/claims/execution*",
    "*://*/pu/ReestrSendToOVZID*",
    "*://*/datagrids/slowsearch*",
    "*://*/grid-data*",
    "*://*/big-debtors/grid-data*"
]; 

const EXECUTION_MAP = {
    "execution-fssp": "Формирование заявление (ФССП)",
    "execution-fsspd": "Формирование заявление (ФССП умершие)",
    "execution-fsspb": "Формирование заявление (ФССП банкроты)",
    "execution-pf": "Формирование заявление (ПФ)",
    "execution-ku": "Формирование заявление (Заявление в банк)",
    "execution-buh": "Формирование заявление (Бухгалтерия)",
    "execution-zpbank": "Формирование заявление (ЗП в банк)",
    "execution-bo": "Формирование заявление (Бюджетные организации)",
    "execution-ozon": "Формирование заявление (OZON)",
    "execution-tinkoff": "Формирование заявление (Заявление в ТБанк)"
};

const BIG_DEBTORS_MAP = {
    "search": "Поиск",
    "queue": "ЛС в очереди",
    "work": "ЛС в работе",
    "category_approved": "ЛС с категорией",
    "archive": "ЛС в Архиве",
    "early_execution": "На досрочную проверку",
    "category_approval_wait": "Ожидание присвоения категории",
    "expired_employee": "Пропущен срок сотрудника",
    "expired_boss": "Пропущен срок руководителя"
};

const STAGE_MAX_WAITING_SEC = 2 * 60 * 60; // Жесткий лимит ожидания стадии: 2 часа.
let stageRequests = {}; // requestId -> { startTime, tabId, loadType, requestUrl }
let stageSessions = {}; // tabId -> { sessionId, baseName, userName, departmentName, stageName, loadType, requestUrl, version, startEpochMs }
function sendStageTabMessageQuiet(tabId, message) {
    if (!Number.isInteger(tabId)) return;
    chrome.tabs.sendMessage(tabId, message, () => {
        if (chrome.runtime.lastError) {
            // Вкладка могла быть закрыта или не содержать content script таймера.
        }
    });
}

function parseStageDurationSec(rawDuration) {
    if (rawDuration === undefined || rawDuration === null || rawDuration === "") return null;
    const parsed = Number(String(rawDuration).replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
}

function clampStageDurationSec(durationSec) {
    if (!Number.isFinite(durationSec)) return 0;
    return Math.min(STAGE_MAX_WAITING_SEC, Math.max(0, durationSec));
}

function clearStageRequestsForTab(tabId) {
    if (!Number.isInteger(tabId)) return;
    Object.keys(stageRequests).forEach((requestId) => {
        if (stageRequests[requestId] && stageRequests[requestId].tabId === tabId) {
            delete stageRequests[requestId];
        }
    });
}

function getStageTabId(request, sender) {
    const tabIdFromSender = sender && sender.tab ? sender.tab.id : null;
    const tabIdFromRequest = request.data && Number.isInteger(request.data.tabId) ? request.data.tabId : null;
    return Number.isInteger(tabIdFromRequest) ? tabIdFromRequest : tabIdFromSender;
}

function upsertStageSession(tabId, data) {
    if (!Number.isInteger(tabId) || !data) return;

    const existing = stageSessions[tabId] || {};
    const incomingDurationSec = parseStageDurationSec(data.duration);
    stageSessions[tabId] = {
        ...existing,
        tabId: tabId,
        sessionId: data.sessionId || existing.sessionId || "",
        baseName: data.baseName || existing.baseName || "Основная",
        userName: data.userName || existing.userName || "Не определен",
        departmentName: data.departmentName || existing.departmentName || "Не определен",
        stageName: data.stageName || existing.stageName || "ПК Пирамида",
        loadType: data.loadType || existing.loadType || "Загрузка",
        requestUrl: data.requestUrl || existing.requestUrl || "",
        version: data.version || existing.version || "",
        startEpochMs: Number.isFinite(data.startEpochMs) ? data.startEpochMs : (existing.startEpochMs || Date.now()),
        lastDurationSec: incomingDurationSec !== null
            ? clampStageDurationSec(incomingDurationSec)
            : (Number.isFinite(existing.lastDurationSec) ? existing.lastDurationSec : 0),
        lastEventEpochMs: Date.now()
    };
}

function sendStageCancelForClosedTab(tabId) {
    const session = stageSessions[tabId];
    if (!session || !session.sessionId) return;

    const elapsedByClockSec = Math.max(0, (Date.now() - (session.startEpochMs || Date.now())) / 1000);
    const durationSecNum = Number.isFinite(session.lastDurationSec) && session.lastDurationSec > 0
        ? session.lastDurationSec
        : elapsedByClockSec;
    const durationSec = clampStageDurationSec(durationSecNum).toFixed(2);
    const payload = {
        baseName: session.baseName || "Основная",
        stageName: session.stageName || "ПК Пирамида",
        userName: session.userName || "Не определен",
        departmentName: session.departmentName || "Не определен",
        duration: durationSec,
        timestamp: new Date().toLocaleString("ru-RU"),
        status: "ОТМЕНА",
        sessionId: session.sessionId,
        loadType: session.loadType || "Загрузка",
        requestUrl: session.requestUrl || "",
        version: session.version || ""
    };

    delete stageSessions[tabId];

    enqueueTelemetry(payload);
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
    const url = new URL(details.url);
    // console.log("[StageTimer] Intercepted:", details.method, url.pathname); // Debug log

    let loadType = "Загрузка стадии";
    let isTargetRequest = false;

    if (url.pathname.includes("/actions/editedoc")) {
        // Редактирование (POST)
        if (details.method === "POST") {
            loadType = "Редактирование информации";
            isTargetRequest = true;
        }
    } 
    else if (url.pathname.includes("/claims/execution")) {
        // Формирование заявлений (POST)
        if (details.method === "POST") {
            // Пытаемся найти точное совпадение по суффиксу
            const pathParts = url.pathname.split('/');
            const lastPart = pathParts[pathParts.length - 1]; 
            
            if (EXECUTION_MAP[lastPart]) {
                loadType = EXECUTION_MAP[lastPart];
            } else {
                loadType = "Формирование заявления (Прочее)";
            }
            isTargetRequest = true;
        }
    }
    else if (url.pathname.includes("/data") && !url.pathname.includes("grid-data")) { // Исключаем grid-data здесь, он обработан отдельно
        // Загрузка грида (обычно GET, но *data* паттерн ловит)
        const searchParam = url.searchParams.get("_search");
        if (searchParam === "true") {
            loadType = "Фильтрация стадии";
        }
        isTargetRequest = true;
    }
    else if (url.pathname.includes("/pu/ReestrSendToOVZID")) {
        // Загрузка реестра для ОВЗИД
        const searchParam = url.searchParams.get("search");
        if (searchParam === "true") {
            loadType = "Фильтрация стадии";
        } else {
             loadType = "Загрузка стадии";
        }
        isTargetRequest = true;
    }
    else if (url.pathname.includes("/datagrids/slowsearch")) {
        // Медленный поиск/загрузка в гридах
        // Срабатывает ТОЛЬКО если есть _search=true
        const searchParam = url.searchParams.get("_search");
        if (searchParam === "true") {
            loadType = "Фильтрация стадии";
            isTargetRequest = true;
        } else {
             // Игнорируем обычный slowsearch
             isTargetRequest = false;
        }
    }
    else if (url.pathname.includes("grid-data")) {
        // Фильтрация (Крупные должники и др.)
        const searchVal = url.searchParams.get("_search") || url.searchParams.get("search");

        if (url.pathname.includes("big-debtors")) {
             // Для крупных должников таймер включаем ТОЛЬКО если есть параметры поиска (true или false)
             if (!searchVal) {
                 isTargetRequest = false;
             } else {
                 if (searchVal === "true") {
                     loadType = "Фильтрация стадии";
                 } else {
                     loadType = "Загрузка стадии";
                 }
                 isTargetRequest = true;
             }
        } else {
            // Обычный грид
            if (searchVal) { // Есть search или _search (неважно true/false)
                loadType = "Фильтрация стадии";
            } else {
                loadType = "Загрузка стадии";
            }
            isTargetRequest = true;
        }
    }

    if (isTargetRequest) {
        stageRequests[details.requestId] = {
            startTime: performance.now(),
            tabId: details.tabId,
            loadType: loadType,
            requestUrl: details.url
        };

        if (Number.isInteger(details.tabId)) {
            upsertStageSession(details.tabId, {
                loadType: loadType,
                requestUrl: details.url
            });
        }
        
        // Сообщаем контент скрипту: "Покажи спиннер"
        sendStageTabMessageQuiet(details.tabId, {
            action: "STAGE_TIMER_START",
            data: { loadType: loadType, requestUrl: details.url }
        });
    }
    
}, { urls: STAGE_URL_PATTERNS });

chrome.webRequest.onCompleted.addListener((details) => {
    const req = stageRequests[details.requestId];
    if (req) {
        const duration = performance.now() - req.startTime;
        
        // Сообщаем контент скрипту: "Готово, вот время"
        sendStageTabMessageQuiet(req.tabId, {
            action: "STAGE_TIMER_STOP",
            data: { 
                duration: duration,
                loadType: req.loadType,
                requestUrl: req.requestUrl
            }
        });
        
        delete stageRequests[details.requestId];
    }
}, { urls: STAGE_URL_PATTERNS });

chrome.webRequest.onErrorOccurred.addListener((details) => {
    const req = stageRequests[details.requestId];
    if (req) {
        sendStageTabMessageQuiet(req.tabId, {
            action: "STAGE_TIMER_ERROR",
            data: {
                duration: performance.now() - req.startTime,
                error: details.error || "",
                loadType: req.loadType,
                requestUrl: req.requestUrl
            }
        });
        delete stageRequests[details.requestId];
    }
}, { urls: STAGE_URL_PATTERNS });


// --- Логика боковой панели ---
chrome.runtime.onInstalled.addListener(() => {
  addLog("Расширение установлено/обновлено.");
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => addLog(`Ошибка настройки панели: ${error}`));
  
  // Инициализация хранилища для нового счетчика
  chrome.storage.local.get(['approved_actions', 'blocked_actions', 'pending_actions'], (result) => {
    if (!result.pending_actions) {
      chrome.storage.local.set({ 'pending_actions': [] });
    }
  });
});

const reestrDzWssWorkerTabs = new Map();
const reestrDzWssSourceCleanupPromises = new Map();
const reestrDzWriteOffReviewSessions = new Map();
const reestrDzWriteOffReviewSources = new Map();

function getReestrDzWriteOffReviewTabIds(session) {
    if (!session || typeof session !== 'object') return [];
    return Array.from(new Set([
        ...(Array.isArray(session.reviewTabIds) ? session.reviewTabIds : []),
        session.reviewTabId,
        session.requestTabId,
        session.documentTabId,
        ...(Array.isArray(session.viewerTabIds) ? session.viewerTabIds : [])
    ].filter(Number.isInteger)));
}

function registerReestrDzWriteOffReviewTab(session, sourceTabId, tabId) {
    if (!session || !Number.isInteger(sourceTabId) || !Number.isInteger(tabId)) return;
    session.reviewTabIds = Array.from(new Set([
        ...(Array.isArray(session.reviewTabIds) ? session.reviewTabIds : []),
        tabId
    ]));
    reestrDzWriteOffReviewSources.set(tabId, sourceTabId);
}

function syncReestrDzWriteOffReviewTabs(session, excludeTabId = null) {
    if (!session || session.status !== 'reviewing') return;
    const snapshot = JSON.parse(JSON.stringify(session));
    getReestrDzWriteOffReviewTabIds(session).forEach((tabId) => {
        if (tabId === excludeTabId) return;
        void sendTabMessageAsync(tabId, {
            action: 'REESTR_DZ_WRITE_OFF_SYNC_REVIEW',
            session: snapshot
        });
    });
}

function isAllowedReestrDzUrl(rawUrl) {
    try {
        const url = new URL(String(rawUrl || ''));
        const hostname = String(url.hostname || '').toLowerCase();
        if (!['http:', 'https:'].includes(url.protocol)) return false;
        return hostname === 'wssdocs.vostok-electra.ru' ||
            hostname === 'pyrtest.vostok-electra.ru' ||
            hostname === 'pyramid.vostok-electra.ru' ||
            hostname === 'pyramid.nesko-nv.ru' ||
            hostname === 'pyramid-vostok.electra.ru' ||
            hostname.endsWith('.pyramid.vostok-electra.ru') ||
            hostname.endsWith('.pyramid.nesko-nv.ru') ||
            hostname.endsWith('.pyramid-vostok.electra.ru');
    } catch (error) {
        return false;
    }
}

function isReestrDzWssDocsUrl(rawUrl) {
    try {
        const url = new URL(String(rawUrl || ''));
        return ['http:', 'https:'].includes(url.protocol) && String(url.hostname || '').toLowerCase() === 'wssdocs.vostok-electra.ru';
    } catch (error) {
        return false;
    }
}

async function closeReestrDzOrphanTabs(sourceTabId) {
    if (!Number.isInteger(sourceTabId)) return false;
    const tracked = new Set();
    const pool = getReestrDzWssWorkerPool(sourceTabId, false);
    if (pool) for (const tabId of pool.values()) if (Number.isInteger(tabId)) tracked.add(tabId);
    const review = reestrDzWriteOffReviewSessions.get(sourceTabId);
    if (review) getReestrDzWriteOffReviewTabIds(review).forEach((tabId) => tracked.add(tabId));
    const tabs = await queryTabsAsync({});
    const staleTabIds = tabs
        .filter((tab) => Number.isInteger(tab && tab.id) && tab.openerTabId === sourceTabId && tab.active !== true &&
            !tracked.has(tab.id) && isReestrDzWssDocsUrl(tab.url))
        .map((tab) => tab.id);
    const results = await Promise.all(staleTabIds.map((tabId) => removeTabAsync(tabId).then(() => true).catch(() => false)));
    return results.some(Boolean);
}

async function ensureReestrDzSourceTabsCleaned(sourceTabId) {
    if (!Number.isInteger(sourceTabId)) return false;
    let cleanup = reestrDzWssSourceCleanupPromises.get(sourceTabId);
    if (!cleanup) {
        cleanup = closeReestrDzOrphanTabs(sourceTabId).catch((error) => {
            reestrDzWssSourceCleanupPromises.delete(sourceTabId);
            throw error;
        });
        reestrDzWssSourceCleanupPromises.set(sourceTabId, cleanup);
    }
    return cleanup;
}

function normalizeReestrDzWssWorkerKey(rawKey) {
    return String(rawKey || 'default').replace(/[^a-z0-9_.:-]/gi, '_').slice(0, 80) || 'default';
}

function getReestrDzWssWorkerPool(sourceTabId, create = false) {
    let pool = reestrDzWssWorkerTabs.get(sourceTabId);
    if (!(pool instanceof Map) && create) {
        pool = new Map();
        reestrDzWssWorkerTabs.set(sourceTabId, pool);
    }
    return pool instanceof Map ? pool : null;
}

async function ensureReestrDzWssWorkerTab(sourceTab, rawWorkerKey) {
    const sourceTabId = sourceTab && Number.isInteger(sourceTab.id) ? sourceTab.id : null;
    if (!Number.isInteger(sourceTabId)) throw new Error('NO_SOURCE_TAB');
    const workerKey = normalizeReestrDzWssWorkerKey(rawWorkerKey);
    const workerPool = getReestrDzWssWorkerPool(sourceTabId, true);

    const storedTabId = workerPool.get(workerKey);
    if (Number.isInteger(storedTabId)) {
        try {
            await getTabAsync(storedTabId);
            return storedTabId;
        } catch (error) {
            workerPool.delete(workerKey);
        }
    }

    const createProperties = {
        url: 'about:blank',
        active: false,
        openerTabId: sourceTabId
    };
    if (Number.isInteger(sourceTab.windowId)) createProperties.windowId = sourceTab.windowId;
    if (sourceTab.cookieStoreId) createProperties.cookieStoreId = sourceTab.cookieStoreId;

    let workerTab;
    try {
        workerTab = await createTabAsync(createProperties);
    } catch (error) {
        delete createProperties.cookieStoreId;
        workerTab = await createTabAsync(createProperties);
    }
    const workerTabId = workerTab && Number.isInteger(workerTab.id) ? workerTab.id : null;
    if (!Number.isInteger(workerTabId)) throw new Error('NO_WSS_WORKER_TAB');
    workerPool.set(workerKey, workerTabId);
    return workerTabId;
}

async function loadReestrDzWssDataInWorker(sourceTab, url, kind, expectedNumber, workerKey) {
    const workerTabId = await ensureReestrDzWssWorkerTab(sourceTab, workerKey);
    await updateTabAsync(workerTabId, { url, active: false });
    const startedAt = Date.now();
    let lastResult = null;
    while (Date.now() - startedAt < 45000) {
        await delayAsync(180);
        try {
            lastResult = await executeScriptInTabAsync(workerTabId, (documentKind, expectedDocumentNumber) => {
                const normalize = (value) => String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim();
                const readVisibleText = (element) => normalize(element && ('innerText' in element ? element.innerText : element.textContent));
                const findSolutionHistoryTable = () => {
                    const tables = Array.from(document.querySelectorAll('#solHistoryTBL'));
                    return tables.find((table) => table.closest('.wss-solution-history')) ||
                        document.querySelector('#solutionHistoryTD .wss-solution-history table.wssc-shistory-tb') ||
                        tables.find((table) => table.querySelectorAll('tr').length > 1) ||
                        null;
                };
                const readCancellationDecisions = (historyTable) => historyTable
                    ? Array.from(historyTable.querySelectorAll('tr')).map((row) => {
                        const cells = Array.from(row.cells || []).map(readVisibleText);
                        if (cells.length < 2) return null;
                        const decisionMatch = cells[1].match(/^Аннулировать(?:\s+(.+))?$/i);
                        const historyMatch = cells[0].match(/^(\d{2}\.\d{2}\.\d{4})\s+(\d{2}:\d{2})\s+(.+)$/);
                        if (!decisionMatch || !historyMatch) return null;
                        return {
                            date: historyMatch[1],
                            time: historyMatch[2],
                            user: normalize(historyMatch[3]),
                            text: normalize(decisionMatch[1])
                        };
                    }).filter(Boolean)
                    : [];
                const expected = normalize(expectedDocumentNumber);
                const base = { url: window.location.href, title: document.title, kind: documentKind };
                if (document.readyState !== 'complete') return { ...base, success: false, pending: true, error: 'WSS_PAGE_LOADING' };
                if (documentKind === 'writeoff_request') {
                    const title = normalize(document.title);
                    if (expected && !title.includes(expected)) {
                        return { ...base, success: false, pending: true, error: 'WSS_REQUEST_IDENTITY_MISMATCH' };
                    }
                    const findFieldRow = (label) => Array.from(document.querySelectorAll('.dbf_listform_title'))
                        .find((element) => normalize(element.textContent) === label)?.closest('tr') || null;
                    const readFieldText = (label) => Array.from(document.querySelectorAll('.dbf_listform_title'))
                        .filter((element) => normalize(element.textContent) === label)
                        .map((element) => element.closest('tr'))
                        .filter(Boolean)
                        .map((row) => {
                            const valueContainer = row.querySelector('.lc_divValueContent') || row.cells && row.cells[row.cells.length - 1];
                            const input = valueContainer && valueContainer.querySelector('input:not([type="hidden"]), textarea, select');
                            return normalize(input && 'value' in input ? input.value : valueContainer && valueContainer.textContent);
                        })
                        .find(Boolean) || '';
                    const readFieldLinks = (label) => {
                        const row = findFieldRow(label);
                        if (!row) return [];
                        const unique = new Map();
                        row.querySelectorAll('a[href]').forEach((anchor) => {
                            const text = normalize(anchor.textContent);
                            const rawHref = String(anchor.getAttribute('href') || '').trim();
                            if (!text || !rawHref || /^javascript:/i.test(rawHref) || text.toLocaleLowerCase('ru-RU') === 'создать') return;
                            try {
                                const href = new URL(rawHref, window.location.href).toString();
                                unique.set(`${text}\n${href}`, { text, href });
                            } catch (error) {
                                // ignore malformed WSS link
                            }
                        });
                        return Array.from(unique.values());
                    };
                    const responsibleName = readFieldText('Ответственный за отражение списания в биллинговом ПК');
                    const historyTable = findSolutionHistoryTable();
                    if (!responsibleName || !historyTable) {
                        return { ...base, success: false, pending: true, error: 'WSS_REQUEST_AUDIT_DATA_LOADING' };
                    }
                    const allowedDecisions = [
                        'Задолженность списана частично',
                        'Задолженность списана',
                        'Отказ в списании'
                    ];
                    const writeOffDecisions = Array.from(historyTable.querySelectorAll('tr')).map((row) => {
                        const cells = Array.from(row.cells || []).map(readVisibleText);
                        if (cells.length < 2) return null;
                        const decision = allowedDecisions.find((value) => cells[1] === value || cells[1].startsWith(`${value} `));
                        if (!decision) return null;
                        const match = cells[0].match(/^(\d{2}\.\d{2}\.\d{4})\s+(\d{2}:\d{2})\s+(.+)$/);
                        if (!match) return null;
                        return { date: match[1], time: match[2], user: normalize(match[3]), decision, text: cells[1] };
                    }).filter(Boolean);
                    return {
                        ...base,
                        success: true,
                        expectedNumber: expected,
                        outgoingLinks: readFieldLinks('Ссылка на исходящий документ'),
                        incomingLinks: readFieldLinks('Ссылка на входящий документ'),
                        otherLinks: readFieldLinks('Другие документы'),
                        setsCount: readFieldText('Количество комплектов'),
                        writeOffAmount: readFieldText('Сумма списания задолженности'),
                        basicDebtAmount: readFieldText('Основной долг'),
                        stateFeeAmount: readFieldText('Госпошлина'),
                        penaltyAmount: readFieldText('Пени'),
                        additionalExpensesAmount: readFieldText('Доп. расходы'),
                        requestOrderNumber: readFieldText('Номер приказа о списании'),
                        requestOrderDate: readFieldText('Дата приказа'),
                        responsibleName,
                        writeOffDecisions,
                        cancellationDecisions: readCancellationDecisions(historyTable)
                    };
                }
                if (documentKind === 'request') {
                    const title = normalize(document.title);
                    if (expected && !title.includes(expected)) {
                        return { ...base, success: false, pending: true, error: 'WSS_REQUEST_IDENTITY_MISMATCH' };
                    }
                    const field = document.querySelector('#fieldControlContainer36813');
                    if (!field) return { ...base, success: false, pending: true, error: 'WSS_REQUEST_FIELD_NOT_FOUND' };
                    const unique = new Map();
                    field.querySelectorAll('.lc_divValueContent a[href]').forEach((anchor) => {
                        const text = normalize(anchor.textContent);
                        const rawHref = String(anchor.getAttribute('href') || '').trim();
                        if (!text || !rawHref || /^javascript:/i.test(rawHref) || text.toLocaleLowerCase('ru-RU') === 'создать') return;
                        try {
                            const href = new URL(rawHref, window.location.href).toString();
                            unique.set(`${text}\n${href}`, { text, href });
                        } catch (error) {
                            // ignore malformed WSS link
                        }
                    });
                    const responsibleLabel = Array.from(document.querySelectorAll('.dbf_listform_title'))
                        .find((element) => normalize(element.textContent) === 'Ответственный за отражение списания в биллинговом ПК');
                    const responsibleRow = responsibleLabel && responsibleLabel.closest('tr');
                    const responsibleValues = responsibleRow
                        ? Array.from(responsibleRow.cells || []).map((cell) => normalize(cell.textContent)).filter(Boolean)
                        : [];
                    const responsibleName = responsibleValues.find((value) => value !== 'Ответственный за отражение списания в биллинговом ПК') || '';
                    const historyTable = findSolutionHistoryTable();
                    if (!unique.size) {
                        if (!historyTable) return { ...base, success: false, pending: true, error: 'WSS_REQUEST_AUDIT_DATA_LOADING' };
                        return {
                            ...base,
                            success: true,
                            expectedNumber: expected,
                            links: [],
                            cancellationDecisions: readCancellationDecisions(historyTable)
                        };
                    }
                    if (!historyTable) {
                        return { ...base, success: false, pending: true, error: 'WSS_REQUEST_AUDIT_DATA_LOADING' };
                    }
                    const completedDecisions = Array.from(historyTable.querySelectorAll('tr')).map((row) => {
                        const cells = Array.from(row.cells || []).map(readVisibleText);
                        if (cells.length < 2 || cells[1] !== 'Исполнено') return null;
                        const match = cells[0].match(/^(\d{2}\.\d{2}\.\d{4})\s+(\d{2}:\d{2})\s+(.+)$/);
                        if (!match) return null;
                        return { date: match[1], time: match[2], user: normalize(match[3]), decision: cells[1] };
                    }).filter(Boolean);
                    return {
                        ...base,
                        success: true,
                        expectedNumber: expected,
                        links: Array.from(unique.values()),
                        responsibleName,
                        completedDecisions,
                        cancellationDecisions: readCancellationDecisions(historyTable)
                    };
                }
                if (documentKind === 'outgoing') {
                    if (!/\/dms\/outgoing\//i.test(window.location.pathname)) {
                        return { ...base, success: false, pending: true, error: 'WSS_OUTGOING_PAGE_MISMATCH' };
                    }
                    const headers = Array.from(document.querySelectorAll('.stage_info_span_text'))
                        .map((element) => normalize(element.textContent))
                        .filter(Boolean);
                    const matchingHeaders = expected
                        ? headers.filter((header) => header === expected || header.startsWith(`${expected} (`))
                        : headers;
                    if (!matchingHeaders.length && headers.length) {
                        return {
                            ...base,
                            success: true,
                            expectedNumber: expected,
                            headers,
                            identityMismatch: true
                        };
                    }
                    if (!matchingHeaders.length) {
                        return { ...base, success: false, pending: true, error: 'WSS_OUTGOING_IDENTITY_MISMATCH' };
                    }
                    return { ...base, success: true, expectedNumber: expected, headers: matchingHeaders };
                }
                return { ...base, success: false, error: 'WSS_DOCUMENT_KIND_UNKNOWN' };
            }, [kind, expectedNumber]);
        } catch (error) {
            lastResult = { success: false, pending: true, error: error && error.message ? error.message : String(error) };
        }
        if (lastResult && lastResult.success === true) return { source: 'tab', ...lastResult };
        if (lastResult && lastResult.pending !== true) break;
    }
    throw new Error(lastResult && lastResult.error ? lastResult.error : 'WSS_DOCUMENT_UNAVAILABLE');
}

async function loadReestrDzWssDocument(sourceTab, rawUrl, rawKind, rawExpectedNumber, rawWorkerKey) {
    const url = String(rawUrl || '').trim();
    const kind = String(rawKind || '').trim();
    const expectedNumber = String(rawExpectedNumber || '').replace(/\s+/g, ' ').trim();
    if (!isAllowedReestrDzUrl(url)) throw new Error('WSS_URL_NOT_ALLOWED');
    if (!['request', 'outgoing', 'writeoff_request'].includes(kind)) throw new Error('WSS_DOCUMENT_KIND_UNKNOWN');
    if (!expectedNumber) throw new Error('WSS_EXPECTED_NUMBER_REQUIRED');

    const sourceTabId = sourceTab && Number.isInteger(sourceTab.id) ? sourceTab.id : null;
    if (!Number.isInteger(sourceTabId)) throw new Error('NO_SOURCE_TAB');
    await ensureReestrDzSourceTabsCleaned(sourceTabId).catch(() => false);
    return loadReestrDzWssDataInWorker(sourceTab, url, kind, expectedNumber, normalizeReestrDzWssWorkerKey(rawWorkerKey));
}

async function closeReestrDzWssWorker(sourceTabId, rawWorkerKey = '') {
    const pool = getReestrDzWssWorkerPool(sourceTabId, false);
    if (!pool) return false;
    const workerKey = String(rawWorkerKey || '').trim() ? normalizeReestrDzWssWorkerKey(rawWorkerKey) : '';
    const tabIds = workerKey
        ? [pool.get(workerKey)].filter(Number.isInteger)
        : Array.from(pool.values()).filter(Number.isInteger);
    if (workerKey) pool.delete(workerKey);
    else reestrDzWssWorkerTabs.delete(sourceTabId);
    if (!pool.size) reestrDzWssWorkerTabs.delete(sourceTabId);
    if (!tabIds.length) return false;
    const results = await Promise.all(tabIds.map(async (tabId) => {
        try {
            await removeTabAsync(tabId);
            return true;
        } catch (error) {
            return false;
        }
    }));
    return results.some(Boolean);
}

async function closeReestrDzWriteOffReview(sourceTabId, activateSource = false) {
    const session = reestrDzWriteOffReviewSessions.get(sourceTabId);
    if (!session) return false;
    reestrDzWriteOffReviewSessions.delete(sourceTabId);
    const reviewTabIds = getReestrDzWriteOffReviewTabIds(session);
    reviewTabIds.forEach((tabId) => reestrDzWriteOffReviewSources.delete(tabId));
    await Promise.all(reviewTabIds.map((tabId) => removeTabAsync(tabId).catch(() => null)));
    if (activateSource) {
        try {
            await updateTabAsync(sourceTabId, { active: true });
        } catch (error) {
            // source tab may have been closed
        }
    }
    return true;
}

async function openReestrDzWriteOffAttachmentViewer(sourceTabId, session, currentReviewTab, targetUrl, fileName, attachmentType) {
    if (!Number.isInteger(sourceTabId) || !session || !isReestrDzWssDocsUrl(targetUrl)) {
        throw new Error('INVALID_WRITE_OFF_ATTACHMENT_URL');
    }
    const normalizedFileName = String(fileName || '').trim();
    const normalizedType = attachmentType === 'archive' ? 'archive' : 'pdf';
    const archivePattern = /\.(?:zip|rar|7z|tar|tgz|tbz2?|txz|tar\.(?:gz|bz2|xz)|gz|bz2|xz)(?:$|[?#])/i;
    const isValidAttachment = normalizedType === 'archive'
        ? archivePattern.test(normalizedFileName) || archivePattern.test(targetUrl)
        : /\.pdf$/i.test(normalizedFileName) || /\.pdf(?:$|[?#])/i.test(targetUrl);
    if (!isValidAttachment) {
        throw new Error(normalizedType === 'archive' ? 'WRITE_OFF_ATTACHMENT_IS_NOT_ARCHIVE' : 'WRITE_OFF_ATTACHMENT_IS_NOT_PDF');
    }
    const createProperties = {
        url: 'about:blank',
        active: true,
        openerTabId: sourceTabId
    };
    if (currentReviewTab && Number.isInteger(currentReviewTab.windowId)) createProperties.windowId = currentReviewTab.windowId;
    if (currentReviewTab && currentReviewTab.cookieStoreId) createProperties.cookieStoreId = currentReviewTab.cookieStoreId;

    let viewerTab;
    try {
        viewerTab = await createTabAsync(createProperties);
    } catch (error) {
        delete createProperties.cookieStoreId;
        viewerTab = await createTabAsync(createProperties);
    }
    const viewerTabId = viewerTab && Number.isInteger(viewerTab.id) ? viewerTab.id : null;
    if (!Number.isInteger(viewerTabId)) throw new Error('NO_WRITE_OFF_PDF_VIEWER_TAB');

    const currentDocument = Number(session.currentDocumentIndex) === -1
        ? session.data && session.data.requestDocument
        : (Array.isArray(session.data && session.data.documents)
            ? session.data.documents[Math.max(0, Number(session.currentDocumentIndex) || 0)]
            : null);
    const documentCacheKey = String(currentDocument && (currentDocument.text || currentDocument.label) || targetUrl).trim();
    const viewerUrl = chrome.runtime.getURL('reestr_dz_pdf_viewer.html') + '#' + new URLSearchParams({
        url: targetUrl,
        name: normalizedFileName || (normalizedType === 'archive' ? 'Архив' : 'Документ.pdf'),
        mode: normalizedType,
        cacheKey: `${String(session.data && session.data.depid || '')}:${documentCacheKey}`
    }).toString();
    registerReestrDzWriteOffReviewTab(session, sourceTabId, viewerTabId);
    session.viewerTabIds = Array.from(new Set([
        ...(Array.isArray(session.viewerTabIds) ? session.viewerTabIds : []),
        viewerTabId
    ]));
    session.reviewTabId = viewerTabId;
    session.updatedAt = Date.now();
    try {
        await updateTabAsync(viewerTabId, { url: viewerUrl, active: true });
    } catch (error) {
        reestrDzWriteOffReviewSources.delete(viewerTabId);
        session.reviewTabIds = getReestrDzWriteOffReviewTabIds(session).filter((tabId) => tabId !== viewerTabId);
        session.viewerTabIds = (session.viewerTabIds || []).filter((tabId) => tabId !== viewerTabId);
        session.reviewTabId = Number.isInteger(session.documentTabId) ? session.documentTabId : session.requestTabId;
        await removeTabAsync(viewerTabId).catch(() => null);
        throw error;
    }
    syncReestrDzWriteOffReviewTabs(session, viewerTabId);
    return { success: true, reviewTabId: viewerTabId };
}

function getReestrDzArchiveLocalDateKey(value = new Date()) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function pruneReestrDzWriteOffArchiveCache() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(0);
    const today = getReestrDzArchiveLocalDateKey();
    return new Promise((resolve) => {
        const request = indexedDB.open('dupReestrDzWriteOffArchiveCache', 1);
        request.onupgradeneeded = () => {
            const database = request.result;
            if (!database.objectStoreNames.contains('archives')) {
                database.createObjectStore('archives', { keyPath: 'key' });
            }
        };
        request.onerror = () => resolve(0);
        request.onsuccess = () => {
            const database = request.result;
            let removed = 0;
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                database.close();
                resolve(removed);
            };
            let transaction;
            try {
                transaction = database.transaction('archives', 'readwrite');
                const cursorRequest = transaction.objectStore('archives').openCursor();
                cursorRequest.onsuccess = () => {
                    const cursor = cursorRequest.result;
                    if (!cursor) return;
                    if (String(cursor.value && cursor.value.dateKey || '') !== today) {
                        cursor.delete();
                        removed += 1;
                    }
                    cursor.continue();
                };
                cursorRequest.onerror = finish;
                transaction.oncomplete = finish;
                transaction.onerror = finish;
                transaction.onabort = finish;
            } catch (error) {
                finish();
            }
        };
    });
}

async function openReestrDzWriteOffReview(sourceTab, rawData) {
    const sourceTabId = sourceTab && Number.isInteger(sourceTab.id) ? sourceTab.id : null;
    if (!Number.isInteger(sourceTabId)) throw new Error('NO_SOURCE_TAB');
    await closeReestrDzWriteOffReview(sourceTabId, false);
    const data = rawData && typeof rawData === 'object' ? JSON.parse(JSON.stringify(rawData)) : {};
    const documents = Array.isArray(data.documents) ? data.documents.filter((item) => item && isAllowedReestrDzUrl(item.href)) : [];
    if (!documents.length) throw new Error('WRITE_OFF_DOCUMENTS_NOT_FOUND');
    const requestDocument = data.requestDocument && isAllowedReestrDzUrl(data.requestDocument.href)
        ? data.requestDocument
        : null;
    const baseCreateProperties = {
        openerTabId: sourceTabId
    };
    if (Number.isInteger(sourceTab.windowId)) baseCreateProperties.windowId = sourceTab.windowId;
    if (sourceTab.cookieStoreId) baseCreateProperties.cookieStoreId = sourceTab.cookieStoreId;
    const createReviewTab = async (url, active) => {
        const createProperties = {
            ...baseCreateProperties,
            url,
            active
        };
        try {
            return await createTabAsync(createProperties);
        } catch (error) {
            delete createProperties.cookieStoreId;
            return createTabAsync(createProperties);
        }
    };
    const documentTab = await createReviewTab(documents[0].href, !requestDocument);
    const documentTabId = documentTab && Number.isInteger(documentTab.id) ? documentTab.id : null;
    if (!Number.isInteger(documentTabId)) throw new Error('NO_WRITE_OFF_REVIEW_TAB');
    let requestTab = null;
    if (requestDocument) {
        try {
            requestTab = await createReviewTab(requestDocument.href, true);
        } catch (error) {
            await removeTabAsync(documentTabId).catch(() => null);
            throw error;
        }
    }
    const requestTabId = requestTab && Number.isInteger(requestTab.id) ? requestTab.id : null;
    const reviewTabId = Number.isInteger(requestTabId) ? requestTabId : documentTabId;
    const session = {
        sourceTabId,
        reviewTabId,
        reviewTabIds: [documentTabId, requestTabId].filter(Number.isInteger),
        requestTabId,
        documentTabId,
        viewerTabIds: [],
        status: 'reviewing',
        paused: false,
        mode: data.reviewType === 'principal_issue'
            ? 'principal_confirm'
            : data.reviewType === 'decision_mismatch'
            ? 'decision_confirm'
            : data.reviewType === 'outgoing_mismatch' ? 'comment' : 'order',
        completionMode: '',
        currentDocumentIndex: Number.isInteger(requestTabId) ? -1 : 0,
        documentTabIndex: 0,
        fields: {
            orderDate: '',
            orderNumber: '',
            sendDate: String(data.currentSendDate || '').trim(),
            principalNumber: String(data.currentPrincipalNumber || '').trim(),
            attachmentDate: String(data.suggestedAttachmentDate || '').trim(),
            selectedOutgoingIndex: String(data.suggestedOutgoingIndex ?? '').trim(),
            selectedDecisionIndex: String(data.suggestedDecisionIndex ?? '').trim(),
            comment: String(data.suggestedComment || data.suggestedDecisionText || data.decision || '').trim()
        },
        position: null,
        attachmentsByUrl: {},
        processedArchiveUrls: [],
        data: { ...data, requestDocument, documents },
        updatedAt: Date.now()
    };
    reestrDzWriteOffReviewSessions.set(sourceTabId, session);
    registerReestrDzWriteOffReviewTab(session, sourceTabId, documentTabId);
    if (Number.isInteger(requestTabId)) registerReestrDzWriteOffReviewTab(session, sourceTabId, requestTabId);
    syncReestrDzWriteOffReviewTabs(session);
    return { success: true, reviewTabId, requestTabId, documentTabId };
}

const pyramidOpenedLinkTitles = new Map();
const pyramidTabTitleHost = /^(?:pyrtest\.vostok-electra\.ru|(?:[\w-]+\.)*(?:pyramid\.vostok-electra\.ru|pyramid\.nesko-nv\.ru|pyramid-vostok\.electra\.ru))$/;

function isPyramidTabTitleUrl(value) {
    try {
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) && pyramidTabTitleHost.test(url.hostname);
    } catch {
        return false;
    }
}

chrome.webNavigation?.onCreatedNavigationTarget?.addListener(({ tabId, sourceTabId, sourceFrameId, url, timeStamp }) => {
    if (sourceFrameId !== 0 || !isPyramidTabTitleUrl(url)) return;
    const response = sendTabMessageAsync(sourceTabId, {
        action: 'PYRAMID_FIND_LINK_TAB_TITLE',
        url,
        time: timeStamp
    });
    pyramidOpenedLinkTitles.set(tabId, { url, response });
});

async function getPyramidOpenedLinkTabTitle(sender) {
    const tab = sender.tab;
    const url = sender.url;
    if (!tab || sender.frameId !== 0 || !isPyramidTabTitleUrl(url)) return null;

    const opened = pyramidOpenedLinkTitles.get(tab.id);
    if (opened) {
        if (opened.url !== url) return null;
        const response = await opened.response;
        if (response?.title) return response;
    }
    if (!Number.isInteger(tab.openerTabId) || tab.openerTabId === tab.id) return null;
    return sendTabMessageAsync(tab.openerTabId, {
        action: 'PYRAMID_FIND_LINK_TAB_TITLE',
        url,
        time: Date.now()
    });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    switch (request.action) {
        case 'PYRAMID_GET_OPENED_LINK_TAB_TITLE':
            getPyramidOpenedLinkTabTitle(sender).then(sendResponse, () => sendResponse(null));
            return true;

        case 'REESTR_DZ_GET_GRID_STATE': {
            const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            if (!Number.isInteger(tabId)) {
                sendResponse({ success: false, error: 'NO_SOURCE_TAB' });
                return false;
            }
            executeScriptInTabAsync(tabId, () => {
                if (!(window.jQuery && window.jQuery.fn && window.jQuery.fn.jqGrid)) {
                    return { success: false, error: 'JQGRID_UNAVAILABLE' };
                }
                const grid = window.jQuery('#list');
                const postData = grid.jqGrid('getGridParam', 'postData') || {};
                return {
                    success: true,
                    page: Number(grid.jqGrid('getGridParam', 'page')) || 1,
                    rowNum: Number(grid.jqGrid('getGridParam', 'rowNum')) || 30,
                    records: Number(grid.jqGrid('getGridParam', 'records')) || 0,
                    lastpage: Number(grid.jqGrid('getGridParam', 'lastpage')) || 1,
                    sortname: String(grid.jqGrid('getGridParam', 'sortname') || 'CreateDate'),
                    sortorder: String(grid.jqGrid('getGridParam', 'sortorder') || 'desc'),
                    postData: JSON.parse(JSON.stringify(postData))
                };
            }, [], { world: 'MAIN' }).then(sendResponse).catch((error) => {
                sendResponse({ success: false, error: error && error.message ? error.message : String(error) });
            });
            return true;
        }

        case 'REESTR_DZ_SET_GRID_PAGE': {
            const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const page = Math.max(1, Number.parseInt(String(request.data && request.data.page || 1), 10) || 1);
            const forcePager = request.data && request.data.forcePager === true;
            if (!Number.isInteger(tabId)) {
                sendResponse({ success: false, error: 'NO_SOURCE_TAB' });
                return false;
            }
            executeScriptInTabAsync(tabId, (targetPage, usePager) => {
                if (!(window.jQuery && window.jQuery.fn && window.jQuery.fn.jqGrid)) {
                    return { success: false, error: 'JQGRID_UNAVAILABLE' };
                }
                const grid = window.jQuery('#list');
                if (!grid.length) return { success: false, error: 'GRID_UNAVAILABLE' };
                if (usePager) {
                    const pagerInput = window.jQuery('#pager .ui-pg-input, .ui-jqgrid-pager .ui-pg-input').first();
                    if (!pagerInput.length) return { success: false, error: 'GRID_PAGER_UNAVAILABLE' };
                    pagerInput.val(String(targetPage));
                    const enterEvent = window.jQuery.Event('keydown');
                    enterEvent.which = 13;
                    enterEvent.keyCode = 13;
                    pagerInput.trigger(enterEvent);
                    return { success: true, page: targetPage, method: 'pager' };
                }
                grid.jqGrid('setGridParam', { page: targetPage });
                grid.trigger('reloadGrid', [{ page: targetPage }]);
                return { success: true, page: targetPage, method: 'reloadGrid' };
            }, [page, forcePager], { world: 'MAIN' }).then(sendResponse).catch((error) => {
                sendResponse({ success: false, error: error && error.message ? error.message : String(error) });
            });
            return true;
        }

        case 'REESTR_DZ_SELECT_GRID_ROW': {
            const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const rowId = String(request.data && request.data.rowId || '').trim();
            if (!Number.isInteger(tabId) || !rowId) {
                sendResponse({ success: false, error: 'INVALID_GRID_ROW' });
                return false;
            }
            executeScriptInTabAsync(tabId, (targetRowId) => {
                if (!(window.jQuery && window.jQuery.fn && window.jQuery.fn.jqGrid)) {
                    return { success: false, error: 'JQGRID_UNAVAILABLE' };
                }
                const grid = window.jQuery('#list');
                const row = document.querySelector(`#list tr[id="${String(targetRowId).replace(/[^0-9]/g, '')}"]`);
                if (!grid.length || !(row instanceof HTMLElement)) {
                    return { success: false, error: 'GRID_ROW_NOT_READY' };
                }
                grid.jqGrid('resetSelection');
                grid.jqGrid('setSelection', String(targetRowId), true);
                const selected = grid.jqGrid('getGridParam', 'selarrrow') || [];
                const checkbox = row.querySelector('input.cbox[type="checkbox"]');
                const checkedRows = Array.from(document.querySelectorAll('#list tr.jqgrow input.cbox[type="checkbox"]:checked'));
                const selectedIds = selected.map(String);
                return {
                    success: selectedIds.length === 1 &&
                        selectedIds[0] === String(targetRowId) &&
                        checkedRows.length === 1 &&
                        checkedRows[0] === checkbox &&
                        !!checkbox.checked,
                    selected: selectedIds,
                    checkedCount: checkedRows.length
                };
            }, [rowId], { world: 'MAIN' }).then(sendResponse).catch((error) => {
                sendResponse({ success: false, error: error && error.message ? error.message : String(error) });
            });
            return true;
        }

        case 'REESTR_DZ_LOAD_WSS_DOCUMENT': {
            loadReestrDzWssDocument(
                sender && sender.tab,
                request.data && request.data.url,
                request.data && request.data.kind,
                request.data && request.data.expectedNumber,
                request.data && request.data.workerKey
            )
                .then(sendResponse)
                .catch((error) => sendResponse({
                    success: false,
                    error: error && error.message ? error.message : String(error)
                }));
            return true;
        }

        case 'REESTR_DZ_WRITE_OFF_OPEN_REVIEW': {
            openReestrDzWriteOffReview(sender && sender.tab, request.data)
                .then(sendResponse)
                .catch((error) => sendResponse({ success: false, error: error && error.message ? error.message : String(error) }));
            return true;
        }

        case 'REESTR_DZ_WRITE_OFF_GET_REVIEW_STATE': {
            const reviewTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const sourceTabId = Number.isInteger(reviewTabId) ? reestrDzWriteOffReviewSources.get(reviewTabId) : null;
            const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
            sendResponse(session ? { success: true, session: JSON.parse(JSON.stringify(session)) } : { success: false, error: 'NO_WRITE_OFF_REVIEW' });
            return false;
        }

        case 'REESTR_DZ_WRITE_OFF_PRUNE_ARCHIVE_CACHE': {
            pruneReestrDzWriteOffArchiveCache()
                .then((removed) => sendResponse({ success: true, removed }))
                .catch((error) => sendResponse({ success: false, error: error && error.message ? error.message : String(error) }));
            return true;
        }

        case 'REESTR_DZ_WRITE_OFF_UPDATE_REVIEW': {
            const reviewTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const sourceTabId = Number.isInteger(reviewTabId) ? reestrDzWriteOffReviewSources.get(reviewTabId) : null;
            const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
            if (!session) {
                sendResponse({ success: false, error: 'NO_WRITE_OFF_REVIEW' });
                return false;
            }
            const data = request.data && typeof request.data === 'object' ? request.data : {};
            if (data.fields && typeof data.fields === 'object') {
                session.fields = {
                    orderDate: data.fields.orderDate === undefined ? String(session.fields.orderDate || '') : String(data.fields.orderDate || '').trim(),
                    orderNumber: data.fields.orderNumber === undefined ? String(session.fields.orderNumber || '') : String(data.fields.orderNumber || '').trim(),
                    sendDate: data.fields.sendDate === undefined ? String(session.fields.sendDate || '') : String(data.fields.sendDate || '').trim(),
                    principalNumber: data.fields.principalNumber === undefined ? String(session.fields.principalNumber || '') : String(data.fields.principalNumber || '').trim(),
                    attachmentDate: data.fields.attachmentDate === undefined ? String(session.fields.attachmentDate || '') : String(data.fields.attachmentDate || '').trim(),
                    selectedOutgoingIndex: data.fields.selectedOutgoingIndex === undefined ? String(session.fields.selectedOutgoingIndex || '') : String(data.fields.selectedOutgoingIndex || '').trim(),
                    selectedDecisionIndex: data.fields.selectedDecisionIndex === undefined ? String(session.fields.selectedDecisionIndex || '') : String(data.fields.selectedDecisionIndex || '').trim(),
                    comment: data.fields.comment === undefined ? String(session.fields.comment || '') : String(data.fields.comment || '').trim()
                };
            }
            if (['comment', 'order', 'decision_confirm', 'decision_skip', 'principal_confirm', 'principal_skip', 'principal_retry'].includes(data.mode)) session.mode = data.mode;
            if (typeof data.paused === 'boolean') session.paused = data.paused;
            if (data.position && Number.isFinite(Number(data.position.left)) && Number.isFinite(Number(data.position.top))) {
                session.position = { left: Number(data.position.left), top: Number(data.position.top) };
            }
            if (Array.isArray(data.attachments)) {
                const pageUrl = String(data.pageUrl || sender.tab.url || '');
                session.attachmentsByUrl[pageUrl] = data.attachments.filter((item) => item && isAllowedReestrDzUrl(item.href));
            }
            if (data.processedArchiveUrl && isAllowedReestrDzUrl(data.processedArchiveUrl)) {
                const processedArchiveUrls = new Set(Array.isArray(session.processedArchiveUrls) ? session.processedArchiveUrls : []);
                processedArchiveUrls.add(String(data.processedArchiveUrl));
                session.processedArchiveUrls = Array.from(processedArchiveUrls);
            }
            session.updatedAt = Date.now();
            syncReestrDzWriteOffReviewTabs(session, reviewTabId);
            sendResponse({ success: true, session: JSON.parse(JSON.stringify(session)) });
            return false;
        }

        case 'REESTR_DZ_WRITE_OFF_NAVIGATE_REVIEW': {
            const reviewTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const sourceTabId = Number.isInteger(reviewTabId) ? reestrDzWriteOffReviewSources.get(reviewTabId) : null;
            const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
            const targetUrl = String(request.data && request.data.url || '').trim();
            if (!session || !isAllowedReestrDzUrl(targetUrl)) {
                sendResponse({ success: false, error: 'INVALID_WRITE_OFF_REVIEW_URL' });
                return false;
            }
            const documentIndex = Number.parseInt(String(request.data && request.data.documentIndex), 10);
            const previousDocumentIndex = Math.max(0, Number.parseInt(String(session.documentTabIndex), 10) || 0);
            if (Number.isInteger(documentIndex) && documentIndex >= -1) {
                session.currentDocumentIndex = documentIndex;
                if (documentIndex >= 0) session.documentTabIndex = documentIndex;
            }
            session.updatedAt = Date.now();
            const attachmentType = request.data && String(request.data.attachmentType || '');
            if (attachmentType === 'pdf' || attachmentType === 'archive') {
                openReestrDzWriteOffAttachmentViewer(
                    sourceTabId,
                    session,
                    sender && sender.tab,
                    targetUrl,
                    request.data && request.data.fileName,
                    attachmentType
                )
                    .then(sendResponse)
                    .catch((error) => sendResponse({ success: false, error: error && error.message ? error.message : String(error) }));
                return true;
            }
            const targetTabId = documentIndex === -1 && Number.isInteger(session.requestTabId)
                ? session.requestTabId
                : (Number.isInteger(session.documentTabId) ? session.documentTabId : reviewTabId);
            session.reviewTabId = targetTabId;
            syncReestrDzWriteOffReviewTabs(session);
            const canActivateLoadedRequest = documentIndex === -1 &&
                targetTabId === session.requestTabId && Number.isInteger(session.documentTabId);
            const canActivateLoadedDocument = documentIndex >= 0 &&
                targetTabId === session.documentTabId && previousDocumentIndex === documentIndex;
            const targetProperties = canActivateLoadedRequest || canActivateLoadedDocument
                ? { active: true }
                : { url: targetUrl, active: true };
            updateTabAsync(targetTabId, targetProperties)
                .then(() => sendResponse({ success: true, reviewTabId: targetTabId }))
                .catch((error) => sendResponse({ success: false, error: error && error.message ? error.message : String(error) }));
            return true;
        }

        case 'REESTR_DZ_WRITE_OFF_FINISH_REVIEW': {
            const reviewTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const sourceTabId = Number.isInteger(reviewTabId) ? reestrDzWriteOffReviewSources.get(reviewTabId) : null;
            const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
            if (!session) {
                sendResponse({ success: false, error: 'NO_WRITE_OFF_REVIEW' });
                return false;
            }
            const fields = request.data && request.data.fields && typeof request.data.fields === 'object' ? request.data.fields : {};
            const requestedMode = request.data && String(request.data.mode || '');
            const completionMode = ['comment', 'decision_confirm', 'decision_skip', 'principal_confirm', 'principal_skip', 'principal_retry'].includes(requestedMode)
                ? requestedMode
                : 'order';
            session.fields = {
                orderDate: String(fields.orderDate || '').trim(),
                orderNumber: String(fields.orderNumber || '').trim(),
                sendDate: String(fields.sendDate || '').trim(),
                principalNumber: String(fields.principalNumber || '').trim(),
                attachmentDate: String(fields.attachmentDate || '').trim(),
                selectedOutgoingIndex: String(fields.selectedOutgoingIndex ?? '').trim(),
                selectedDecisionIndex: String(fields.selectedDecisionIndex ?? '').trim(),
                comment: String(fields.comment || '').trim()
            };
            const allowsEmptyOutgoingComment = session.data &&
                session.data.reviewType === 'outgoing_mismatch';
            if (completionMode === 'comment' && !session.fields.comment && !allowsEmptyOutgoingComment) {
                sendResponse({ success: false, error: 'WRITE_OFF_COMMENT_REQUIRED' });
                return false;
            }
            session.mode = completionMode;
            session.completionMode = completionMode;
            session.status = 'done';
            session.paused = false;
            session.updatedAt = Date.now();
            updateTabAsync(sourceTabId, { active: true }).catch(() => null);
            sendResponse({ success: true });
            const reviewTabIds = getReestrDzWriteOffReviewTabIds(session);
            setTimeout(() => reviewTabIds.forEach((tabId) => removeTabAsync(tabId).catch(() => null)), 120);
            return false;
        }

        case 'REESTR_DZ_WRITE_OFF_STOP_REVIEW': {
            const reviewTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const sourceTabId = Number.isInteger(reviewTabId) ? reestrDzWriteOffReviewSources.get(reviewTabId) : null;
            const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
            if (!session) {
                sendResponse({ success: false, error: 'NO_WRITE_OFF_REVIEW' });
                return false;
            }
            session.status = 'cancelled';
            session.updatedAt = Date.now();
            updateTabAsync(sourceTabId, { active: true }).catch(() => null);
            sendResponse({ success: true });
            const reviewTabIds = getReestrDzWriteOffReviewTabIds(session);
            setTimeout(() => reviewTabIds.forEach((tabId) => removeTabAsync(tabId).catch(() => null)), 120);
            return false;
        }

        case 'REESTR_DZ_WRITE_OFF_POLL_REVIEW': {
            const sourceTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
            if (!session) {
                sendResponse({ success: false, error: 'NO_WRITE_OFF_REVIEW' });
                return false;
            }
            const response = {
                success: true,
                status: session.status,
                mode: session.completionMode || session.mode || 'order',
                fields: { ...session.fields },
                paused: session.paused
            };
            if (session.status === 'done' || session.status === 'cancelled') {
                reestrDzWriteOffReviewSessions.delete(sourceTabId);
                getReestrDzWriteOffReviewTabIds(session).forEach((tabId) => reestrDzWriteOffReviewSources.delete(tabId));
            }
            sendResponse(response);
            return false;
        }

        case 'REESTR_DZ_WRITE_OFF_CANCEL_REVIEW': {
            const sourceTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            if (!Number.isInteger(sourceTabId)) {
                sendResponse({ success: false, error: 'NO_SOURCE_TAB' });
                return false;
            }
            closeReestrDzWriteOffReview(sourceTabId, true)
                .then((closed) => sendResponse({ success: true, closed }))
                .catch((error) => sendResponse({ success: false, error: error && error.message ? error.message : String(error) }));
            return true;
        }

        case 'REESTR_DZ_FILL_NATIVE_FORM': {
            const sourceTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const rowId = String(request.data && request.data.rowId || '').trim();
            const sendDate = String(request.data && request.data.sendDate || '').trim();
            const principalNumber = String(request.data && request.data.principalNumber || '').trim();
            const allowEmpty = request.data && request.data.allowEmpty === true;
            if (!Number.isInteger(sourceTabId) || !rowId || (!allowEmpty && (!sendDate || !principalNumber))) {
                sendResponse({ success: false, error: 'INVALID_NATIVE_FORM_DATA' });
                return false;
            }

            (async () => {
                const startedAt = Date.now();
                while (Date.now() - startedAt < 15000) {
                    const frameResults = await executeScriptInAllFramesAsync(
                        sourceTabId,
                        async (payload) => {
                            if (window.location.pathname !== '/ovzid/ReestrDz/Send') {
                                return { matched: false };
                            }

                            const form = document.querySelector('form[action*="/ovzid/ReestrDz/Send"]');
                            const idInput = form && form.querySelector('input[name="ReestrDzID"]');
                            if (!form || String(idInput && idInput.value || '').trim() !== payload.rowId) {
                                return { matched: false };
                            }

                            const sendDateInput = form.querySelector('input[name="SendDate"]');
                            const principalNumberInput = form.querySelector('input[name="PrincipalNumber"]');
                            const submitButton = form.querySelector('button[type="submit"], input[type="submit"]');
                            if (!(sendDateInput instanceof HTMLInputElement) ||
                                !(principalNumberInput instanceof HTMLInputElement) ||
                                !(submitButton instanceof HTMLElement)) {
                                return { matched: true, success: false, error: 'NATIVE_FORM_NOT_READY' };
                            }

                            const setValue = (input, value) => {
                                input.focus();
                                input.value = String(value || '');
                                input.dispatchEvent(new Event('input', { bubbles: true }));
                                input.dispatchEvent(new Event('change', { bubbles: true }));
                                input.blur();
                            };

                            setValue(sendDateInput, payload.sendDate);
                            setValue(principalNumberInput, payload.principalNumber);
                            window.setTimeout(() => submitButton.click(), 80);
                            return { matched: true, success: true };
                        },
                        [{ rowId, sendDate, principalNumber }],
                        { world: 'MAIN' }
                    );
                    const successfulFrame = frameResults.find((result) => result && result.matched && result.success);
                    if (successfulFrame) return successfulFrame;
                    await delayAsync(120);
                }
                return { success: false, error: 'NATIVE_FORM_NOT_FOUND' };
            })().then(sendResponse).catch((error) => sendResponse({
                success: false,
                error: error && error.message ? error.message : String(error)
            }));
            return true;
        }

        case 'REESTR_DZ_FILL_NOTE_FORM': {
            const sourceTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const rowId = String(request.data && request.data.rowId || '').trim();
            const note = String(request.data && request.data.note || '').trim();
            if (!Number.isInteger(sourceTabId) || !rowId || !note) {
                sendResponse({ success: false, error: 'INVALID_NOTE_FORM_DATA' });
                return false;
            }

            (async () => {
                const startedAt = Date.now();
                while (Date.now() - startedAt < 15000) {
                    const frameResults = await executeScriptInAllFramesAsync(
                        sourceTabId,
                        async (payload) => {
                            if (window.location.pathname !== '/ovzid/ReestrDz/SetNote') {
                                return { matched: false };
                            }

                            const form = document.querySelector('form[action*="/ovzid/ReestrDz/SetNote"]');
                            const idInput = form && form.querySelector('input[name="ReestrDzID"]');
                            if (!form || String(idInput && idInput.value || '').trim() !== payload.rowId) {
                                return { matched: false };
                            }

                            const noteInput = form.querySelector('textarea[name="Note"]');
                            const submitButton = form.querySelector('button[type="submit"], input[type="submit"]');
                            if (!(noteInput instanceof HTMLTextAreaElement) || !(submitButton instanceof HTMLElement)) {
                                return { matched: true, success: false, error: 'NOTE_FORM_NOT_READY' };
                            }

                            noteInput.focus();
                            noteInput.value = String(payload.note || '');
                            noteInput.dispatchEvent(new Event('input', { bubbles: true }));
                            noteInput.dispatchEvent(new Event('change', { bubbles: true }));
                            noteInput.blur();
                            window.setTimeout(() => submitButton.click(), 80);
                            return { matched: true, success: true };
                        },
                        [{ rowId, note }],
                        { world: 'MAIN' }
                    );
                    const successfulFrame = frameResults.find((result) => result && result.matched && result.success);
                    if (successfulFrame) return successfulFrame;
                    await delayAsync(120);
                }
                return { success: false, error: 'NOTE_FORM_NOT_FOUND' };
            })().then(sendResponse).catch((error) => sendResponse({
                success: false,
                error: error && error.message ? error.message : String(error)
            }));
            return true;
        }

        case 'REESTR_DZ_FILL_ORDER_FORM': {
            const sourceTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            const rowId = String(request.data && request.data.rowId || '').trim();
            const orderDate = String(request.data && request.data.orderDate || '').trim();
            const orderNumber = String(request.data && request.data.orderNumber || '').trim();
            if (!Number.isInteger(sourceTabId) || !rowId || !orderDate || !orderNumber) {
                sendResponse({ success: false, error: 'INVALID_ORDER_FORM_DATA' });
                return false;
            }

            (async () => {
                const startedAt = Date.now();
                while (Date.now() - startedAt < 15000) {
                    const frameResults = await executeScriptInAllFramesAsync(
                        sourceTabId,
                        async (payload) => {
                            if (window.location.pathname !== '/ovzid/ReestrDz/Order') return { matched: false };
                            const form = document.querySelector('form[action*="/ovzid/ReestrDz/Order"]');
                            const idInput = form && form.querySelector('input[name="ReestrDzID"]');
                            if (!form || String(idInput && idInput.value || '').trim() !== payload.rowId) return { matched: false };
                            const dateInput = form.querySelector('input[name="OrderDate"]');
                            const numberInput = form.querySelector('input[name="OrderNumber"]');
                            const submitButton = form.querySelector('button[type="submit"], input[type="submit"]');
                            if (!(dateInput instanceof HTMLInputElement) || !(numberInput instanceof HTMLInputElement) || !(submitButton instanceof HTMLElement)) {
                                return { matched: true, success: false, error: 'ORDER_FORM_NOT_READY' };
                            }
                            const setValue = (input, value) => {
                                input.focus();
                                input.value = String(value || '');
                                input.dispatchEvent(new Event('input', { bubbles: true }));
                                input.dispatchEvent(new Event('change', { bubbles: true }));
                                input.blur();
                            };
                            setValue(dateInput, payload.orderDate);
                            setValue(numberInput, payload.orderNumber);
                            setTimeout(() => submitButton.click(), 80);
                            return { matched: true, success: true };
                        },
                        [{ rowId, orderDate, orderNumber }],
                        { world: 'MAIN' }
                    );
                    const successfulFrame = frameResults.find((result) => result && result.matched && result.success);
                    if (successfulFrame) return successfulFrame;
                    await delayAsync(120);
                }
                return { success: false, error: 'ORDER_FORM_NOT_FOUND' };
            })().then(sendResponse).catch((error) => sendResponse({
                success: false,
                error: error && error.message ? error.message : String(error)
            }));
            return true;
        }

        case 'REESTR_DZ_CLOSE_WSS_SESSION': {
            const sourceTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
            if (!Number.isInteger(sourceTabId)) {
                sendResponse({ success: false, error: 'NO_SOURCE_TAB' });
                return false;
            }
            const data = request.data && typeof request.data === 'object' ? request.data : {};
            const workersOnly = data.workersOnly === true;
            Promise.all([
                closeReestrDzWssWorker(sourceTabId, data.workerKey),
                workersOnly ? Promise.resolve(false) : closeReestrDzWriteOffReview(sourceTabId, false),
                workersOnly ? Promise.resolve(false) : closeReestrDzOrphanTabs(sourceTabId)
            ])
                .then((results) => sendResponse({ success: true, closed: results.some(Boolean) }))
                .catch((error) => sendResponse({
                    success: false,
                    error: error && error.message ? error.message : String(error)
                }));
            return true;
        }

        case 'STAGE_TIMER_DEPARTMENT_STATE': {
            void globalThis.DupStageDepartmentConflicts.report(sender, request.data);
            return false;
        }

        case 'STAGE_TIMER_SESSION_START': {
            const tabId = getStageTabId(request, sender);
            if (Number.isInteger(tabId)) {
                upsertStageSession(tabId, request.data || {});
            }
            return false;
        }

        case 'STAGE_TIMER_SESSION_UPDATE': {
            const tabId = getStageTabId(request, sender);
            if (Number.isInteger(tabId)) {
                upsertStageSession(tabId, request.data || {});
            }
            return false;
        }

        case 'STAGE_TIMER_CANCEL': {
            const tabId = getStageTabId(request, sender);
            clearStageRequestsForTab(tabId);
            return false;
        }

        case 'LOG_STAGE_INCIDENT': {
            const d = request.data || {};
            const payload = {
                eventType: d.eventType || "stage_incident",
                incidentType: d.incidentType || "",
                baseName: d.baseName || "Основная",
                stageName: d.stageName || "ПК Пирамида",
                userName: d.userName || "Не определен",
                departmentName: d.departmentName || "Не определен",
                timestamp: d.timestamp || new Date().toISOString(),
                pageUrl: d.pageUrl || "",
                context: d.context || "",
                summaryText: d.summaryText || "",
                fullText: d.fullText || "",
                signature: d.signature || "",
                edocId: d.edocId || "",
                debtId: d.debtId || "",
                epguSentAt: d.epguSentAt || "",
                epguRequestType: d.epguRequestType || "",
                version: d.version || ""
            };
            enqueueTelemetry(payload);
            return true;
        }

        case 'LOG_ROWS10000_INCIDENT': {
            const d = request.data || {};
            const payload = {
                eventType: d.eventType || "rows10000_incident",
                incidentType: d.incidentType || "ROWS10000",
                traceId: d.traceId || "",
                baseName: d.baseName || "Основная",
                stageName: d.stageName || "ПК Пирамида",
                userName: d.userName || "Не определен",
                departmentName: d.departmentName || "Не определен",
                timestamp: d.timestamp || new Date().toISOString(),
                pageUrl: d.pageUrl || "",
                requestUrl: d.requestUrl || "",
                requestMethod: d.requestMethod || "GET",
                rows: d.rows || "",
                buttonCounter: d.buttonCounter || "",
                buttonCounterNumber: d.buttonCounterNumber || "",
                selarrrowLen: d.selarrrowLen || "",
                visibleCheckedCount: d.visibleCheckedCount || "",
                summaryText: d.summaryText || "",
                fullText: d.fullText || "",
                triggerReason: d.triggerReason || "",
                requestData: d.requestData || {},
                stateSnapshot: d.stateSnapshot || {},
                trace: Array.isArray(d.trace) ? d.trace : [],
                version: d.version || ""
            };
            enqueueTelemetry(payload);
            return true;
        }

        case 'EXECUTION_ANALYSIS_GET_TAB_ID': {
            const tabId = sender && sender.tab ? sender.tab.id : null;
            if (!Number.isInteger(tabId)) {
                sendResponse({ success: false, error: 'NO_TAB_ID' });
                return false;
            }
            sendResponse({ success: true, tabId });
            return false;
        }

        case 'DEPARTMENT_CONTAINER_GET_SUPPORT': {
            const chromium = globalThis.DupDepartmentChromium;
            sendResponse({
                success: true,
                supported: isDepartmentContainerSupported() || Boolean(chromium),
                entryUrl: chromium?.getEntryPageUrl(sender.url) ?? null
            });
            return false;
        }

        case 'DEPARTMENT_CONTAINER_OPEN_TAB': {
            const sourceTabId = sender && sender.tab ? sender.tab.id : null;
            const sourceWindowId = sender && sender.tab ? sender.tab.windowId : null;
            const target = normalizeDepartmentContainerTarget(request && request.data);

            if (!Number.isInteger(sourceTabId)) {
                sendResponse({ success: false, error: 'NO_SOURCE_TAB' });
                return false;
            }

            if (!target) {
                sendResponse({ success: false, error: 'INVALID_DEPARTMENT_CONTAINER_TARGET' });
                return false;
            }

            if (!isDepartmentContainerSupported()) {
                const chromium = globalThis.DupDepartmentChromium;
                if (!chromium) {
                    sendResponse({ success: false, error: 'CONTEXTUAL_IDENTITIES_UNSUPPORTED' });
                    return false;
                }
                chromium.openFromPage(target, sender).then(sendResponse, (error) => {
                    sendResponse({ success: false, error: error.message, preventFallback: true });
                });
                return true;
            }

            (async () => {
                try {
                    const identity = await ensureDepartmentContainer(target);
                    const createProperties = {
                        url: target.url,
                        active: true,
                        cookieStoreId: identity.cookieStoreId
                    };
                    if (Number.isInteger(sourceWindowId)) {
                        createProperties.windowId = sourceWindowId;
                    }
                    if (Number.isInteger(sourceTabId)) {
                        createProperties.openerTabId = sourceTabId;
                    }

                    const tab = await createTabAsync(createProperties);
                    const targetTabId = tab && Number.isInteger(tab.id) ? tab.id : null;
                    if (!Number.isInteger(targetTabId)) {
                        sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                        return;
                    }

                    sendResponse({
                        success: true,
                        tabId: targetTabId,
                        cookieStoreId: identity.cookieStoreId
                    });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'DEPARTMENT_CONTAINER_OPEN_FAILED'
                    });
                }
            })();

            return true;
        }

        case 'ID_CARD_CHECK_GET_TAB_STATE':
        case 'ID_CARD_CHECK_SAVE_TAB_STATE': {
            const tabId = sender && sender.tab ? sender.tab.id : null;
            if (!Number.isInteger(tabId) || sender.frameId > 0) {
                sendResponse({ success: true, state: null });
                return false;
            }
            const key = `${ID_CARD_CHECK_TAB_SESSION_PREFIX}${tabId}`;
            (async () => {
                try {
                    const stored = await idCardCheckTabSessionStorage('get', key);
                    if (!stored[key]) {
                        sendResponse({ success: true, state: null });
                        return;
                    }
                    const state = normalizeIdCardCheckTabSession(
                        request.action === 'ID_CARD_CHECK_SAVE_TAB_STATE' ? request.data && request.data.state : stored[key], tabId);
                    if (request.action === 'ID_CARD_CHECK_SAVE_TAB_STATE') {
                        await idCardCheckTabSessionStorage('set', { [key]: state });
                    }
                    sendResponse({ success: true, state });
                } catch (error) {
                    sendResponse({ success: false, error: error.message });
                }
            })();
            return true;
        }

        case 'EXECUTION_ANALYSIS_OPEN_TAB':
        case 'ID_CARD_CHECK_OPEN_TAB': {
            const sourceTabId = sender && sender.tab ? sender.tab.id : null;
            const sourceWindowId = sender && sender.tab ? sender.tab.windowId : null;
            const sourceCookieStoreId = sender && sender.tab && typeof sender.tab.cookieStoreId === 'string'
                ? sender.tab.cookieStoreId.trim()
                : '';
            const data = request && request.data ? request.data : {};
            const targetUrl = String(data.url || '').trim();
            const active = data.active === true;
            const cardSession = request.action === 'ID_CARD_CHECK_OPEN_TAB' && data.state
                ? data.state : null;

            if (!Number.isInteger(sourceTabId)) {
                sendResponse({ success: false, error: 'NO_SOURCE_TAB' });
                return false;
            }

            if (!targetUrl) {
                sendResponse({ success: false, error: 'EMPTY_URL' });
                return false;
            }

            const createProperties = {
                url: cardSession ? 'about:blank' : targetUrl,
                active
            };
            if (Number.isInteger(sourceWindowId)) {
                createProperties.windowId = sourceWindowId;
            }
            if (Number.isInteger(sourceTabId)) {
                createProperties.openerTabId = sourceTabId;
            }
            if (sourceCookieStoreId) {
                createProperties.cookieStoreId = sourceCookieStoreId;
            }

            const createTab = (properties, allowCookieStoreRetry = true) => {
                createTabAsync(properties).then((tab) => {
                    const targetTabId = tab && Number.isInteger(tab.id) ? tab.id : null;
                    if (!Number.isInteger(targetTabId)) {
                        sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                        return;
                    }

                    if (!cardSession) {
                        sendResponse({ success: true, tabId: targetTabId });
                        return;
                    }
                    const key = `${ID_CARD_CHECK_TAB_SESSION_PREFIX}${targetTabId}`;
                    const state = normalizeIdCardCheckTabSession(cardSession, targetTabId);
                    idCardCheckTabSessionStorage('set', { [key]: state })
                        .then(() => updateTabAsync(targetTabId, { url: targetUrl }, sourceTabId))
                        .then(() => {
                            sendResponse({ success: true, tabId: targetTabId });
                        }).catch((error) => {
                            idCardCheckTabSessionStorage('remove', key).catch(() => {});
                            removeTabAsync(targetTabId).catch(() => {});
                            sendResponse({ success: false, error: error.message });
                        });
                }, (error) => {
                    if (properties.cookieStoreId && allowCookieStoreRetry) {
                        const fallbackProperties = { ...properties };
                        delete fallbackProperties.cookieStoreId;
                        createTab(fallbackProperties, false);
                        return;
                    }
                    sendResponse({ success: false, error: error.message || 'CREATE_TAB_FAILED' });
                });
            };

            createTab(createProperties);

            return true;
        }

        case 'ID_CARD_CHECK_SEND_TAB_MESSAGE': {
            const data = request && request.data ? request.data : {};
            const targetTabId = Number(data.tabId);
            const timeoutMs = Math.max(1000, Number(data.timeoutMs) || 20000);
            const startedAt = Date.now();
            const retryOnNoReceiver = data.retryOnNoReceiver !== false;
            const retryOnClosedChannel = data.retryOnClosedChannel === true;
            const message = data.message && typeof data.message === 'object'
                ? data.message
                : null;

            if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
                sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                return false;
            }

            if (!message) {
                sendResponse({ success: false, error: 'EMPTY_TAB_MESSAGE' });
                return false;
            }

            const shouldRetrySendMessage = (runtimeError) => {
                const text = String(runtimeError || '').trim();
                if (!text) return false;
                if ((Date.now() - startedAt) >= timeoutMs) return false;
                if (retryOnNoReceiver && (
                    text.includes('Receiving end does not exist') ||
                    text.includes('Could not establish connection')
                )) {
                    return true;
                }
                return retryOnClosedChannel &&
                    text.includes('The message port closed before a response was received.');
            };

            const trySendMessage = () => {
                chrome.tabs.sendMessage(targetTabId, message, (response) => {
                    const runtimeError = chrome.runtime && chrome.runtime.lastError
                        ? chrome.runtime.lastError.message
                        : '';

                    if (runtimeError) {
                        if (shouldRetrySendMessage(runtimeError)) {
                            setTimeout(trySendMessage, 150);
                            return;
                        }

                        sendResponse({
                            success: false,
                            error: runtimeError || 'SEND_TAB_MESSAGE_FAILED'
                        });
                        return;
                    }

                    sendResponse({
                        success: true,
                        response: response || null
                    });
                });
            };

            trySendMessage();
            return true;
        }

        case 'ID_CARD_CHECK_ACCUMULATE_FAILED_RETURN': {
            (async () => {
                const data = request && request.data ? request.data : {};
                const targetTabId = Number(data.tabId);
                const line = String(data.line || '').trim();

                if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
                    sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                    return;
                }

                const stored = await chromeSessionStorageGetAsync(ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY);
                const currentMap = stored && stored[ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY] && typeof stored[ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY] === 'object'
                    ? stored[ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY]
                    : {};
                const currentEntries = Array.isArray(currentMap[targetTabId])
                    ? currentMap[targetTabId].map((value) => String(value || '').trim()).filter(Boolean)
                    : [];

                if (line && !currentEntries.includes(line)) {
                    currentEntries.push(line);
                }

                const nextMap = {
                    ...currentMap,
                    [targetTabId]: currentEntries
                };
                await chromeSessionStorageSetAsync({ [ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY]: nextMap });

                sendResponse({
                    success: true,
                    entries: currentEntries,
                    count: currentEntries.length,
                    text: currentEntries.join('\n')
                });
            })();
            return true;
        }

        case 'ID_CARD_CHECK_EXTRACT_HISTORY_TRANSITION': {
            (async () => {
                const data = request && request.data ? request.data : {};
                const targetTabId = Number(data.tabId);
                const targetEdocId = String(data.edocId || '').trim();
                const timeoutMs = Math.max(1000, Number(data.timeoutMs) || 20000);

                if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
                    sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                    return;
                }

                try {
                    await waitForTabCompleteAsync(targetTabId, Math.min(timeoutMs, 15000));
                    chrome.scripting.executeScript(
                        {
                            target: { tabId: targetTabId },
                            func: async (expectedEdocId, maxWaitMs) => {
                                const prefix = 'Документ пришел с ';

                                const normalizeText = (value) => String(value || '')
                                    .replace(/\s+/g, ' ')
                                    .trim();

                                const normalizeCompareText = (value) => normalizeText(value).toLowerCase();

                                const getEdocIdFromPath = (pathname) => {
                                    const match = String(pathname || '').match(/^\/ovzid\/fullcard\/([^/]+)(?:\/.*)?$/i);
                                    return match ? decodeURIComponent(match[1]) : '';
                                };

                                const isHistoryLocation = () => {
                                    const pathname = String(window.location.pathname || '').toLowerCase();
                                    if (!pathname.includes('/action_history')) return false;
                                    const currentEdocId = normalizeText(getEdocIdFromPath(window.location.pathname));
                                    return !expectedEdocId || currentEdocId === normalizeText(expectedEdocId);
                                };

                                const getLatestTransitionText = () => {
                                    const rows = Array.from(document.querySelectorAll('table tbody tr'));
                                    for (const row of rows) {
                                        const cells = Array.from(row.querySelectorAll('td')).map((cell) => normalizeText(cell.textContent || ''));
                                        const rowKind = normalizeCompareText(cells[0] || '');
                                        const actionText = String(cells[1] || '').trim();
                                        if (rowKind !== normalizeCompareText('ИД')) continue;
                                        if (!actionText.startsWith(prefix)) continue;
                                        return actionText;
                                    }
                                    return '';
                                };

                                const getDocumentSummary = () => {
                                    const title = normalizeText(document.title || '');
                                    const href = normalizeText(window.location.href || '');
                                    const bodyText = normalizeText((document.body && document.body.textContent) ? document.body.textContent : '').slice(0, 200);
                                    return [title ? `title=${title}` : '', href ? `url=${href}` : '', bodyText ? `body=${bodyText}` : '']
                                        .filter(Boolean)
                                        .join(', ');
                                };

                                const startedAt = Date.now();
                                while ((Date.now() - startedAt) <= Math.max(1000, Number(maxWaitMs) || 20000)) {
                                    if (isHistoryLocation()) {
                                        const transitionText = getLatestTransitionText();
                                        if (transitionText) {
                                            return { success: true, transitionText };
                                        }
                                    }

                                    await new Promise((resolve) => window.setTimeout(resolve, 150));
                                }

                                return {
                                    success: false,
                                    error: isHistoryLocation()
                                        ? `Для EdocID ${normalizeText(expectedEdocId)} не найдена история перехода по ТМ. ${getDocumentSummary()}`
                                        : `Во вкладке EdocID ${normalizeText(expectedEdocId)} не открыта История. ${getDocumentSummary()}`
                                };
                            },
                            args: [targetEdocId, timeoutMs]
                        },
                        (results) => {
                            if (chrome.runtime.lastError) {
                                sendResponse({
                                    success: false,
                                    error: chrome.runtime.lastError.message || 'EXECUTE_SCRIPT_FAILED'
                                });
                                return;
                            }

                            const result = Array.isArray(results) && results[0]
                                ? results[0].result
                                : null;
                            if (!result || result.success !== true) {
                                sendResponse({
                                    success: false,
                                    error: result && result.error ? result.error : 'HISTORY_TRANSITION_NOT_FOUND'
                                });
                                return;
                            }

                            sendResponse({
                                success: true,
                                transitionText: String(result.transitionText || '').trim()
                            });
                        }
                    );
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'HISTORY_EXTRACT_FAILED'
                    });
                }
            })();
            return true;
        }

        case 'ID_CARD_CHECK_PREPARE_EDITEDOC_RETURN': {
            (async () => {
                const data = request && request.data ? request.data : {};
                const targetTabId = Number(data.tabId);
                const targetEdocId = String(data.edocId || '').trim();
                const transitionText = String(data.transitionText || '').trim();
                const timeoutMs = Math.max(1000, Number(data.timeoutMs) || 20000);

                if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
                    sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                    return;
                }

                try {
                    const result = await prepareIdCardCheckEditedocReturnAsync(
                        targetTabId,
                        targetEdocId,
                        transitionText,
                        timeoutMs
                    );
                    sendResponse({
                        success: true,
                        submitted: result && result.submitted === true,
                        previousTmText: String(result && result.previousTmText || '').trim()
                    });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'EDITEDOC_PREPARE_FAILED'
                    });
                }
            })();
            return true;
        }

        case 'ID_CARD_CHECK_CONFIRM_EDITEDOC_RETURN': {
            (async () => {
                const data = request && request.data ? request.data : {};
                const targetTabId = Number(data.tabId);
                const targetEdocId = String(data.edocId || '').trim();
                const timeoutMs = Math.max(1000, Number(data.timeoutMs) || 30000);

                if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
                    sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                    return;
                }

                try {
                    await confirmIdCardCheckEditedocReturnAsync(targetTabId, targetEdocId, timeoutMs);
                    sendResponse({ success: true });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'EDITEDOC_CONFIRM_FAILED'
                    });
                }
            })();
            return true;
        }

        case 'EXECUTION_ANALYSIS_CLOSE_TAB': {
            const senderTabId = sender && sender.tab ? sender.tab.id : null;
            const data = request && request.data ? request.data : {};
            const requestedTabId = Number(data.tabId);
            const targetTabId = Number.isInteger(requestedTabId) && requestedTabId > 0
                ? requestedTabId
                : senderTabId;

            if (!Number.isInteger(targetTabId)) {
                sendResponse({ success: false, error: 'NO_TARGET_TAB' });
                return false;
            }

            chrome.tabs.remove(targetTabId, () => {
                if (chrome.runtime.lastError) {
                    sendResponse({ success: false, error: chrome.runtime.lastError.message || 'CLOSE_TAB_FAILED' });
                    return;
                }
                sendResponse({ success: true });
            });
            return true;
        }

        case 'FSSP_REGISTRY_SEARCH_GET_GRID_STATE':
        case 'OVZID_TRANSFER_REGISTRY_SEARCH_GET_GRID_STATE': {
            const sourceTabId = sender && sender.tab ? sender.tab.id : null;
            if (!Number.isInteger(sourceTabId)) {
                sendResponse({ success: false, error: 'Не удалось определить текущую вкладку.' });
                return false;
            }

            (async () => {
                try {
                    const state = await executeScriptInTabAsync(sourceTabId, () => {
                        const $ = window.jQuery;
                        if (!($ && $.fn && $.fn.jqGrid)) return null;
                        const grid = $('#list');
                        if (!(grid && grid.length)) return null;
                        const postData = grid.jqGrid('getGridParam', 'postData') || {};
                        let safePostData = {};
                        try {
                            safePostData = JSON.parse(JSON.stringify(postData));
                        } catch (error) {
                            safePostData = {};
                        }
                        return {
                            url: String(grid.jqGrid('getGridParam', 'url') || ''),
                            postData: safePostData,
                            sortname: String(grid.jqGrid('getGridParam', 'sortname') || ''),
                            sortorder: String(grid.jqGrid('getGridParam', 'sortorder') || '')
                        };
                    }, [], { world: 'MAIN' });
                    if (!state || !state.url) {
                        sendResponse({ success: false, error: 'Таблица реестров ещё не готова.' });
                        return;
                    }
                    sendResponse({ success: true, state });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'Не удалось прочитать параметры таблицы.'
                    });
                }
            })();
            return true;
        }

        case 'EPGU_REQUESTS_WEEK_LOAD': {
            const sourceTab = sender && sender.tab ? sender.tab : null;
            const loadRequest = normalizeEpguRequestsWeekLoadRequest(request && request.data, sourceTab);
            if (!sourceTab || !Number.isInteger(sourceTab.id)) {
                sendResponse({ success: false, error: 'Не удалось определить исходную вкладку.' });
                return false;
            }
            if (!loadRequest) {
                sendResponse({ success: false, error: 'Некорректные параметры загрузки сводки ЕПГУ.' });
                return false;
            }

            (async () => {
                try {
                    const result = await collectEpguRequestsWeekRowsInTab(sourceTab.id, loadRequest);
                    sendResponse({
                        success: true,
                        rows: result.rows,
                        totalRecords: result.totalRecords
                    });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'Не удалось загрузить строки ЕПГУ.'
                    });
                }
            })();
            return true;
        }

        case 'EPGU_SUMMARY_PREPARE_REOPEN':
        case 'EPGU_SUMMARY_READ_REOPEN': {
            const operation = request.action === 'EPGU_SUMMARY_PREPARE_REOPEN'
                ? prepareEpguSummaryReopen(sender, request.data)
                : readEpguSummaryReopen(sender, request.data?.depid).then(pending => ({ success: true, pending }));
            operation.then(sendResponse, error => sendResponse({ success: false, error: error.message }));
            return true;
        }

        case 'EPGU_REGISTRY_SAVE_DAY': {
            saveEpguRegistryDay(request.data)
                .then((cache) => sendResponse({ success: true, cache }))
                .catch(() => sendResponse({ success: false }));
            return true;
        }

        case 'EPGU_REGISTRY_SCAN_START': {
            const sourceTab = sender && sender.tab ? sender.tab : null;
            const scanRequest = normalizeEpguRegistryScanRequest(request && request.data);
            if (!sourceTab || !Number.isInteger(sourceTab.id)) {
                sendResponse({ success: false, error: 'Не удалось определить исходную вкладку.' });
                return false;
            }
            if (!scanRequest) {
                sendResponse({ success: false, error: 'Некорректные параметры проверки реестров.' });
                return false;
            }

            (async () => {
                try {
                    const result = await runEpguRegistryScan(sourceTab, scanRequest);
                    sendResponse({
                        success: true,
                        rows: result.rows,
                        departmentCount: result.departmentCount,
                        cleanupWarning: result.cleanupWarning
                    });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'Не удалось проверить реестры.'
                    });
                }
            })();
            return true;
        }

        case 'EPGU_REGISTRY_CONDUCT_START': {
            const sourceTab = sender && sender.tab ? sender.tab : null;
            const conductRequest = normalizeEpguRegistryConductRequest(request && request.data);
            if (!sourceTab || !Number.isInteger(sourceTab.id)) {
                sendResponse({ success: false, error: 'Не удалось определить исходную вкладку.' });
                return false;
            }
            if (!conductRequest) {
                sendResponse({ success: false, error: 'Некорректные параметры проведения реестра.' });
                return false;
            }

            (async () => {
                try {
                    const result = await runEpguRegistryConduct(sourceTab, conductRequest);
                    sendResponse({
                        success: true,
                        registryId: result.registryId,
                        statusName: result.statusName,
                        rowCount: result.rowCount,
                        message: result.message
                    });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'Не удалось провести реестр.'
                    });
                }
            })();
            return true;
        }

        case 'EPGU_OPEN_CREATE_REQUEST_FORM': {
            const tabId = sender && sender.tab ? sender.tab.id : null;
            const buttonId = request && request.data
                ? String(request.data.buttonId || '').trim()
                : '';
            if (!Number.isInteger(tabId)) {
                sendResponse({ success: false, error: 'NO_TAB_ID' });
                return false;
            }
            if (buttonId !== 'fromsbrfbutton') {
                sendResponse({ success: false, error: 'INVALID_CREATE_BUTTON_ID' });
                return false;
            }

            (async () => {
                try {
                    const result = await executeScriptInTabAsync(
                        tabId,
                        (buttonId) => {
                            const button = document.getElementById(String(buttonId || ''));
                            if (!(button instanceof HTMLElement)) {
                                return { success: false, error: 'CREATE_BUTTON_NOT_FOUND' };
                            }

                            const originalConfirm = window.confirm;
                            let confirmHandled = false;
                            window.confirm = function(message) {
                                confirmHandled = true;
                                return true;
                            };

                            try {
                                button.click();
                                return { success: true, confirmHandled };
                            } finally {
                                window.confirm = originalConfirm;
                            }
                        },
                        [buttonId],
                        { world: 'MAIN' }
                    );
                    sendResponse(result && typeof result === 'object'
                        ? result
                        : { success: false, error: 'CREATE_DIALOG_NO_RESULT' });
                } catch (error) {
                    sendResponse({
                        success: false,
                        error: error && error.message ? error.message : 'CREATE_DIALOG_SCRIPT_FAILED'
                    });
                }
            })();
            return true;
        }

        case 'STAGEJUMP_APPLY_DEBTID_MAIN_WORLD': {
            const tabId = sender && sender.tab ? sender.tab.id : null;
            const frameId = (sender && Number.isInteger(sender.frameId)) ? sender.frameId : 0;
            const rawDebtId = request && request.data ? request.data.debtId : '';
            const debtId = String(rawDebtId || '').trim();

            if (!Number.isInteger(tabId)) {
                sendResponse({ success: false, error: 'NO_TAB_ID' });
                return false;
            }

            if (!debtId) {
                sendResponse({ success: false, error: 'EMPTY_DEBTID' });
                return false;
            }

            chrome.scripting.executeScript(
                {
                    target: { tabId: tabId, frameIds: [frameId] },
                    world: 'MAIN',
                    func: (targetDebtId) => {
                        try {
                            const debtIdValue = String(targetDebtId || '').trim();
                            if (!debtIdValue) {
                                return { success: false, error: 'EMPTY_DEBTID' };
                            }

                            const $ = window.jQuery;
                            if (!($ && $.fn && $.fn.jqGrid)) {
                                return { success: false, error: 'NO_JQGRID' };
                            }

                            const jqGrid = $('#list');
                            if (!(jqGrid && jqGrid.length)) {
                                return { success: false, error: 'NO_GRID' };
                            }

                            const gridEl = jqGrid[0];
                            const postData = (gridEl && gridEl.p && gridEl.p.postData) ? gridEl.p.postData : {};
                            const filters = JSON.stringify({
                                groupOp: 'AND',
                                rules: [{ field: 'DebtID', op: 'eq', data: debtIdValue }]
                            });

                            jqGrid.jqGrid('setGridParam', {
                                search: true,
                                page: 1,
                                postData: Object.assign({}, postData, { _search: true, filters: filters })
                            });
                            jqGrid.trigger('reloadGrid', [{ page: 1, current: true }]);

                            return { success: true };
                        } catch (error) {
                            return {
                                success: false,
                                error: (error && error.message) ? error.message : 'EXECUTION_ERROR'
                            };
                        }
                    },
                    args: [debtId]
                },
                (results) => {
                    if (chrome.runtime.lastError) {
                        sendResponse({
                            success: false,
                            error: chrome.runtime.lastError.message || 'EXECUTE_SCRIPT_FAILED'
                        });
                        return;
                    }

                    const scriptResult = Array.isArray(results) && results.length ? results[0].result : null;
                    if (!scriptResult || scriptResult.success !== true) {
                        sendResponse({
                            success: false,
                            error: scriptResult && scriptResult.error ? scriptResult.error : 'NO_SCRIPT_RESULT'
                        });
                        return;
                    }

                    sendResponse({ success: true });
                }
            );

            return true;
        }
        
        // === ТЕЛЕМЕТРИЯ (ОБНОВЛЕННАЯ ВЕРСИЯ) ===
        case 'LOG_STAGE_TIME': {
            const d = request.data || {};
            const incomingDurationSec = parseStageDurationSec(d.duration);
            let normalizedStatus = d.status;
            let normalizedDurationSec = incomingDurationSec;

            if (normalizedStatus === "ОЖИДАНИЕ" && incomingDurationSec !== null && incomingDurationSec > STAGE_MAX_WAITING_SEC) {
                normalizedStatus = "ОТМЕНА";
                normalizedDurationSec = STAGE_MAX_WAITING_SEC;
            }

            const normalizedDurationStr = (normalizedDurationSec !== null)
                ? clampStageDurationSec(normalizedDurationSec).toFixed(2)
                : String(d.duration || "0");
            const tabId = getStageTabId(request, sender);
            if (Number.isInteger(tabId)) {
                upsertStageSession(tabId, {
                    ...d,
                    status: normalizedStatus,
                    duration: normalizedDurationStr
                });
            }
            
            // Игнорируем отправку, если пользователь не определен
            if (d.userName === "Не определен" && normalizedStatus !== "ОТМЕНА") {
                console.log("[TELEMETRY] Запись пропущена: Пользователь не определен.");
                return false;
            }

            const session = Number.isInteger(tabId) ? stageSessions[tabId] : null;
            const requestUrl = d.requestUrl || (session && session.requestUrl) || "";
            const departmentName = d.departmentName || (session && session.departmentName) || "Не определен";

            const payload = {
                baseName: d.baseName,
                stageName: d.stageName,
                userName: d.userName,
                departmentName: departmentName,
                duration: normalizedDurationStr,
                timestamp: d.timestamp,
                status: normalizedStatus,
                sessionId: d.sessionId,
                loadType: d.loadType,
                requestUrl: requestUrl,
                version: d.version // <-- ДОБАВЛЕНО
            };

            // Отправка через последовательную очередь, без наложения параллельных POST.
            enqueueTelemetry(payload);

            // Локальный лог
            if (normalizedStatus !== "ОЖИДАНИЕ") {
                if (Number.isInteger(tabId)) {
                    delete stageSessions[tabId];
                    clearStageRequestsForTab(tabId);
                }
                const storageKey = `logs_${d.baseName}`;
                chrome.storage.local.get([storageKey], (res) => {
                    let logs = res[storageKey] || "";
                    let logEntry = d.logLine || "";
                    if (normalizedStatus !== d.status || normalizedDurationStr !== String(d.duration)) {
                        logEntry += ` [Нормализовано: ${normalizedStatus}, ${normalizedDurationStr}s]`;
                    }
                    if (normalizedStatus !== "УСПЕШНО") logEntry += ` [${normalizedStatus}]`;
                    logs += logEntry + "\n";
                    chrome.storage.local.set({ [storageKey]: logs });
                });
            }

            return true; 
        }

        // === ДЕЙСТВИЯ ПАНЕЛИ УПРАВЛЕНИЯ ===
        case 'approve_action': {
            const { path, edocid, tag } = request.data;
            addLog(`Получено утверждение для '${path}' с тегом '${tag || ''}'`);
            dupSyncSetActionRule(path, 'approved', tag || '', {
                pendingMode: 'exact',
                edocid,
                reason: 'background-approve-action'
            }).then((result) => {
                if (!result || result.success === false) {
                    sendResponse({ success: false, error: result && result.error ? result.error : 'SYNC_FAILED' });
                    return;
                }
                // Счетчик НЕ увеличивается здесь, только при сохранении (POST)
                sendResponse({ success: true });
                chrome.runtime.sendMessage({ action: "pendingActionsUpdated" }); // Уведомить UI об изменениях
            });
            return true; // для асинхронного ответа
        }
        
        case 'block_action': {
            const { path, edocid, tag } = request.data;
            addLog(`Получена блокировка для '${path}' с тегом '${tag || ''}'`);
            dupSyncSetActionRule(path, 'blocked', tag || '', {
                pendingMode: 'path',
                edocid,
                reason: 'background-block-action'
            }).then((result) => {
                if (!result || result.success === false) {
                    sendResponse({ success: false, error: result && result.error ? result.error : 'SYNC_FAILED' });
                    return;
                }
                sendResponse({ success: true });
                chrome.runtime.sendMessage({ action: "pendingActionsUpdated" }); // Уведомить об изменении
            });
            return true; // для асинхронного ответа
        }

        case 'toggle_action_status': {
            const { path, currentStatus } = request.data;
            addLog(`Получен запрос на смену статуса для '${path}' с '${currentStatus}'`);

            const nextStatus = currentStatus === 'approved' ? 'blocked' : 'approved';
            dupSyncSetActionRule(path, nextStatus, '', {
                reason: 'background-toggle-action-status'
            }).then((result) => {
                if (!result || result.success === false) {
                    addLog(`Не удалось изменить статус для '${path}': ${result && result.error ? result.error : 'SYNC_FAILED'}`);
                    sendResponse({ success: false, error: result && result.error ? result.error : 'SYNC_FAILED' });
                    return;
                }
                addLog(`Статус для '${path}' изменен.`);
                // UI обновится автоматически через `storage.onChanged`
                sendResponse({ success: true });
            });
            return true;
        }

        case 'cancel_pending_action': {
            const { path, edocid } = request.data;
            addLog(`Получена отмена для '${path}' edocid: ${edocid}`);
            chrome.storage.local.get(['pending_actions'], (result) => {
                let pending = result.pending_actions || [];
                const newPending = pending.filter(p => !(p.path === path && p.edocid === edocid));

                if (pending.length !== newPending.length) {
                    chrome.storage.local.set({ 'pending_actions': newPending }, () => {
                        addLog(`Ожидающее действие для '${path}' edocid: ${edocid} удалено.`);
                        sendResponse({ success: true });
                        chrome.runtime.sendMessage({ action: "pendingActionsUpdated" });
                    });
                } else {
                    addLog(`Ожидающее действие для '${path}' edocid: ${edocid} не найдено.`);
                    sendResponse({ success: false, message: "Action not found" });
                }
            });
            return true; // для асинхронного ответа
        }

        case 'VZID_OPEN_CAPTURE_PREVIEW': {
            cleanupVzidCaptureStore();

            const data = request.data || {};
            if (!data.fileBase64) {
                sendResponse({ success: false, error: 'PDF не получен' });
                return false;
            }

            const token = createVzidToken();
            vzidCaptureStore.set(token, {
                createdAtMs: Date.now(),
                sourceUrl: data.sourceUrl || '',
                claimTypeLabel: data.claimTypeLabel || '',
                claimTypeValue: data.claimTypeValue || '',
                ipNumber: data.ipNumber || '',
                fileName: data.fileName || 'document.pdf',
                fileMimeType: data.fileMimeType || 'application/pdf',
                fileBase64: data.fileBase64
            });

            const previewUrl = chrome.runtime.getURL(`VZIDCapture/vzid_capture_preview.html?token=${encodeURIComponent(token)}`);
            chrome.tabs.create({ url: previewUrl }, (tab) => {
                if (chrome.runtime.lastError) {
                    sendResponse({
                        success: false,
                        error: chrome.runtime.lastError.message || 'Не удалось открыть тестовую страницу'
                    });
                    return;
                }
                sendResponse({ success: true, token, tabId: tab ? tab.id : null });
            });

            return true;
        }

        case 'VZID_GET_CAPTURE_DATA': {
            cleanupVzidCaptureStore();
            const token = request && (request.token || (request.data && request.data.token));
            if (!token) {
                sendResponse({ success: false, error: 'Не передан token' });
                return false;
            }

            const payload = vzidCaptureStore.get(token);
            if (!payload) {
                sendResponse({ success: false, error: 'Данные не найдены или устарели' });
                return false;
            }

            sendResponse({ success: true, data: payload });
            return false;
        }

        case 'VZID_CLEAR_CAPTURE_DATA': {
            const token = request && (request.token || (request.data && request.data.token));
            if (token) {
                vzidCaptureStore.delete(token);
            }
            sendResponse({ success: true });
            return false;
        }
    }
});

chrome.action.onClicked.addListener((tab) => {
  addLog("Иконка нажата (запасной вариант).");
  chrome.sidePanel.open({ windowId: tab.windowId });
});


// --- Логика счетчика "Анализа исполнения" ---

// Временное хранилище для edocid, которые были открыты, но еще не сохранены.
let pendingEdocids = {};

// Очищаем временное хранилище при закрытии вкладки.
chrome.tabs.onRemoved.addListener((tabId) => {
  pyramidOpenedLinkTitles.delete(tabId);
  idCardCheckTabSessionStorage('remove', `${ID_CARD_CHECK_TAB_SESSION_PREFIX}${tabId}`).catch(() => {});
  idCardCheckTabSessionStorage('remove', epguSummaryReopenKey(tabId)).catch(() => {});
  const sourceWorkerPool = getReestrDzWssWorkerPool(tabId, false);
  reestrDzWssWorkerTabs.delete(tabId);
  reestrDzWssSourceCleanupPromises.delete(tabId);
  if (sourceWorkerPool) {
    for (const workerTabId of sourceWorkerPool.values()) {
      if (Number.isInteger(workerTabId)) removeTabAsync(workerTabId).catch(() => {});
    }
  }
  for (const [sourceTabId, workerPool] of reestrDzWssWorkerTabs.entries()) {
    for (const [workerKey, workerTabId] of workerPool.entries()) {
      if (workerTabId === tabId) workerPool.delete(workerKey);
    }
    if (!workerPool.size) reestrDzWssWorkerTabs.delete(sourceTabId);
  }
  const reviewSourceTabId = reestrDzWriteOffReviewSources.get(tabId);
  if (Number.isInteger(reviewSourceTabId)) {
    reestrDzWriteOffReviewSources.delete(tabId);
    const reviewSession = reestrDzWriteOffReviewSessions.get(reviewSourceTabId);
    if (reviewSession) {
      reviewSession.reviewTabIds = getReestrDzWriteOffReviewTabIds(reviewSession).filter((reviewTabId) => reviewTabId !== tabId);
      reviewSession.viewerTabIds = (reviewSession.viewerTabIds || []).filter((reviewTabId) => reviewTabId !== tabId);
      if (reviewSession.requestTabId === tabId) reviewSession.requestTabId = null;
      if (reviewSession.documentTabId === tabId) reviewSession.documentTabId = null;
      if (reviewSession.reviewTabId === tabId) {
        reviewSession.reviewTabId = reviewSession.reviewTabIds.find(Number.isInteger) || null;
      }
      if (reviewSession.status === 'reviewing' && !reviewSession.reviewTabIds.length) {
        reviewSession.status = 'cancelled';
      }
      reviewSession.updatedAt = Date.now();
    }
  }
  const reviewSession = reestrDzWriteOffReviewSessions.get(tabId);
  if (reviewSession) {
    reestrDzWriteOffReviewSessions.delete(tabId);
    getReestrDzWriteOffReviewTabIds(reviewSession).forEach((reviewTabId) => {
      reestrDzWriteOffReviewSources.delete(reviewTabId);
      removeTabAsync(reviewTabId).catch(() => {});
    });
  }
  sendStageCancelForClosedTab(tabId);
  clearStageRequestsForTab(tabId);

  if (pendingEdocids[tabId]) {
    addLog(`Вкладка ${tabId} закрыта, удаляю ожидающий edocid: ${pendingEdocids[tabId]}`);
    delete pendingEdocids[tabId];
  }
  // Также очищаем для нового счетчика
  chrome.storage.session.get(['pendingEditingActions'], (sessionResult) => {
    let currentPendingEditingActions = sessionResult.pendingEditingActions || {};
    if (currentPendingEditingActions[tabId]) {
      addLog(`Вкладка ${tabId} закрыта, удаляю ожидающее действие: ${JSON.stringify(currentPendingEditingActions[tabId])} из session storage.`);
      delete currentPendingEditingActions[tabId];
      chrome.storage.session.set({ 'pendingEditingActions': currentPendingEditingActions });
    }
  });
  chrome.storage.session.get([ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY], (sessionResult) => {
    const currentFailedReturns = sessionResult && sessionResult[ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY] && typeof sessionResult[ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY] === 'object'
      ? sessionResult[ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY]
      : {};
    if (!currentFailedReturns[tabId]) return;
    delete currentFailedReturns[tabId];
    chrome.storage.session.set({ [ID_CARD_CHECK_FAILED_RETURNS_SESSION_KEY]: currentFailedReturns });
  });
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  const tabId = activeInfo && Number.isInteger(activeInfo.tabId) ? activeInfo.tabId : null;
  const sourceTabId = Number.isInteger(tabId) ? reestrDzWriteOffReviewSources.get(tabId) : null;
  const session = Number.isInteger(sourceTabId) ? reestrDzWriteOffReviewSessions.get(sourceTabId) : null;
  if (!session || session.status !== 'reviewing') return;
  if (tabId === session.requestTabId) session.currentDocumentIndex = -1;
  if (tabId === session.documentTabId) {
    session.currentDocumentIndex = Math.max(0, Number.parseInt(String(session.documentTabIndex), 10) || 0);
  }
  session.reviewTabId = tabId;
  session.updatedAt = Date.now();
  syncReestrDzWriteOffReviewTabs(session);
});

// --- ЭТАП 1: Слушаем ОТКРЫТИЕ формы (событие onCompleted) ---
// Срабатывает, когда успешно загрузилась страница с параметром ?edocid=...
chrome.webRequest.onCompleted.addListener((details) => {
    if (details.statusCode >= 200 && details.statusCode < 300) {
        try {
            const url = new URL(details.url);
            const edocids = getEdocIdFromUrl(url);
            // Убеждаемся, что edocids действительно есть в параметрах
            if (edocids.length > 0) {
                pendingEdocids[details.tabId] = edocids;
                addLog(`Анализ. Открытие формы. Запомнил edocids: ${JSON.stringify(edocids)} для вкл. ${details.tabId}`);
            }
        } catch(e) {
            addLog(`Анализ. Ошибка на этапе 1: ${e.message}`);
        }
    }
}, {
    urls: ["*://*/ovzid/actions/execution-analysis*"], // Фильтр только для URL с параметрами
    types: ["xmlhttprequest", "main_frame", "sub_frame"]
});


// --- ЭТАП 2: Слушаем СОХРАНЕНИЕ формы (событие onBeforeRedirect) ---
// Срабатывает, когда от URL без параметров происходит перенаправление.
chrome.webRequest.onBeforeRedirect.addListener((details) => {
    try {
        const url = new URL(details.url);
        // Убеждаемся, что это наш URL сохранения (без параметров)
        if (url.pathname.includes("/ovzid/actions/execution-analysis") && url.search === '') {
            addLog(`Анализ. Сохранение (редирект). Ищу edocid для вкл. ${details.tabId}`);
            const edocidToProcess = pendingEdocids[details.tabId];

            if (edocidToProcess) {
                // Запускаем основную логику счетчика
                processCounterLogic(edocidToProcess, details.tabId);
            } else {
                addLog(`Анализ. -> Для вкл. ${details.tabId} нет ожидающего edocid. Пропущено.`);
            }
        }
    } catch(e) {
        addLog(`Анализ. Ошибка на этапе 2: ${e.message}`);
    }
}, {
    urls: ["*://*/ovzid/actions/execution-analysis"] // Фильтр только для URL БЕЗ параметров
});

// Основная функция, которая проверяет дубликаты за день и увеличивает счетчик.
function processCounterLogic(edocids, tabId) { // Change parameter name
    addLog(`Анализ. -> Обработка edocids: ${JSON.stringify(edocids)}`); // Log array
    // Сразу удаляем из ожидания, чтобы избежать двойного срабатывания.
    delete pendingEdocids[tabId];

    const todayForHistory = new Date().toLocaleDateString('ru-RU');
    const todayForProcessed = new Date().toISOString().split('T')[0];

    dupSyncAddProcessedEdocids(todayForProcessed, todayForHistory, edocids, {
        reason: 'background-execution-analysis-counter'
    }).then((syncResult) => {
        if (!syncResult || syncResult.success === false) {
            addLog(`Анализ. -> ошибка синхронизации счетчика: ${syncResult && syncResult.error ? syncResult.error : 'SYNC_FAILED'}`);
            return;
        }

        const newlyProcessedCount = Number(syncResult.addedCount || 0);
        if (newlyProcessedCount === 0) {
            addLog(`Анализ. -> Все edocids уже были. Счетчик НЕ увеличен.`);
            return;
        }

        const newCount = Number(syncResult.value || 0);
        addLog(`Анализ. -> ДОБАВЛЕНО ${newlyProcessedCount}. Счетчик: ${newCount}.`);

        // Проверяем настройку перед отправкой уведомления
        chrome.storage.local.get('setting_notify_execution', (settings) => {
            if (settings.setting_notify_execution !== false) {
                createExtensionNotification({
                    type: 'basic',
                    iconUrl: 'icon.png',
                    title: 'Счетчик обновлен',
                    message: `Анализ исполнения засчитан! Сегодня: ${newCount} шт. (Новых: ${newlyProcessedCount})`
                });
            }
        });
    });
}

// --- Логика счетчика "Редактирование/Маркировка" ---



// Паттерны для URL, которые мы отслеживаем.
// 1. Все, что внутри /ovzid/actions/, кроме /markers_ovzid
// 2. Все, что внутри /ordz/
// 3. Добавлен updateWorkPlaceForm/manual для специфичного случая
const editingUrlPatterns = [
    /ovzid\/actions\/(?!markers_ovzid).*/,
    /ordz\/.*/,
    /ovzid\/updateWorkPlaceForm\/manual.*/
];

// Гибкая функция для извлечения ID документа из URL.
// Ищет любой ключ, начинающийся с "edoc" (без учета регистра) и возвращает его значение.
function getEdocIdFromUrl(url) {
    for (const [key, value] of url.searchParams.entries()) {
        if (key.toLowerCase().startsWith('edoc')) {
            return value.split(',').map(id => id.trim()).filter(id => id); // Split by comma, trim, and filter empty strings
        }
    }
    return []; // Return an empty array if no edocid is found
}


// ЭТАП 1: Слушаем открытие формы (GET-запрос с edocId)
// Это "взводит" механизм и решает, является ли действие новым.
chrome.webRequest.onCompleted.addListener((details) => {
    if (details.method !== "GET" || details.statusCode < 200 || details.statusCode >= 300) return;

    try {
        const url = new URL(details.url);
        const path = url.pathname;

        const isMatch = editingUrlPatterns.some(pattern => pattern.test(path));
        if (!isMatch) return;

        const edocids = getEdocIdFromUrl(url); // This now returns an array

        if (edocids.length > 0) { // Check if array is not empty
            chrome.storage.local.get(['approved_actions', 'blocked_actions', 'pending_actions'], (result) => {
                const approved = result.approved_actions || [];
                const blocked = result.blocked_actions || [];
                let pending = result.pending_actions || [];

                chrome.storage.session.get(['pendingEditingActions'], (sessionResult) => {
                    let currentPendingEditingActions = sessionResult.pendingEditingActions || {};
                    currentPendingEditingActions[details.tabId] = { id: edocids, path: path };
                    chrome.storage.session.set({ 'pendingEditingActions': currentPendingEditingActions }, () => {
                        addLog(`Редакт. Открытие. Запомнил: ${JSON.stringify(currentPendingEditingActions[details.tabId])} для вкл. ${details.tabId}`);
                    });
                });

                edocids.forEach(singleEdocid => { // Iterate over each edocid
                    if (blocked.includes(path)) {
                        addLog(`Редакт. Открытие. Путь ${path} заблокирован. Игнор для edocid ${singleEdocid}.`);
                        return; // Skip this edocid if path is blocked
                    }

                    if (!approved.includes(path)) { // Only if the path is not yet approved
                        addLog(`Редакт. Открытие (новое). Принудительный вызов модалки для '${path}' edocid ${singleEdocid}.`);
                        // Immediately trigger the modal in the content script
                        chrome.tabs.sendMessage(details.tabId, {
                            action: 'show_confirmation_modal_in_tab',
                            data: { path: path, edocid: singleEdocid }
                        });
                    }
                });
            });
        }
    } catch (e) {
        addLog(`Редакт. Ошибка на этапе 1 (GET): ${e.message}`);
    }
}, {
    urls: ["<all_urls>"],
    types: ["main_frame", "sub_frame", "xmlhttprequest"]
});


// ЭТАП 2: Слушаем сохранение (POST-запрос, который вызывает редирект)
// Это "спускает курок" и засчитывает действие, ЕСЛИ оно было утверждено.
chrome.webRequest.onBeforeRedirect.addListener((details) => {
    // Убедимся, что это успешный POST-запрос.
    if (details.method !== 'POST' || details.statusCode < 300 || details.statusCode >= 400) return;
    
    try {
        const postUrl = new URL(details.url);
        const path = postUrl.pathname;
        
        // Проверяем, что URL сохранения также соответствует паттернам.
        const isMatch = editingUrlPatterns.some(pattern => pattern.test(path));
        if (!isMatch) return;
        
        addLog(`Редакт. Сохранение (POST редирект в ${path}). Ищу действие для вкл. ${details.tabId}`);
        chrome.storage.session.get(['pendingEditingActions'], (sessionResult) => {
            const currentPendingEditingActions = sessionResult.pendingEditingActions || {};
            const actionToProcess = currentPendingEditingActions[details.tabId];

            if (actionToProcess) {
                processEditingCounterLogic(actionToProcess.id, actionToProcess.path, details.tabId);
            } else {
                addLog(`Редакт. -> Для вкл. ${details.tabId} нет ожидающего действия. Пропущено.`);
            }
        });
    } catch (e) {
        addLog(`Редакт. Ошибка на этапе 2 (POST): ${e.message}`);
    }
}, {
    urls: ["<all_urls>"] // Слушаем все и фильтруем внутри
});


// Упрощенная функция, которая срабатывает при сохранении.
// Основная логика по добавлению в "pending" уже отработала на этапе GET.
function processEditingCounterLogic(edocids, path, tabId) { // Change parameter name to edocids
    addLog(`Редакт. -> Сохранение для: path=${path}, edocids=${JSON.stringify(edocids)}`); // Log array

    chrome.storage.session.get(['pendingEditingActions'], (sessionResult) => {
        let currentPendingEditingActions = sessionResult.pendingEditingActions || {};
        if (currentPendingEditingActions[tabId]) {
            delete currentPendingEditingActions[tabId];
            chrome.storage.session.set({ 'pendingEditingActions': currentPendingEditingActions });
        }
    });

    chrome.storage.local.get(['approved_actions'], (result) => {
        const approved = result.approved_actions || [];

        if (approved.includes(path)) {
            addLog(`Редакт. -> Действие '${path}' утверждено. Засчитываем.`);
            edocids.forEach(singleEdocid => { // Iterate over edocids
                _incrementEditingCounter(singleEdocid, path); // Call for each single edocid
            });
        } else {
            addLog(`Редакт. -> Действие '${path}' еще не утверждено. Сохранение проигнорировано (ожидает подтверждения в UI).`);
        }
    });
}

// Старая логика, переименованная в "приватную" функцию
function _incrementEditingCounter(edocid, path) {
    addLog(`Редакт. -> Инкремент счетчика для: path=${path}, edocid=${edocid}`);

    const todayForHistory = new Date().toLocaleDateString('ru-RU');
    const todayForProcessed = new Date().toISOString().split('T')[0];

    dupSyncAddProcessedEditEdocid(todayForProcessed, todayForHistory, path, edocid, {
        reason: 'background-editing-counter'
    }).then((syncResult) => {
        if (!syncResult || syncResult.success === false) {
            addLog(`Редакт. -> ошибка синхронизации счетчика: ${syncResult && syncResult.error ? syncResult.error : 'SYNC_FAILED'}`);
            return;
        }

        if (!syncResult.added) {
            addLog(`Редакт. -> УЖЕ ЕСТЬ (${path} - ${edocid}). Счетчик НЕ увеличен.`);
            return;
        }

        chrome.storage.local.get(['action_tags'], (result) => {
            const tags = result.action_tags || {};
            const dayTotal = Number(syncResult.dayTotal || 0);
            const actionCount = Number(syncResult.actionCount || 0);
            const actionName = tags[path] || path;

            addLog(`Редакт. -> ДОБАВЛЕН. Общий счетчик: ${dayTotal}.`);
            chrome.runtime.sendMessage({ action: "updateEditingCounter" });

            // Проверяем настройку перед отправкой уведомления
            chrome.storage.local.get('setting_notify_editing', (settings) => {
                if (settings.setting_notify_editing !== false) {
                    createExtensionNotification({
                        type: 'basic',
                        iconUrl: 'icon.png',
                        title: 'Счетчик обновлен',
                        message: `Действие: ${actionName}\nВсего за день: ${dayTotal} (Новых для ${actionName}: ${actionCount})`
                    });
                }
            });
        });
    });
}


addLog("Background скрипт запущен.");

// === ЛОГИКА АВТО-ОБНОВЛЕНИЯ (RELOAD) ===
// Эта логика сработает, если файлы в папке расширения были обновлены (например, через Git или скрипт)
async function checkForLocalUpdate() {
    try {
        const manifest = chrome.runtime.getManifest();
        const currentVersion = manifest.version;

        // Читаем локальный файл version.json из папки расширения
        // Добавляем timestamp, чтобы браузер не брал файл из кэша
        const response = await fetch(chrome.runtime.getURL('version.json') + '?t=' + Date.now());
        const data = await response.json();
        const folderVersion = data.version;

        if (folderVersion !== currentVersion) {
            addLog(`[UPDATE] Обнаружена новая версия в папке: ${folderVersion}. Перезагрузка...`);
            // Даем немного времени логам записаться
            setTimeout(() => {
                chrome.runtime.reload();
            }, 1000);
        }
    } catch (e) {
        // Ошибка нормальна, если файла еще нет или он занят
    }
}

// Создаем будильник для проверки раз в 15 минут
chrome.alarms.create("CheckFolderUpdate", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "CheckFolderUpdate") checkForLocalUpdate();
});

// Проверяем один раз при запуске (с небольшой задержкой)
setTimeout(checkForLocalUpdate, 5000);
