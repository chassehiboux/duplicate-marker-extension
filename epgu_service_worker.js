importScripts('background.js', 'EpgUOutlook/report.js');

const epguUrl = 'https://pyramid2.vostok-electra.ru/EPGY';
let epguDraftInProgress = false;

function waitForEpguTab(tabId) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (error) reject(error);
      else resolve();
    }
    function onUpdated(id, update, tab) {
      if (id === tabId && update.status === 'complete' && tab.url && tab.url !== 'about:blank') finish();
    }
    const timer = setTimeout(() => finish(new Error('Страница ЕПГУ не загрузилась.')), 20000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') finish();
    }, finish);
  });
}

async function openEpguDraft(now) {
  const source = await chrome.tabs.create({ url: epguUrl, active: false });
  let rows;
  try {
    await waitForEpguTab(source.id);
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: source.id },
      files: ['EpgUOutlook/collect.js']
    });
    if (!frame?.result || frame.result.error) {
      throw new Error(frame?.result?.error || 'Не удалось прочитать таблицу ЕПГУ.');
    }
    rows = frame.result.rows;
  } finally {
    await chrome.tabs.remove(source.id).catch(() => {});
  }

  if (!Array.isArray(rows) || !rows.length) {
    throw new Error('В основном списке ЕПГУ нет загруженных записей. Черновик не создан.');
  }
  const draft = createEpguOutlookReport(rows, now);
  let result;
  try {
    result = await chrome.runtime.sendNativeMessage('ru.duplicate_marker.itil_desktop', {
      action: 'openEpguOutlookDraft',
      ...draft
    });
  } catch {
    throw new Error('Не удалось подключиться к локальному помощнику Edge. Проверьте его установку.');
  }
  if (!result?.success) {
    throw new Error(result?.error || 'Не удалось открыть классический Outlook.');
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.action !== 'epguOpenOutlookDraft' || sender.frameId !== 0 ||
      sender.url?.split(/[?#]/)[0].replace(/\/$/, '') !== epguUrl) return false;
  if (epguDraftInProgress) {
    respond({ error: 'Черновик уже формируется.' });
    return false;
  }
  epguDraftInProgress = true;
  openEpguDraft(new Date())
    .then(() => respond({ success: true }), error => respond({ error: error.message }))
    .finally(() => { epguDraftInProgress = false; });
  return true;
});
