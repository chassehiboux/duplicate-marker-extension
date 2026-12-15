const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const background = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
const content = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');
const catalog = fs.readFileSync(path.join(__dirname, '../department_containers_catalog.js'), 'utf8');
function section(text, start, end) { return text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start))); }

const registryHost = 'pyramid.vostok-electra.ru';
const registrySource = { id: 1, windowId: 2, url: `https://${registryHost}/ovzid/epgurequests` };
const registryDepartments = ['11', '12'].map(depid => ({
  depid, label: `Департамент ${depid}`,
  switchUrl: `https://${registryHost}/login/department/${depid}/ovzid/epgurequests`
}));
const registryScan = {
  baseHost: registryHost, checkDate: '03.11.2026', departments: registryDepartments,
  restoreDepid: '11', restoreUrl: registryDepartments[0].switchUrl
};

function registryWorker({ firefox = false, enabled = true, loggedOut = '', needsSwitch = '', containerUnavailable = false } = {}) {
  const calls = [];
  const tabs = new Map();
  const urls = new Map();
  const create = async (properties, depid) => {
    const id = tabs.size + 10;
    tabs.set(id, depid === needsSwitch ? 'wrong-department' : depid);
    urls.set(id, properties.url);
    calls.push(['create', id, depid, properties.active]);
    return { id };
  };
  const context = vm.createContext({
    URL,
    DEPARTMENT_CONTAINER_ICON: 'briefcase',
    DupDepartmentChromium: firefox ? undefined : {
      usesDepartmentContainers: async (id, url) => id === registrySource.id && url === registrySource.url && enabled,
      createDepartmentTab: (properties, depid, beforeNavigate, directUrl) => create({ ...properties, url: directUrl }, depid)
    },
    isDepartmentContainerSupported: () => firefox,
    chromeStorageGetAsync: async () => ({ setting_department_containers: enabled }),
    ensureDepartmentContainer: async ({ depid }) => {
      if (containerUnavailable) throw new Error('Временный отказ');
      return { cookieStoreId: `firefox-container-${depid}` };
    },
    createTabAsync: properties => create(properties, properties.cookieStoreId?.split('-').at(-1)),
    sendTabMessageAsync: async () => {},
    waitForTabCompleteAsync: async id => ({ status: 'complete', url: urls.get(id) }),
    verifyEpguRegistryDepartmentInTab: async (id, depid) => tabs.get(id) === depid && depid !== loggedOut,
    navigateEpguRegistryWorkerTab: async (id, url, depid) => {
      tabs.set(id, depid);
      calls.push(['navigate', id, depid, url]);
    },
    collectEpguRegistryRowsInTab: async id => {
      calls.push(['collect', id, tabs.get(id)]);
      return [{ registryId: '23', statusName: 'Проведен' }];
    },
    conductEpguRegistryInTab: async id => {
      calls.push(['conduct', id, tabs.get(id)]);
      return { registryId: '23' };
    },
    removeTabAsync: async id => calls.push(['close', id]),
    updateTabAsync: async (id, props) => {
      if (props.url) {
        urls.set(id, props.url);
        const depid = new URL(props.url).pathname.split('/')[3];
        tabs.set(id, depid);
        calls.push(['switch', id, depid]);
      } else calls.push(['activate', id, props.active]);
    }
  });
  vm.runInContext(catalog, context);
  vm.runInContext(section(background, 'function normalizeDepartmentContainerTarget(', 'async function getDepartmentContainerMap('), context);
  vm.runInContext(section(background, 'async function usesDepartmentTaskContainers(', 'function executeScriptInTabAsync('), context);
  return { context, calls, urls };
}

test('Firefox checks a new department and a department linked from another base', async () => {
  const { context } = registryWorker({ firefox: true });
  const departments = ['94', '89', '999'].map(depid => ({
    depid, label: `Департамент ${depid}`,
    switchUrl: `https://${registryHost}/login/department/${depid}/ovzid/epgurequests`
  }));
  const result = await context.runEpguRegistryScan(registrySource, { ...registryScan, departments });
  assert.deepEqual(Array.from(result.rows, row => row.depid), ['94', '89', '999']);
  const main = context.normalizeDepartmentContainerTarget({ depid: '89', url: departments[1].switchUrl });
  const kurgan = context.normalizeDepartmentContainerTarget({
    depid: '89', url: departments[1].switchUrl.replace(registryHost, 'kgn.' + registryHost)
  });
  assert.notEqual(main.containerKey, kurgan.containerKey);
});

test('Firefox opens a user transition in the default cookie store if its container fails', async () => {
  const { context, calls } = registryWorker({ firefox: true, containerUnavailable: true });
  const source = { ...registrySource, cookieStoreId: 'firefox-container-11' };
  await context.createDepartmentTaskTab(source, registryDepartments[1].switchUrl, '12', async id => {
    calls.push(['set destination state', id]);
  });
  assert.deepEqual(calls, [
    ['create', 10, 'default', false], ['set destination state', 10],
    ['switch', 10, '12'], ['activate', 10, true]
  ]);
});

