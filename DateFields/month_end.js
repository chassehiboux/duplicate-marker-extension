(() => {
  const fields = 'input:is([id="periodto" i], [name="periodto" i], [id="dateto" i], [name="dateto" i])';
  const buttonClass = 'dup-month-end-button';
  const buttonSelector = `.${buttonClass}`;
  const title = 'Поставить последний день месяца';
  const buttons = new Map();
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const style = document.createElement('style');
  style.textContent = `
    ${buttonSelector} {
      display: inline-grid;
      place-items: center;
      width: 27px;
      height: 25px;
      margin-inline-start: 4px;
      padding: 0;
      vertical-align: middle;
      border: 1px solid #a9bbca;
      border-radius: 3px;
      background: #f7fbff;
      color: #203542;
      font: 600 11px/1 sans-serif;
      cursor: pointer;
    }
    ${buttonSelector}:hover { background: #e5f0f9; }
    ${buttonSelector}:focus-visible { outline: 2px solid #245f8b; outline-offset: 1px; }
    ${buttonSelector}[data-invalid] { border-color: #a52b2b; color: #a52b2b; }
    html:not(.dup-ext-screenshot-mode, .dup-ui-hide-month-end-buttons)
      input.form-control:not(:disabled, [readonly]):has(+ ${buttonSelector}) {
      display: inline-block;
      width: calc(100% - 32px);
      vertical-align: middle;
    }
    html.dup-ext-screenshot-mode ${buttonSelector},
    html.dup-ui-hide-month-end-buttons ${buttonSelector},
    input:is(:disabled, [readonly]) + ${buttonSelector} { display: none !important; }
  `;
  document.head.append(style);

  function toMonthEnd(value) {
    const text = value.trim();
    const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!dotted && !iso) return null;
    const [year, month, day] = (dotted ? [dotted[3], dotted[2], dotted[1]] : iso.slice(1)).map(Number);
    if (year === 0 || month < 1 || month > 12 || day < 1) return null;

    const date = new Date(0);
    date.setUTCFullYear(year, month, 0);
    const lastDay = date.getUTCDate();
    if (day > lastDay) return null;

    const dd = String(lastDay).padStart(2, '0');
    const mm = String(month).padStart(2, '0');
    const yyyy = String(year).padStart(4, '0');
    return dotted ? `${dd}.${mm}.${yyyy}` : `${yyyy}-${mm}-${dd}`;
  }

  function createButton(field) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = buttonClass;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.textContent = '↦';
    button.addEventListener('click', () => {
      if (field.matches(':disabled,[readonly]')) return;
      const value = toMonthEnd(field.value);
      button.toggleAttribute('data-invalid', value === null);
      button.textContent = value === null ? '!' : '↦';
      button.title = value === null ? 'Введите действительную дату' : title;
      button.setAttribute('aria-label', button.title);
      if (value === null || field.value === value) return;

      valueSetter.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
    return button;
  }

  function isDateField(field) {
    return field.matches(fields) && ['text', 'date', 'search', 'tel'].includes(field.type);
  }

  function syncButtons() {
    for (const [field, button] of buttons) {
      if (field.isConnected && isDateField(field)) continue;
      button.remove();
      buttons.delete(field);
    }
    for (const field of document.querySelectorAll(fields)) {
      if (!isDateField(field)) continue;
      let button = buttons.get(field);
      if (!button) {
        button = createButton(field);
        buttons.set(field, button);
      }
      if (field.nextElementSibling !== button) field.after(button);
    }
  }

  const observer = new MutationObserver(records => {
    const needsSync = records.some(record => record.type === 'attributes'
      ? record.target.matches(fields) || buttons.has(record.target)
      : [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE &&
        (node.matches(fields) || node.querySelector(fields))) ||
        [...record.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE && node.matches(buttonSelector)));
    if (needsSync) syncButtons();
  });
  syncButtons();
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['id', 'name', 'type']
  });
})();
