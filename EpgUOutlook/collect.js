(async () => {
  const fields = ['trusteeName', 'Organization', 'CertDate', 'expirationDt', 'DocDate'];
  const rowSelector = '.ag-center-cols-container .ag-row[row-index]';
  const paginationSelector = 'nav[aria-label="pagination navigation"]';
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));

  async function waitFor(read, error) {
    const deadline = Date.now() + 12000;
    do {
      const value = read();
      if (value) return value;
      await pause();
    } while (Date.now() < deadline);
    throw new Error(error);
  }

  function readPage() {
    const nav = document.querySelector(paginationSelector);
    const range = nav?.nextElementSibling?.querySelector('p')?.textContent
      .match(/^Запись:\s*([\d\s]+?)\s*[-–]\s*([\d\s]+?)\s*из\s*([\d\s]+)$/u);
    if (!range) return null;
    const [first, last, total] = range.slice(1).map(value => Number(value.replace(/\s/g, '')));
    return { first, last, total, nav };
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
    const grid = await waitFor(() => [...document.querySelectorAll('.ag-root-wrapper')].find(
      element => fields.every(field => element.querySelector(`.ag-header-cell[col-id="${field}"]`))
    ), 'Не найдена таблица управления доверенными лицами.');
    const viewport = grid.querySelector('.ag-body-viewport');
    let page = await waitFor(() => {
      const current = readPage();
      const empty = grid.querySelector('.ag-overlay-no-rows-center');
      return current && (current.total > 0 || empty?.getClientRects().length) && current;
    }, 'Не удалось определить число записей ЕПГУ.');
    const archive = [...document.querySelectorAll('input[type="checkbox"]')].find(
      input => input.parentElement.parentElement.querySelector('p')?.textContent.trim() === 'Архив'
    );
    if (!viewport || (page.total > 0 && page.first !== 1) ||
        !archive || archive.checked ||
        grid.querySelector('.ag-header-cell-filtered') ||
        [...grid.querySelectorAll('.ag-floating-filter input')].some(input => input.value)) {
      throw new Error('Не удалось открыть нефильтрованный основной список ЕПГУ.');
    }
    const rows = [];
    const total = page.total;
    while (rows.length < total) {
      if (page.total !== total || page.first !== rows.length + 1 ||
          page.last < page.first || page.last > total) {
        throw new Error('Список ЕПГУ изменился во время чтения. Повторите попытку.');
      }
      rows.push(...await collectPage(grid, viewport, page.last - page.first + 1));
      if (rows.length === total) break;

      viewport.scrollTop = 0;
      await waitFor(() => readRows(grid).find(([index]) => index === 0),
        'Не удалось вернуться к началу страницы ЕПГУ.');
      const previous = JSON.stringify(readRows(grid).filter(([index]) => index < 3));
      const next = page.nav.querySelector('button[aria-label="Go to next page"]:not(:disabled)');
      if (!next) throw new Error('Не удалось перейти к следующей странице ЕПГУ.');
      next.click();
      page = await waitFor(() => {
        const current = readPage();
        const head = readRows(grid).filter(([index]) => index < 3);
        return current?.first === rows.length + 1 && head.length &&
          JSON.stringify(head) !== previous && current;
      }, 'Следующая страница ЕПГУ не загрузилась.');
    }
    return { rows };
  } catch (error) {
    return { error: error.message };
  }
})();