for (const firefox of [false, true]) {
  test(`scans separate ${firefox ? 'Firefox' : 'Chromium'} department sessions`, async () => {
    const { context, calls, urls } = registryWorker({ firefox });
    const result = await context.runEpguRegistryScan(registrySource, registryScan);
    assert.deepEqual(Array.from(result.rows, row => row.depid), ['11', '12']);
    assert.deepEqual([...urls.values()], Array(2).fill(`https://${registryHost}/ovzid/fsspreestr`));
    assert.deepEqual(calls, [
      ['create', 10, '11', false], ['collect', 10, '11'], ['close', 10],
      ['create', 11, '12', false], ['collect', 11, '12'], ['close', 11],
      ['activate', 1, true]
    ]);
  });
}

test('rejects a partial scan when a department session requires login', async () => {
  const { context, calls } = registryWorker({ loggedOut: '12' });
  await assert.rejects(() => context.runEpguRegistryScan(registrySource, registryScan), /Департамент 12.*войдите/);
  assert.deepEqual(calls.slice(-4), [['create', 11, '12', false], ['switch', 11, '12'], ['close', 11], ['activate', 1, true]]);
});

test('explicitly switches the container only when its registry page opens in another department', async () => {
  const { context, calls } = registryWorker({ needsSwitch: '12' });
  const result = await context.runEpguRegistryScan(registrySource, registryScan);
  assert.deepEqual(Array.from(result.rows, row => row.depid), ['11', '12']);
  assert.deepEqual(calls.filter(([kind]) => kind === 'switch'), [['switch', 11, '12']]);
});

test('conducts and reads the result in the target container without switching back', async () => {
  const { context, calls } = registryWorker();
  const result = await context.runEpguRegistryConduct(registrySource, {
    ...registryScan, targetUrl: registryDepartments[1].switchUrl.replace('epgurequests', 'fsspreestr'),
    targetDepid: '12', targetDepartment: registryDepartments[1].label, registryId: '23'
  });
  assert.equal(result.statusName, 'Проведен');
  assert.deepEqual(calls, [
    ['create', 10, '12', false], ['conduct', 10, '12'], ['collect', 10, '12'],
    ['close', 10], ['activate', 1, true]
  ]);
});

test('restores the original department after scanning a shared session', async () => {
  const { context, calls } = registryWorker({ enabled: false });
  await context.runEpguRegistryScan(registrySource, registryScan);
  assert.deepEqual(calls.filter(([kind]) => kind === 'navigate').map(([, id, depid]) => [id, depid]),
    [[10, '11'], [10, '12'], [10, '11']]);
  assert.deepEqual(calls.filter(([kind]) => kind === 'navigate').map(([, , , url]) => new URL(url).pathname),
    ['/login/department/11/ovzid/fsspreestr', '/login/department/12/ovzid/fsspreestr', '/login/department/11/ovzid/epgurequests']);
});

