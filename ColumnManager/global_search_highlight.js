(() => {
  if (!/^\/bus\/globalsearch\/?$/i.test(location.pathname)) return;

  const gridSelector = '#gview_list';
  const inputClass = 'jq-ext-highlight-input';
  const markClass = 'jq-ext-highlight-mark';
  const periodsColumn = 'list_Periods';
  const enabledAttribute = 'data-jqgrid-highlights';
  const root = document.documentElement;
  const dayLength = 86400000;
  const rangePattern = String.raw`(\d{2}\.\d{2}\.\d{4})[^\S\r\n]*[-–—][^\S\r\n]*(\d{2}\.\d{2}\.\d{4})`;
  const queries = new Map();
  let rendered = new WeakMap();
  let previousColumns = new Set();
  let frame = 0;

  const style = document.createElement('style');
  style.textContent = `
    #gview_list .${inputClass} {
      display: block;
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      height: 23px;
      margin: 1px 0 3px;
      padding: 1px 5px;
      border: 1px solid #a9bbca;
      border-radius: 3px;
      background: #f7fbff;
      color: #203542;
      font: inherit;
      font-weight: normal;
    }
    #gview_list .${inputClass}:focus { outline: 1px solid #245f8b; outline-offset: -1px; }
    #gview_list .${inputClass}[aria-invalid="true"] { border-color: #a52b2b; }
    #gview_list .${markClass} { padding: 0; color: inherit; background: #ffdf79; }
    #gview_list .${markClass}.is-contained { background: #aee3aa; }
    #gview_list .${markClass}.is-overlap { background: #f6a3a3; }
    html:not([${enabledAttribute}]) #gview_list .${inputClass},
    html.dup-ui-hide-column-manager #gview_list .${inputClass},
    html.dup-ext-screenshot-mode #gview_list .${inputClass} { display: none !important; }
    html:not([${enabledAttribute}]) #gview_list .${markClass},
    html.dup-ui-hide-column-manager #gview_list .${markClass},
    html.dup-ext-screenshot-mode #gview_list .${markClass} { background: transparent !important; }
  `;
  document.head.append(style);

  function dateToDay(value) {
    const [day, month, year] = value.split('.').map(Number);
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    if (year === 0 || date.getUTCFullYear() !== year ||
        date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return NaN;
    return date.getTime() / dayLength;
  }

  function formatDay(day) {
    const date = new Date(day * dayLength);
    return [
      String(date.getUTCDate()).padStart(2, '0'),
      String(date.getUTCMonth() + 1).padStart(2, '0'),
      String(date.getUTCFullYear()).padStart(4, '0')
    ].join('.');
  }

  function parseRange(match) {
    if (!match) return null;
    const start = dateToDay(match[1]);
    const end = dateToDay(match[2]);
    return start <= end ? { start, end } : null;
  }

  function periodMatches(text, query) {
    const matches = [];
    for (const match of text.matchAll(new RegExp(`(?<!\\d)${rangePattern}(?!\\d)`, 'g'))) {
      const period = parseRange(match);
      if (!period) continue;
      const start = Math.max(period.start, query.start);
      const end = Math.min(period.end, query.end);
      if (start > end) continue;

      const contained = start === query.start && end === query.end;
      matches.push({
        from: match.index,
        to: match.index + match[0].length,
        kind: contained ? 'is-contained' : 'is-overlap',
        title: contained ? 'Искомый период входит целиком' :
          `Пересечение: ${formatDay(start)}–${formatDay(end)}`
      });
    }
    return matches;
  }

  function highlightCell(cell, query) {
    for (const mark of cell.querySelectorAll(`.${markClass}`)) {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
    if (!query) return false;

    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    const parts = [];
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeName === 'BR') text += '\n';
      if (node.nodeType !== Node.TEXT_NODE || !node.data) continue;
      parts.push({ node, offset: text.length });
      text += node.data;
    }

    const matches = query.range ? periodMatches(text, query.range) :
      Array.from(text.matchAll(query.pattern), match => ({
        from: match.index, to: match.index + match[0].length
      }));
    let index = 0;
    for (const { node, offset } of parts) {
      const length = node.data.length;
      while (matches[index]?.to <= offset) index++;
      let endIndex = index;
      while (endIndex < matches.length && matches[endIndex].from < offset + length) endIndex++;
      for (let i = endIndex - 1; i >= index; i--) {
        const match = matches[i];
        const from = Math.max(0, match.from - offset);
        const to = Math.min(length, match.to - offset);
        if (node.data.length > to) node.splitText(to);
        const matchedText = node.splitText(from);
        const mark = document.createElement('mark');
        mark.className = markClass;
        if (match.kind) {
          mark.classList.add(match.kind);
          mark.title = match.title;
        }
        matchedText.replaceWith(mark);
        mark.append(matchedText);
      }
    }
    return matches.length > 0;
  }

  function renderCell(cell, query) {
    const cached = rendered.get(cell);
    if (cached?.query === query) return cached.matched;

    const matched = highlightCell(cell, query);
    rendered.set(cell, { query, matched });
    return matched;
  }

  function addInputs(grid) {
    for (const header of grid.querySelectorAll('.ui-jqgrid-htable th[id^="list_"]')) {
      const label = header.querySelector('[role="columnheader"]');
      const name = label?.firstChild?.textContent.trim();
      if (!name || header.id === 'list_act' || header.querySelector(`.${inputClass}`)) continue;

      const isPeriods = header.id === periodsColumn;
      const input = document.createElement('input');
      input.type = 'text';
      input.className = inputClass;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = isPeriods ? 'ДД.ММ.ГГГГ-ДД.ММ.ГГГГ' : 'Подсветить';
      input.setAttribute('aria-label', `Подсветка в столбце «${name}»`);
      input.value = queries.get(header.id)?.value ?? '';

      function updateQuery() {
        const value = input.value;
        const term = value.trim();
        const range = isPeriods ? parseRange(term.match(new RegExp(`^${rangePattern}$`))) : null;
        const invalid = isPeriods && Boolean(term) && !range;
        input.setAttribute('aria-invalid', String(invalid));
        input.title = invalid ? 'Введите две действительные даты по порядку, через дефис' :
          isPeriods ? 'Подсветка периодов. Формат: ДД.ММ.ГГГГ-ДД.ММ.ГГГГ' : input.getAttribute('aria-label');
        const pattern = !isPeriods && term
          ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : null;
        queries.set(header.id, { value, range, pattern, mainGrid: !header.closest('#list') });
        scheduleRefresh();
      }

      for (const eventName of ['click', 'dblclick', 'mousedown']) {
        input.addEventListener(eventName, event => event.stopPropagation());
      }
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') {
          input.value = '';
          updateQuery();
        }
      });
      input.addEventListener('input', updateQuery);
      header.insertBefore(input, label);
      updateQuery();
    }
  }

  function invalidate(records) {
    let refresh = false;
    for (const { target, addedNodes } of records) {
      const element = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
      if (element?.closest(gridSelector)) {
        const cell = element.closest('tr.jqgrow > td');
        if (cell) rendered.delete(cell);
        refresh = true;
      } else if ([...addedNodes].some(node => node.nodeType === Node.ELEMENT_NODE &&
          (node.matches(gridSelector) || node.querySelector(gridSelector)))) {
        refresh = true;
      }
    }
    return refresh;
  }

  function refreshGrid() {
    frame = 0;
    invalidate(observer.takeRecords());
    observer.disconnect();
    try {
      const grid = document.querySelector(gridSelector);
      if (!grid) return;
      addInputs(grid);

      const activeColumns = new Set([...queries].filter(([, query]) => query.pattern || query.range)
        .map(([column]) => column));
      let requiredMatches = 0;
      const rowMatches = new WeakMap();
      for (const column of new Set([...previousColumns, ...activeColumns])) {
        if (column === periodsColumn) continue;
        const query = activeColumns.has(column) ? queries.get(column) : null;
        if (query?.mainGrid) requiredMatches++;
        const selector = `#list tr.jqgrow > td[aria-describedby="${CSS.escape(column)}"]`;
        for (const cell of grid.querySelectorAll(selector)) {
          if (renderCell(cell, query) && query.mainGrid) {
            const row = cell.parentElement;
            rowMatches.set(row, (rowMatches.get(row) ?? 0) + 1);
          }
        }
      }
      if (activeColumns.has(periodsColumn) || previousColumns.has(periodsColumn)) {
        const query = activeColumns.has(periodsColumn) ? queries.get(periodsColumn) : null;
        for (const cell of grid.querySelectorAll('#list > tbody > tr.jqgrow > td[aria-describedby="list_Periods"]')) {
          const eligible = (rowMatches.get(cell.parentElement) ?? 0) === requiredMatches;
          renderCell(cell, eligible ? query : null);
        }
      }
      previousColumns = activeColumns;
    } finally {
      observe();
    }
  }

  function scheduleRefresh() {
    if (!frame) frame = requestAnimationFrame(refreshGrid);
  }

  const observer = new MutationObserver(records => {
    if (invalidate(records)) scheduleRefresh();
  });
  function observe() {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function syncEnabled() {
    if (root.hasAttribute(enabledAttribute)) {
      rendered = new WeakMap();
      observe();
      scheduleRefresh();
    } else {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  const settingsObserver = new MutationObserver(syncEnabled);
  settingsObserver.observe(root, { attributes: true, attributeFilter: [enabledAttribute] });
  syncEnabled();
})();
