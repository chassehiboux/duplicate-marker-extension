(async () => {
  const fields = ['trusteeName', 'Organization', 'CertDate', 'expirationDt', 'DocDate'];
  const rowSelector = '.ag-center-cols-container .ag-row[row-index]';
  const paginationSelector = 'nav[aria-label="pagination navigation"]';
  const pageSize = 2000;
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));

  async function waitFor(read, error, timeout = 12000) {
    const deadline = Date.now() + timeout;
    do {
      const value = read();
      if (value) return value;
      await pause();
    } while (Date.now() < deadline);
    throw new Error(error);
  }

  function readPage() {
    const nav = document.querySelector(paginationSelector);
    const controls = nav?.nextElementSibling;
    const range = controls?.querySelector('p')?.textContent
      .match(/^Запись:\s*([\d\s]+?)\s*[-–]\s*([\d\s]+?)\s*из\s*([\d\s]+)$/u);
    if (!range) return null;
    const [first, last, total] = range.slice(1).map(value => Number(value.replace(/\s/g, '')));
    return { first, last, total, nav, sizeControl: controls.querySelector('[role="combobox"]') };
  }

  function findGrid() {
    return [...document.querySelectorAll('.ag-root-wrapper')].find(
      element => fields.every(field => element.querySelector(`.ag-header-cell[col-id="${field}"]`))
    );
  }

  async function expandPage(page) {
    if (page.last === page.total) return page;
    const select = page.sizeControl;
    const listId = select?.getAttribute('aria-controls');
    if (!listId || select.textContent.trim() === String(pageSize)) return page;

    select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    const option = await waitFor(() => document.getElementById(listId)
      ?.querySelector(`[role="option"][data-value="${pageSize}"]:not([aria-disabled="true"])`),
    'В ЕПГУ не удалось выбрать 2000 записей на страницу.');
    option.click();
    return waitFor(() => {
      const current = readPage();
      return current?.first === 1 && current.total === page.total &&
        current.last === Math.min(pageSize, current.total) && current;
    }, 'ЕПГУ не обновил список после выбора 2000 записей на страницу.');
  }

  function readRows(grid) {
    return [...grid.querySelectorAll(rowSelector)].map(element => [
      Number(element.getAttribute('row-index')),
      Object.fromEntries(fields.map(field => [
        field, element.querySelector(`[col-id="${field}"]`)?.textContent.trim()
      ]))
    ]);
  }

  async function collectPage(grid, viewport, count) {
    const rows = new Map();
    viewport.scrollTop = 0;
    for (let top = 0; rows.size < count;) {
      viewport.scrollTop = top;
      await pause();
      await waitFor(() => {
        const pixelsPerRow = viewport.scrollHeight / count;
        const visibleIndex = Math.min(count - 1, Math.floor(viewport.scrollTop / pixelsPerRow));
        const rendered = readRows(grid);
        const atBottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;
        if (atBottom && !rendered.some(([index]) => index === count - 1)) return false;
        if (!rendered.some(([index]) => Math.abs(index - visibleIndex) <= 1)) return false;
        for (const [index, row] of rendered) {
          if (index >= 0 && index < count && fields.every(field => row[field] !== undefined)) {
            rows.set(index, row);
          }
        }
        return true;
      }, 'Не удалось прочитать строки таблицы ЕПГУ.');
      const nextTop = Math.min(top + Math.max(1, Math.floor(viewport.clientHeight / 2)),
        viewport.scrollHeight - viewport.clientHeight);
      if (nextTop <= top) break;
      top = nextTop;
    }
    if (rows.size !== count) throw new Error('В таблице ЕПГУ прочитаны не все строки страницы.');
    return [...rows].sort(([a], [b]) => a - b).map(([, row]) => row);
  }

  try {
    if (location.origin !== 'https://pyramid2.vostok-electra.ru' || !/^\/EPGY\/?$/.test(location.pathname)) {
      throw new Error('Для чтения ЕПГУ требуется вход в Пирамиду 2.0.');
    }
    const grid = await waitFor(findGrid, 'Не найдена таблица управления доверенными лицами.');
    let page = await waitFor(() => {
      const current = readPage();
      return current?.total > 0 && current;
    }, 'ЕПГУ не загрузил ни одной записи основного списка. Черновик не создан.', 25000);
    const archive = [...document.querySelectorAll('input[type="checkbox"]')].find(
      input => input.parentElement.parentElement.querySelector('p')?.textContent.trim() === 'Архив'
    );
    if (page.first !== 1 ||
        !archive || archive.checked ||
        grid.querySelector('.ag-header-cell-filtered') ||
        [...grid.querySelectorAll('.ag-floating-filter input')].some(input => input.value)) {
      throw new Error('Не удалось открыть нефильтрованный основной список ЕПГУ.');
    }
    const rows = [];
    const total = page.total;
    page = await expandPage(page);
    while (rows.length < total) {
      if (page.total !== total || page.first !== rows.length + 1 ||
          page.last < page.first || page.last > total) {
        throw new Error('Список ЕПГУ изменился во время чтения. Повторите попытку.');
      }
      const currentGrid = await waitFor(findGrid, 'Таблица ЕПГУ не обновилась.');
      const viewport = currentGrid.querySelector('.ag-body-viewport');
      if (!viewport) throw new Error('В таблице ЕПГУ не найдена область строк.');
      rows.push(...await collectPage(currentGrid, viewport, page.last - page.first + 1));
      if (rows.length === total) break;

      viewport.scrollTop = 0;
      await waitFor(() => readRows(currentGrid).find(([index]) => index === 0),
        'Не удалось вернуться к началу страницы ЕПГУ.');
      const firstRows = element => readRows(element).filter(([index]) => index < 10)
        .sort(([a], [b]) => a - b);
      const previous = JSON.stringify(firstRows(currentGrid));
      const next = page.nav.querySelector('button[aria-label="Go to next page"]:not(:disabled)');
      if (!next) throw new Error('Не удалось перейти к следующей странице ЕПГУ.');
      next.click();
      page = await waitFor(() => {
        const current = readPage();
        const newGrid = findGrid();
        if (current?.first !== rows.length + 1 || !newGrid) return false;
        const head = firstRows(newGrid);
        return head.length && (newGrid !== currentGrid || JSON.stringify(head) !== previous) && current;
      }, 'Следующая страница ЕПГУ не загрузилась.');
    }
    return { rows };
  } catch (error) {
    return { error: error.message };
  }
})();