test('Chromium assigns the target container before the first site navigation', async () => {
  const calls = [];
  const positions = [];
  const strip = [];
  const assigned = new Map();
  const containers = new Map();
  const session = {};
  const listener = { addListener() {} };
  const updatedListeners = new Set();
  const tabEvents = (listeners = new Set()) => ({
    addListener: callback => listeners.add(callback),
    removeListener: callback => listeners.delete(callback)
  });
  const destinations = new Map();
  const signInCalls = [];
  const closedTabs = [];
  const publishComplete = (id, url) => {
    destinations.set(id, url);
    for (const callback of updatedListeners) callback(id, { status: 'complete' }, { url });
  };
  let onMessage;
  let settings;
  let containerError;
  let currentUrl;
  let newTabId = 8;
  const chromium = vm.createContext({
    URL,
    setTimeout,
    clearTimeout,
    DupDepartmentSessionEngine: {
      ensureContainer: async name => {
        if (containerError) throw containerError;
        calls.push(name);
        return { id: 'target' };
      },
      assignTab: async (id, container) => calls.push(['assign', id, container]),
      getTabContainer: async id => assigned.get(id),
      listTabs: async () => Array.from(assigned, ([tabId, containerId]) => ({ tabId, containerId })),
      listContainers: async () => Array.from(containers, ([id, name]) => ({ id, name })),
      waitForGroups: async () => {},
      prepareNavigation: async url => calls.push(['prepare', url])
    },
    chrome: {
      runtime: { getURL: path => `chrome-extension://test/${path}`,
        onMessage: { addListener: callback => { onMessage = callback; } }, onStartup: listener, onInstalled: listener },
      alarms: { onAlarm: listener },
      webRequest: { onErrorOccurred: listener, onBeforeRequest: listener },
      webNavigation: { onErrorOccurred: tabEvents() },
      scripting: { executeScript: async ({ target, args }) => {
        signInCalls.push({ tabId: target.tabId, args });
        publishComplete(target.tabId, 'https://pyramid.vostok-electra.ru/ovzid/status/all');
        return [{ result: true }];
      } },
      storage: { onChanged: listener, local: { get: async key => ({ [key]: settings }) }, session: {
        get: async key => Array.isArray(key)
          ? Object.fromEntries(key.filter(name => session[name]).map(name => [name, session[name]]))
          : { [key]: session[key] },
        set: async patch => { Object.assign(session, patch); },
        remove: async key => { delete session[key]; }
      } },
      declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => calls.push('allow') },
      tabGroups: { move: async (id, { index }) => positions.push({ group: id, index }) },
      tabs: {
        onRemoved: tabEvents(),
        onUpdated: tabEvents(updatedListeners),
        query: async ({ pinned }) => strip.filter(tab => tab.pinned === pinned),
        create: async props => { calls.push(['create', props.url]); return { id: newTabId }; },
        move: async (id, { index }) => positions.push({ id, index }),
        get: async id => ({ url: id === 8 ? currentUrl : destinations.get(id) }),
        remove: async id => { closedTabs.push(id); },
        update: async (id, props) => {
          if (props.url && id === 8) currentUrl = props.url;
          if (props.url && id !== 8) {
            const landedUrl = props.url.includes('/department/47/')
              ? 'https://pyramid.vostok-electra.ru/login/pyrsso' : props.url;
            publishComplete(id, landedUrl);
          }
          calls.push(['navigate', id, props.url]);
        }
      }
    }
  });
  for (const file of ['department_containers_catalog.js', 'DepartmentContainers/engine_scope.js', 'department_containers_chromium.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), chromium);
  }
  const url = registryDepartments[1].switchUrl;
  await assert.rejects(() => chromium.DupDepartmentChromium.createDepartmentTab({ url, active: false }, '11'));
  assert.deepEqual(calls, []);
  await chromium.DupDepartmentChromium.createDepartmentTab({ url, active: false }, '12');
  assert.deepEqual(calls, [
    ['create', 'about:blank'], 'Пирамида / 12', ['assign', 8, 'target'],
    ['prepare', url], 'allow', ['navigate', 8, url]
  ]);
  calls.length = 0;
  await chromium.DupDepartmentChromium.createDepartmentTab({ url, active: true }, '12',
    async id => calls.push(['set destination state', id]));
  assert.deepEqual(calls, [
    ['create', 'about:blank'], ['set destination state', 8],
    'Пирамида / 12', ['assign', 8, 'target'], ['prepare', url], 'allow',
    ['navigate', 8, url], ['navigate', 8, undefined]
  ]);

  calls.length = 0;
  const entry = 'chrome-extension://test/department_container_entry.html';
  const source = 'https://81.pyramid.vostok-electra.ru/ovzid/status/all';
  const entryMessage = (page, params) => new Promise(resolve => {
    currentUrl = page;
    const sender = { url: page, tab: { id: 8, windowId: 1, groupId: -1 }, frameId: 0 };
    assert.equal(onMessage({ action: 'DEPARTMENT_CONTAINER_ENTRY', ...params }, sender, resolve), true);
  });
  const choose = (params = {}, original = source) => entryMessage(entry + '#' + original, params);
  const loadingUrl = entry + '?loading=1';
  const loadDepartment = (params = {}) => entryMessage(loadingUrl, params);
  const testHost = 'pyrtest.vostok-electra.ru';
  const overview = await choose();
  assert.equal(overview.success, true);
  assert.equal(overview.bases.map(({ title }) => title).join(', '), 'Курган, Основная, ЮРИЦ, ЧЭС, НЭСКО, Тестовая');
  const testOptions = overview.bases.at(-1).options;
  assert.equal(testOptions.length, 32);
  assert.ok(testOptions.every(({ id }) => overview.bases[1].options.some(option => option.id === id)));
  assert.equal((await choose({ host: testHost, depid: '39' })).success, false);
  assert.deepEqual(calls, []);
  const newDepartment = `https://${registryHost}/login/department/999/ovzid/status/all`;
  const discovered = await new Promise(resolve => onMessage({
    action: 'DEPARTMENT_CONTAINER_UPDATE_MENU', targets: [{ url: newDepartment, depid: '999', title: 'Новый департамент' }]
  }, { url, tab: { id: 8 }, frameId: 0 }, resolve));
  assert.equal(discovered.success, true);
  assert.ok((await choose()).bases[1].options.some(({ id, title }) => id === '999' && title === 'Новый департамент'));
  await chromium.DupDepartmentChromium.createDepartmentTab({ url: newDepartment, active: false }, '999');
  assert.ok(calls.includes('Пирамида Основная / 999'));
  calls.length = 0;
  assert.equal(chromium.DupDepartmentChromium.getEntryPageUrl(source), entry + '#' + source);
  await choose({ host: testHost, depid: '12' });
  assert.equal(calls[0], 'Пирамида Тестовая / 12');
  assert.deepEqual(calls.at(-1), ['navigate', 8, `https://${testHost}/ovzid/status/all`]);
  calls.length = 0;
  await choose({ host: overview.host, depid: '81' }, `https://${overview.host}/`);
  assert.deepEqual(calls.at(-1), ['navigate', 8, source]);
  const search = `https://${testHost}/bus/globalsearch`;
  await choose({ host: testHost, depid: '12' }, search);
  assert.deepEqual(calls.at(-1), ['navigate', 8, search]);
  const explicit = `https://${testHost}/login/department/6/ovzid/status/all`;
  calls.length = 0;
  assert.equal((await choose({}, explicit)).success, true);
  assert.equal(calls[0], 'Пирамида Тестовая / 6');
  assert.deepEqual(calls.at(-1), ['navigate', 8, explicit]);
  calls.length = 0;
  const opened = await chromium.DupDepartmentChromium.openFromPage({ depid: '6', url: explicit }, {
    url: `https://${testHost}/`,
    tab: { id: 8, windowId: 1 },
    frameId: 0
  });
  assert.equal(opened.success, true);
  assert.deepEqual(calls, [['create', 'about:blank'], ['navigate', 8, loadingUrl]]);
  const loading = await loadDepartment();
  assert.equal(loading.base, 'Тестовая');
  assert.match(loading.title, /Ноябрьск/);
  containerError = new Error('Контейнер временно недоступен');
  assert.equal((await loadDepartment({ start: true })).success, true);
  assert.equal(currentUrl, explicit);
  assert.equal(session['departmentContainerTab:8'].fallback, true);
  containerError = null;
  await chromium.DupDepartmentChromium.openFromPage({ depid: '6', url: explicit }, {
    url: `https://${testHost}/`, tab: { id: 8, windowId: 1 }, frameId: 0
  });
  assert.equal((await loadDepartment({ start: true })).success, true);
  assert.ok(calls.includes('Пирамида Тестовая / 6'));
  assert.deepEqual(calls.at(-1), ['navigate', 8, explicit]);
  assert.equal((await loadDepartment()).success, false);
  settings = { departments: { value: { order: ['47', '12'], hidden: ['11'] } } };
  const updated = await choose();
  assert.deepEqual(Array.from(updated.bases[1].options.slice(0, 2), ({ id }) => id), ['47', '12']);
  assert.equal(updated.bases[1].options.some(({ id }) => id === '11'), false);
  assert.equal(updated.bases.at(-1).options.some(({ id }) => id === '47' || id === '11'), false);
  assert.equal((await choose({ host: registryHost, depid: '11' })).success, false);

  const kurganHost = 'kgn.pyramid.vostok-electra.ru';
  const open = async (host, depid) => {
    await chromium.DupDepartmentChromium.openFromPage({
      depid, url: `https://${host}/login/department/${depid}/ovzid/status/all`
    }, { url, tab: { id: 10, windowId: 1 }, frameId: 0 });
    if (host === registryHost) {
      newTabId = 108;
      strip.at(-1).id = newTabId;
    }
    try {
      assert.equal((await loadDepartment({ start: true })).success, true);
    } finally {
      newTabId = 8;
      strip.at(-1).id = 8;
    }
  };
  strip.push(
    { id: 1, index: 0, groupId: -1, pinned: true },
    { id: 10, index: 1, groupId: -1, pinned: false },
    { id: 11, index: 2, groupId: -1, pinned: false },
    { id: 12, index: 3, groupId: 5, pinned: false },
    { id: 8, index: 4, groupId: 8, pinned: false }
  );
  assigned.set(10, 'main');
  assigned.set(12, 'ches-group');
  containers.set('main', 'Пирамида / 12');
  containers.set('ches-group', 'Пирамида / 81');
  await open(kurganHost, '40');
  assert.deepEqual(positions.at(-1), { group: 8, index: 1 });
  calls.length = 0;
  await open(registryHost, '47');
  assert.deepEqual(positions.at(-1), { group: 8, index: 1 });
  assert.equal(calls.filter(call => Array.isArray(call) && call[0] === 'create').length, 2);
  const loaderAssignment = calls.findIndex(call => Array.isArray(call) && call[0] === 'assign' && call[1] === 8);
  const backgroundCreation = calls.findLastIndex(call => Array.isArray(call) && call[0] === 'create');
  assert.ok(loaderAssignment >= 0 && loaderAssignment < backgroundCreation);
  assert.deepEqual(Array.from(signInCalls[0].args), [
    'https://pyramid.vostok-electra.ru/login/pyrsso', '/login/pyrsso/redirect'
  ]);
  assert.equal(signInCalls[0].tabId, 108);
  assert.deepEqual(closedTabs, [8]);
  await open(registryHost, '12');
  assert.deepEqual(positions.at(-1), { group: 8, index: 3 });
  const moves = positions.length;
  await open(testHost, '12');
  assert.equal(positions.length, moves);
  strip.at(-1).groupId = -1;
  await choose({ host: kurganHost, depid: '40' });
  assert.deepEqual(positions.at(-1), { id: 8, index: 1 });
});

