(() => {
  if (!/^\/EPGY\/?$/.test(location.pathname)) return;
  const config = window.PYRAMID_EXTENSION_UI_CONFIG;
  if (config?.globalEnabled === false) return;
  const forced = config?.forcedVisibility?.epguOutlookDraft;
  const root = document.documentElement;
  const controls = document.createElement('div');
  controls.className = 'epgu-outlook';
  const buttonLabel = 'Сформировать сводку в Outlook';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = buttonLabel;
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.hidden = true;
  controls.append(button, status);

  const settings = document.createElement('div');
  settings.className = 'epgu-outlook-settings';
  settings.hidden = true;
  const option = document.createElement('input');
  option.type = 'checkbox';
  option.checked = forced !== false;
  option.disabled = typeof forced === 'boolean';
  const label = document.createElement('label');
  label.append(option, ` Показывать кнопку «${buttonLabel}»`);
  settings.append(label);
  controls.hidden = !option.checked;
  option.addEventListener('change', () => { controls.hidden = !option.checked; });

  const style = document.createElement('style');
  style.textContent = `
    :has(> .epgu-outlook:not([hidden])) {display:grid!important;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px}
    .epgu-outlook {display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-inline-start:8px}
    .epgu-outlook button {font:inherit;font-weight:600;color:#fff;background:#167044;border:1px solid #105c37;border-radius:4px;padding:5px 10px;cursor:pointer}
    .epgu-outlook button:hover:not(:disabled) {background:#105c37}
    .epgu-outlook button:disabled {opacity:.65;cursor:wait}
    .epgu-outlook span {font-size:12px}
    .epgu-outlook-settings {position:fixed;right:16px;bottom:16px;z-index:2000;padding:12px;background:white;color:#1b2733;border:1px solid #9ab7d2;border-radius:4px;font:14px Arial,sans-serif}
    .epgu-outlook[hidden],.epgu-outlook-settings[hidden],
    html.dup-ext-screenshot-mode :is(.epgu-outlook,.epgu-outlook-settings),
    html.epgu-outlook-screenshot :is(.epgu-outlook,.epgu-outlook-settings) {display:none!important}
    @media (max-width:760px) {:has(> .epgu-outlook:not([hidden])) {display:flex!important;flex-wrap:wrap;justify-content:space-between}}
  `;
  root.append(style);
  document.body.append(settings);
  function mount() {
    const nav = document.querySelector('nav[aria-label="pagination navigation"]');
    const footer = nav?.parentElement?.parentElement;
    const grid = footer?.parentElement?.querySelector('.ag-header-cell[col-id="CertDate"]');
    if (grid && !footer.contains(controls)) footer.prepend(controls);
    if (!grid && controls.isConnected) controls.remove();
  }
  const observer = new MutationObserver(mount);
  observer.observe(document.body, { childList: true, subtree: true });
  mount();

  let screenshotTimer;
  document.addEventListener('keydown', event => {
    if (event.key === 'F2' && !event.repeat && controls.isConnected) {
      event.preventDefault();
      settings.hidden = !settings.hidden;
      if (!settings.hidden) option.focus();
    }
    if (event.key === 'Escape') settings.hidden = true;
    if (event.key === 'F1' && !event.repeat && controls.isConnected) {
      event.preventDefault();
      root.classList.toggle('epgu-outlook-screenshot');
    }
    if (event.key === 'PrintScreen' || event.code === 'PrintScreen' ||
        (event.ctrlKey && event.shiftKey && event.code === 'KeyS') ||
        (event.metaKey && event.shiftKey && event.code === 'KeyS')) {
      root.classList.add('epgu-outlook-screenshot');
      clearTimeout(screenshotTimer);
      screenshotTimer = setTimeout(() => root.classList.remove('epgu-outlook-screenshot'), 8000);
    }
  }, true);

  button.addEventListener('click', async () => {
    button.disabled = true;
    status.hidden = false;
    status.textContent = 'Собираю записи…';
    try {
      const result = await chrome.runtime.sendMessage({ action: 'epguOpenOutlookDraft' });
      status.textContent = result?.error || (result?.success
        ? 'Файл письма подготовлен. Откройте его из загрузок Edge в Outlook.'
        : 'Не удалось скачать черновик.');
    } catch {
      status.textContent = 'Не удалось скачать черновик. Обновите страницу ЕПГУ.';
    } finally {
      button.disabled = false;
    }
  });
})();