test('a container tab retries a timed-out GET once per failure and stops on a new navigation', async () => {
  const url = `https://${registryHost}/ovzid/status/all`;
  const stored = {};
  const alarms = new Map();
  const handlers = {};
  const event = name => ({ addListener(fn) { (handlers[name] ||= []).push(fn); } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const fire = async (name, data) => {
    handlers[name].forEach(handler => handler(data));
    await flush();
  };
  let tab = { url, status: 'complete' }, reloaded = 0;
  const chrome = {
    runtime: { getURL: name => `chrome-extension://test/${name}`, onMessage: event('message'),
      onStartup: event('startup'), onInstalled: event('installed') },
    storage: {
      local: { get: async () => ({}) }, onChanged: event('changed'), session: {
        get: async key => ({ [key]: stored[key] }),
        set: async items => Object.assign(stored, items),
        remove: async key => { delete stored[key]; }
      }
    },
    alarms: { onAlarm: event('alarm'), create: async (name, value) => alarms.set(name, value),
      clear: async name => alarms.delete(name) },
    webRequest: { onErrorOccurred: event('error'), onBeforeRequest: event('before') },
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    tabs: { onRemoved: event('removed'), get: async () => tab, reload: async () => { reloaded++; } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../department_containers_chromium.js'), 'utf8'), {
    chrome, URL,
    DupDepartmentCatalog: { bases: { [registryHost]: 'Основная' }, departments: {}, visibleOrder: [] },
    DupDepartmentEngineScope: { hosts: [registryHost], matches: [`https://${registryHost}/*`],
      accepts: value => new URL(value).hostname === registryHost },
    DupDepartmentSessionEngine: { getTabContainer: async id => id === 8 ? 'target' : null,
      prepareNavigation: async () => {} }
  });
  const failure = { tabId: 8, method: 'GET', url, error: 'net::ERR_TIMED_OUT' };
  const name = 'departmentNetworkRetry:8';
  await fire('error', { ...failure, method: 'POST' });
  await fire('error', { ...failure, error: 'net::ERR_CERT_DATE_INVALID' });
  await fire('error', { ...failure, tabId: 7 });
  stored['departmentContainerTab:8'] = { internal: true, host: registryHost };
  await fire('error', failure);
  assert.equal(alarms.size, 0);
  delete stored['departmentContainerTab:8'];
  await fire('error', failure);
  assert.equal(alarms.get(name).delayInMinutes, 0.5);
  alarms.delete(name);
  await fire('alarm', { name });
  assert.equal(reloaded, 1);
  assert.equal(stored[name], undefined);
  await fire('error', failure);
  await fire('before', { tabId: 8 });
  assert.equal(alarms.size, 0);
  await fire('alarm', { name });
  assert.equal(reloaded, 1);
  await fire('error', failure);
  tab = { ...tab, url: `https://${registryHost}/other` };
  alarms.delete(name);
  await fire('alarm', { name });
  assert.equal(reloaded, 1);
  await fire('error', failure);
  await fire('removed', 8);
  assert.equal(alarms.size, 0);
  assert.equal(stored[name], undefined);
});

function epguReopenContext(enabled) {
  const pending = new Map();
  const sender = (id, host) => ({ tab: { id }, frameId: 0, url: `https://${host}/ovzid/epgurequests` });
  const context = vm.createContext({
    URL,
    usesDepartmentTaskContainers: async () => enabled,
    createDepartmentTaskTab: async (source, url, depid, beforeNavigate) => {
      await beforeNavigate(9);
      assert.equal(pending.get('epguSummaryReopen:9').depid, '12');
      return { id: 9 };
    },
    idCardCheckTabSessionStorage: async (operation, arg) => {
      if (operation === 'get') return { [arg]: pending.get(arg) };
      if (operation === 'remove') pending.delete(arg);
      if (operation === 'set') Object.entries(arg).forEach(([key, value]) => pending.set(key, value));
    }
  });
  vm.runInContext(catalog, context);
  vm.runInContext(section(background, 'const epguSummaryReopenKey', 'async function waitForEpguDepartmentWorker('), context);
  return { context, sender, pending };
}

test('only the destination tab at the expected host and department consumes a summary request', async () => {
  const { context, sender } = epguReopenContext(true);
  const from = sender(1, 'kgn.pyramid.vostok-electra.ru');
  const target = sender(9, registryHost);
  const result = await context.prepareEpguSummaryReopen(from, {
    url: registryDepartments[1].switchUrl, depid: '12', selectedDateKey: '03-11-2026'
  });
  assert.equal(result.tabId, 9);
  assert.equal(await context.readEpguSummaryReopen(sender(8, registryHost), '12'), null);
  assert.equal(await context.readEpguSummaryReopen(sender(9, 'kgn.pyramid.vostok-electra.ru'), '12'), null);
  assert.equal(await context.readEpguSummaryReopen(target, '11'), null);
  assert.equal((await context.readEpguSummaryReopen(target)).depid, '12');
  const claims = await Promise.all([context.readEpguSummaryReopen(target, '12'), context.readEpguSummaryReopen(target, '12')]);
  assert.equal(claims[0].selectedDateKey, '03-11-2026');
  assert.equal(claims[1], null);
});

test('reload and shared-session navigation reserve the source tab and retain the actual department', async () => {
  const { context, sender, pending } = epguReopenContext(false);
  const from = sender(2, 'kgn.pyramid.vostok-electra.ru');
  const result = await context.prepareEpguSummaryReopen(from, {
    url: registryDepartments[1].switchUrl, depid: '12', selectedDateKey: '03-11-2026'
  });
  assert.equal(result.tabId, 2);
  assert.equal(result.navigateInPlace, true);
  const target = sender(2, registryHost);
  assert.ok(await context.readEpguSummaryReopen(target, '12'));
  await context.prepareEpguSummaryReopen(target, { depid: '11', selectedDateKey: '03-11-2026' });
  assert.equal(await context.readEpguSummaryReopen(target, '12'), null);
  assert.equal((await context.readEpguSummaryReopen(target, '11')).depid, '11');
  await context.prepareEpguSummaryReopen(target, { depid: '11', selectedDateKey: '03-11-2026' });
  pending.get('epguSummaryReopen:2').expiresAt = Date.now() - 1;
  assert.equal(await context.readEpguSummaryReopen(target, '11'), null);
  assert.equal(pending.size, 0);
});

test('conducts only the registry found by ID and waits for its own confirmation frame', async () => {
  class Element {
    getClientRects() { return [1]; }
  }
  class Input extends Element {}
  const filter = new Input();
  const checkbox = new Input();
  checkbox.click = () => {
    assert.equal(grid.grid.hDiv.loading, false);
    assert.equal(searchCompleted, true);
    checkbox.checked = true;
  };
  const values = { Id: '23593', FileName: 'registry.xml', TypeName: 'Тип', StatusName: 'Ошибка проведения' };
  const row = new Element();
  row.querySelector = selector => selector.startsWith('input') ? checkbox
    : { textContent: values[selector.match(/list_(\w+)/)[1]] };
  const grid = { grid: { hDiv: { loading: false } } };
  const inputEvents = [];
  let searchCompleted = false;
  let onSearchComplete;
  filter.focus = () => {};
  filter.dispatchEvent = (event) => {
    inputEvents.push(event.type);
    if (event.type !== 'keypress') return;
    assert.equal(filter.value, '23593');
    assert.equal(event.key, 'Enter');
    assert.equal(event.which, 13);
    grid.grid.hDiv.loading = true;
  };
  class PageEvent {
    constructor(type, options) { Object.assign(this, options, { type }); }
  }
  const origin = 'https://example.test';
  const processUrl = id => `${origin}/ovzid/fsspreestr/process?Id=${id}`;
  let opened = false;
  let closed = false;
  let confirms = 0;
  let framePolls = 0;
  const confirmButton = { textContent: 'Провести реестр', click: () => { confirms++; } };
  const frameDocument = {
    URL: processUrl('23593'), readyState: 'complete', body: {},
    querySelector: () => confirmButton,
    querySelectorAll: () => confirms ? [{ textContent: 'Реестр 23593 - Реестр проведён' }] : []
  };
  const wrongFrame = { src: processUrl('23597'), get contentDocument() { assert.fail('wrong registry frame'); } };
  const targetFrame = { src: processUrl('23593'), get contentDocument() {
    framePolls++;
    return framePolls === 1 ? { URL: 'about:blank' } : frameDocument;
  } };
  const closeButton = new Element();
  closeButton.textContent = 'Закрыть';
  closeButton.click = () => { closed = true; };
  const dialog = new Element();
  dialog.querySelectorAll = selector => selector.startsWith('iframe')
    ? [wrongFrame, targetFrame]
    : [closeButton];
  const toolbar = new Element();
  toolbar.textContent = 'Проведение реестра';
  toolbar.click = () => { opened = true; };
  const context = vm.createContext({
    URL, Event: PageEvent, KeyboardEvent: PageEvent,
    setTimeout: callback => {
      if (grid.grid.hDiv.loading) {
        if (searchCompleted) {
          grid.grid.hDiv.loading = false;
        } else {
          searchCompleted = true;
          onSearchComplete();
        }
      }
      callback();
    },
    HTMLElement: Element, HTMLInputElement: Input, HTMLButtonElement: Element,
    window: {
      location: { hostname: 'example.test', origin, href: origin + '/ovzid/fsspreestr' },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      jQuery: () => ({
        on(event, handler) {
          assert.equal(event, 'jqGridLoadComplete.epguRegistryConduct');
          onSearchComplete = handler;
        },
        off(event, handler) {
          assert.equal(event, 'jqGridLoadComplete.epguRegistryConduct');
          assert.equal(onSearchComplete, handler);
          onSearchComplete = undefined;
        }
      })
    },
    document: {
      getElementById: () => grid,
      querySelector: () => filter,
      querySelectorAll(selector) {
        if (selector.includes(':checked')) return checkbox.checked ? [checkbox] : [];
        if (selector.startsWith('#list')) return [row];
        if (selector.startsWith('button')) return [toolbar];
        return opened ? [dialog] : [];
      }
    },
    executeScriptInTabAsync: async (_id, fn, args) => fn(...args)
  });
  vm.runInContext(section(background, 'async function conductEpguRegistryInTab(', 'async function collectEpguRegistryRowsInTab('), context);
  const result = await context.conductEpguRegistryInTab(1, {
    baseHost: 'example.test', registryId: '23593', fileName: 'registry.xml',
    typeName: 'Тип', expectedStatusNames: ['Ошибка проведения']
  });
  assert.equal(result.registryId, '23593');
  assert.deepEqual(inputEvents, ['input', 'change', 'keydown', 'keypress', 'keyup']);
  assert.equal(onSearchComplete, undefined);
  assert.equal(confirms, 1);
  assert.equal(closed, true);
});

async function scan(reply, cache, progress) {
  const context = vm.createContext({ URL, window: { location: { hostname: 'example.test', origin: 'https://example.test' } },
    fetch: async (url) => { const data = await reply(new URL(url)); return { ok: true, text: async () => JSON.stringify(data), json: async () => data }; },
    executeScriptInTabAsync: async (_id, fn, args) => fn(...args) });
  vm.runInContext(section(background, 'async function collectEpguRegistryRowsInTab(', 'async function verifyEpguRegistryDepartmentInTab('), context);
  return context.collectEpguRegistryRowsInTab(1, { baseHost: 'example.test', checkDate: '03-11-2026' }, cache, progress);
}
test('reuses detail result across departments but reads each department list and reports progress', async () => {
  let lists = 0, details = 0;
  const reply = url => {
    if (url.pathname.endsWith('/data')) { lists++; return list(); }
    details++;
    return { total: 1, records: 1, rows: [{ cell: { StatusName: 'Неизвестно' } }] };
  };
  const cache = new Map(), progress = [];
  await scan(reply, cache);
  const rows = await scan(reply, cache, async counts => progress.push(counts));
  assert.equal(lists, 2);
  assert.equal(details, 1);
  assert.equal(rows[0].hasUnknown, true);
  assert.deepEqual(progress.map(p => [p.registryCurrent, p.registryTotal, p.registryReused]), [[0, 1, 0], [1, 1, 1]]);
  await scan(reply);
  assert.equal(details, 2, 'new scan must read fresh details');
});
function list() { return { total: 1, records: 1, rows: [{ cell: { Id: 1, CreateDate: '03-11-2026', StatusName: 'Проведен' } }] }; }
test('limits parallel readers to four and shares simultaneous duplicate IDs', async () => {
  let active = 0, peak = 0, calls = 0;
  const counts = [];
  await scan(async url => {
    if (url.pathname.endsWith('/data')) return { total: 1, records: 7,
      rows: [1, 1, 2, 3, 4, 5, 6].map(Id => ({ cell: { Id, CreateDate: '03-11-2026' } })) };
    assert.equal(url.searchParams.get('rows'), '2000');
    calls++; active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return { total: 0, records: 0, rows: [] };
  }, new Map(), async p => counts.push(p.registryCurrent));
  assert.ok(peak > 1 && peak <= 4);
  assert.equal(calls, 6);
  assert.deepEqual(counts, [0, 1, 2, 3, 4, 5, 6, 7]);
});
test('reads later detail pages and normalizes both problem statuses', async () => {
  const rows = await scan(url => url.pathname.endsWith('/data') ? list() : {
    total: 2, records: 2, rows: [{ cell: { StatusName: url.searchParams.get('page') === '1' ? ' Неизвестно ' : 'Поиск дела произведён' } }]
  });
  assert.equal(rows[0].hasUnknown, true);
  assert.equal(rows[0].hasCaseSearch, true);
  assert.equal(rows[0].statusName, 'Проведен');
});
test('recognizes unknown detail status surrounded by dashes in a conducted registry', async () => {
  for (const status of ['-неизвестно-', '— Неизвестно —', '− Неизвестно −']) {
    const rows = await scan(url => url.pathname.endsWith('/data') ? list() : {
      total: 1, records: 1, rows: [{ cell: { StatusName: status } }]
    });
    assert.equal(rows[0].statusName, 'Проведен');
    assert.equal(rows[0].hasUnknown, true, status);
    assert.equal(context.resolveEpguRegistrySummaryMeta(rows, true).color, 'yellow');
  }
});
test('rejects partial detail results and malformed responses', async () => {
  await assert.rejects(scan(url => url.pathname.endsWith('/data') ? list() : { total: 1, records: 2, rows: [] }), /INCOMPLETE_DETAIL_ROWS/);
  await assert.rejects(scan(url => url.pathname.endsWith('/data') ? list() : {}), /INVALID_DETAIL_DATA/);
  await assert.rejects(scan(() => ({ total: 1, records: 2, rows: [] })), /INCOMPLETE_REGISTRY_ROWS/);
});
test('accepts empty registries', async () => {
  const rows = await scan(url => url.pathname.endsWith('/data') ? list() : { total: 0, records: 0, rows: [] });
  assert.equal(rows[0].hasUnknown, false);
});
const context = vm.createContext({ EPGU_REQUESTS_COLOR_RED: 'red', EPGU_REQUESTS_COLOR_YELLOW: 'yellow', EPGU_REQUESTS_COLOR_GREEN: 'green',
  normalizeEpguRegistryStatusKey: value => String(value).toLowerCase() });
vm.runInContext(section(content, '  function resolveEpguRegistrySummaryMeta(', '  function formatEpguRegistryCount(') +
  section(content, '  function isPositiveEpguRegistryStatusName(', '  function hasEpguRegistryRowCount(') +
  section(content, '  function getEpguRegistryDepartmentsForRecheck(', '  function mergeEpguRegistryScanRows('), context);
test('red wins over unknown, yellow for unknown alone, green for clean registries', () => {
  const resolve = rows => context.resolveEpguRegistrySummaryMeta(rows, true);
  assert.equal(resolve([{ statusNames: ['Проведен'], hasUnknown: true }]).color, 'yellow');
  assert.equal(resolve([{ statusNames: ['Проведен'], hasUnknown: true, hasCaseSearch: true }]).color, 'red');
  assert.equal(resolve([{ statusNames: ['Проведен'] }]).color, 'green');
});
test('always rechecks previously positive departments', () => {
  const departments = [{ depid: '1' }, { depid: '2' }];
  assert.deepEqual(Array.from(context.getEpguRegistryDepartmentsForRecheck({ departments })), departments);
});

test('shows Vostok registries without requests only in Kurgan and YURIC', () => {
  const summaryContext = vm.createContext({});
  vm.runInContext(
    section(content, '  const EPGU_REQUESTS_DATABASES =', '  const EPGU_REQUESTS_FORM_PATH_PART =') +
    section(content, '  function normalizeEpguRequestsCellText(', '  function normalizeEpguComparisonKey(') +
    section(content, '  const EPGU_REGISTRY_CLAIMANT_ALIASES =', '  function createEmptyEpguRegistryCheckCache(') +
    section(content, '  function getEpguClaimantRegistries(', '  function resolveEpguRegistrySummaryMeta(') +
    section(content, '  function getEpguSummaryDisplayItems(', '  function normalizeEpguRetryExcludedClaimants(') +
    'globalThis.databases = EPGU_REQUESTS_DATABASES;',
    summaryContext
  );
  const requests = [];
  const registry = { registryId: '123', claimantKeys: ['Восток'] };
  const cache = { registries: [registry] };
  for (const database of summaryContext.databases) {
    const items = summaryContext.getEpguSummaryDisplayItems(requests, database);
    if (database.depid === '66') {
      assert.equal(items.length, 0);
      continue;
    }
    assert.equal(items.length, 1);
    assert.equal(items[0].claimantKey, 'Восток');
    assert.equal(items[0].count, 0);
    assert.equal(summaryContext.collectEpguRetryTargets({ items }).length, 0);
    assert.equal(summaryContext.getEpguClaimantRegistries(cache, items[0].claimantKey)[0], registry);
    const actualRequests = [{ claimantKey: 'АО «ЭК Восток»', count: 2 }];
    assert.equal(summaryContext.getEpguSummaryDisplayItems(actualRequests, database), actualRequests);
  }
  assert.equal(requests.length, 0);
});

test('loads a historical summary day across page boundaries beyond the weekly page limit', async () => {
  const requestedPages = [];
  const context = vm.createContext({
    URL,
    window: { location: { hostname: 'example.test', origin: 'https://example.test' } },
    fetch: async (url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      requestedPages.push(page);
      const dates = page < 137 ? ['04-11-2026']
        : page === 137 ? ['04-11-2026', '03-11-2026']
          : page === 138 ? ['03-11-2026', '01-11-2026'] : ['01-11-2026'];
      const rows = dates.map((CreateDate, index) => ({ cell: { Id: `${page}-${index}`, CreateDate } }));
      return { ok: true, text: async () => JSON.stringify({ total: 180, rows }) };
    },
    executeScriptInTabAsync: async (_id, fn, args) => fn(...args)
  });
  vm.runInContext(section(background, 'async function collectEpguRequestsWeekRowsInTab(', 'function normalizeEpguRegistryConductRequest('), context);
  const load = (dateKey) => context.collectEpguRequestsWeekRowsInTab(1, {
    baseHost: 'example.test',
    minDateKey: dateKey,
    maxDateKey: dateKey
  });

  const found = await load('03-11-2026');
  assert.deepEqual(Array.from(found.rows, (row) => row.id), ['137-1', '138-0']);
  assert.ok(requestedPages.length < 15);
  assert.equal((await load('02-11-2026')).rows.length, 0);
  assert.equal((await load('01-10-2026')).rows.length, 0);
});
