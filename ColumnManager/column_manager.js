(function() {
  // Защита от повторного запуска, если скрипт будет внедрен дважды
  if (window.hasColumnManagerRun) return;
  window.hasColumnManagerRun = true;

  // --- КОНФИГУРАЦИЯ ---
  
  // Ключ уникален для каждой страницы (по пути URL)
  const PAGE_ID = window.location.pathname; 
  const searchPath = /^\/bus\/(slowsearch|globalsearch)\/?$/i.exec(PAGE_ID);
  const settingsPath = searchPath ? `/bus/${searchPath[1].toLowerCase()}/`
    : PAGE_ID === '/ovzid/status/all/' ? '/ovzid/status/all' : PAGE_ID;
  const STORAGE_KEY = `jqgrid_settings_${settingsPath}`;
  const LEGACY_STORAGE_KEY = `jqgrid_settings_${settingsPath.endsWith('/') ? settingsPath.slice(0, -1) : `${settingsPath}/`}`;
  const IS_GLOBAL_SEARCH = /^\/bus\/globalsearch\/?$/i.test(PAGE_ID);
  const SHOULD_LINK_EDOC_CELLS = IS_GLOBAL_SEARCH || /^\/bus\/slowsearch\/?$/i.test(PAGE_ID);
  const EDOC_CELL_SELECTOR = '.ui-jqgrid-btable tr.jqgrow > td[aria-describedby^="list_"][aria-describedby$="_EDocID"]';

  if (searchPath && new URLSearchParams(location.search).get('dup_status_lookup') !== '1') {
    if (document.readyState === 'complete') {
      initializeDepartmentFilter();
    } else {
      window.addEventListener('load', initializeDepartmentFilter, { once: true });
    }
  }

  function initializeDepartmentFilter() {
    function selectAllDepartments() {
      const filter = document.querySelector('select#gs_list_Departmentname');
      if (!filter) return false;

      const allOption = Array.from(filter.options).find(option => option.text.trim() === 'Все');
      if (!allOption) return false;

      if (!allOption.selected) {
        allOption.selected = true;
        filter.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    }

    if (selectAllDepartments()) return;

    const observer = new MutationObserver(() => {
      if (selectAllDepartments()) {
        observer.disconnect();
        clearTimeout(timeout);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timeout = setTimeout(() => observer.disconnect(), 10000);
  }

  const HIDDEN_CLASS = 'jqgrid-ext-force-hidden';
  const VISIBLE_CLASS = 'jqgrid-ext-force-visible';
  const RESIZABLE_HEADER_SELECTOR = '.ui-jqgrid-htable .ui-th-column[id^="list_"]';

  // Столбцы, которые ВСЕГДА в списке (даже если скрыты сайтом)
  const FORCE_INCLUDE_IDS = [
    'list_DebtID', 
    'list_EDocID', 
    'list_CaseNumber', 
    'list_EDNumber'
  ]; 
  
  // Столбцы-исключения (никогда не трогать и не показывать)
  const SIMPLE_BLACKLIST = [
    'list_cb', 'list_rn', 'list_subgrid', 'list_undefined',
    'list_DebtorIsDead', 'list_BigDebtAccounts', 'list_Mobilized',
    'list_FireVictim', 'list_DebtExcludePayment_ActiveDebt',
    'list_V_OVZIDMarkers_HopelessnessAccount', 'list_IsAlive'
  ];

  // Состояние (локальное для этой вкладки/страницы)
  let state = defaultState();
  let pendingWrites = 0;
  let activeResize = null;
  let activeColumnDrag = null;
  const originalOrders = new WeakMap();
  const originalWidths = new WeakMap();

  // --- 1. CSS СТИЛИ (UI + ЛОГИКА) ---
  const style = document.createElement('style');
  style.textContent = `
    /* --- Логика скрытия/показа --- */
    .${HIDDEN_CLASS} { display: none !important; }
    .${VISIBLE_CLASS} { display: table-cell !important; }

    td:has(> .jq-ext-edoc-link) { position: relative; }
    .jq-ext-edoc-link { text-decoration: underline; }
    .jq-ext-edoc-link::after { content: ""; position: absolute; inset: 0; }
    html.dup-ext-screenshot-mode .jq-ext-edoc-link {
      color: inherit !important;
      text-decoration: none !important;
      pointer-events: none;
    }

    /* --- Стили UI (Кнопка и Модалка) --- */
    #jqgrid-manager-btn {
      margin-left: 5px;
      cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center;
    }
    
    /* Затемнение фона */
    .jq-ext-modal-overlay {
      position: fixed; top: 0; left: 0; width: 100%; height: 100%;
      background: rgba(0,0,0,0.5); z-index: 10000;
      display: none; align-items: center; justify-content: center;
    }
    .jq-ext-modal-overlay.open { display: flex; }

    /* Само окно */
    .jq-ext-modal {
      background: #fff; width: min(440px, 94vw); max-height: 80vh;
      border-radius: 8px; box-shadow: 0 4px 15px rgba(0,0,0,0.3);
      display: flex; flex-direction: column; overflow: hidden;
      font-family: sans-serif; font-size: 14px; text-align: left; color: #333;
    }

    /* Шапка */
    .jq-ext-header {
      padding: 15px; border-bottom: 1px solid #eee;
      display: flex; justify-content: space-between; align-items: center;
      background: #f8f9fa;
    }
    .jq-ext-title { font-weight: bold; font-size: 16px; color: #333; margin: 0; }
    .jq-ext-close { cursor: pointer; font-size: 20px; color: #999; border: none; background: none; }
    .jq-ext-close:hover { color: #333; }

    /* Тело */
    .jq-ext-body { padding: 15px; overflow-y: auto; flex-grow: 1; }

    /* Переключатель */
    .jq-ext-switch-row {
      display: flex; justify-content: space-between; align-items: center;
      margin-bottom: 15px; padding: 10px; background: #eef2f5; border-radius: 6px;
    }
    .jq-ext-switch { position: relative; display: inline-block; width: 40px; height: 22px; }
    .jq-ext-switch input { opacity: 0; width: 0; height: 0; }
    .jq-ext-slider {
      position: absolute; cursor: pointer; top: 0; left: 0; right: 0; bottom: 0;
      background-color: #ccc; transition: .4s; border-radius: 22px;
    }
    .jq-ext-slider:before {
      position: absolute; content: ""; height: 16px; width: 16px; left: 3px; bottom: 3px;
      background-color: white; transition: .4s; border-radius: 50%;
    }
    input:checked + .jq-ext-slider { background-color: #2196F3; }
    input:checked + .jq-ext-slider:before { transform: translateX(18px); }
    .jq-ext-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    html.jq-ext-resizing, html.jq-ext-resizing * { cursor: col-resize !important; user-select: none !important; }

    /* Список столбцов */
    .jq-ext-list { display: flex; flex-direction: column; gap: 5px; }
    .jq-ext-column-row { display: flex; align-items: center; gap: 4px; background: #f9f9f9; border-radius: 4px; }
    .jq-ext-list label {
      display: flex; align-items: center; padding: 6px 8px;
      flex: 1; min-width: 0; overflow-wrap: anywhere; margin: 0;
      background: #f9f9f9; border-radius: 4px; cursor: pointer; user-select: none;
    }
    .jq-ext-list label:hover { background: #eefbff; }
    .jq-ext-list input { margin-right: 10px; }
    .jq-ext-list label.disabled-look { color: #999; text-decoration: line-through; }
    .jq-ext-order-grip { display: inline-block; color: #436784; cursor: grab; padding: 0 4px; user-select: none; }
    .jq-ext-order-grip:active { cursor: grabbing; }
    .jq-ext-order-step { min-width: 27px; padding: 2px 4px; }
    .jq-ext-column-row.jq-ext-drop-before { box-shadow: inset 0 2px #1675ad; }
    .jq-ext-column-row.jq-ext-drop-after { box-shadow: inset 0 -2px #1675ad; }
    th.jq-ext-drop-before { box-shadow: inset 3px 0 #1675ad; }
    th.jq-ext-drop-after { box-shadow: inset -3px 0 #1675ad; }
    html.dup-ext-screenshot-mode .jq-ext-order-grip,
    html.dup-ui-hide-column-manager .jq-ext-order-grip { display: none !important; }
  `;
  document.head.appendChild(style);


  // --- 2. ЛОГИКА РАБОТЫ С ТАБЛИЦЕЙ (CORE) ---

  function linkGlobalSearchEDocCells() {
    if (!SHOULD_LINK_EDOC_CELLS) return;

    document.querySelectorAll(EDOC_CELL_SELECTOR).forEach(cell => {
      const id = cell.textContent.trim();
      if (!/^\d+$/.test(id) || cell.querySelector('a')) return;

      const link = document.createElement('a');
      link.className = 'jq-ext-edoc-link';
      link.href = `/ovzid/fullcard/${id}`;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = id;
      link.addEventListener('click', event => event.stopPropagation());
      cell.replaceChildren(link);
    });
  }

  function isColumnBlacklisted(th) {
    const id = th.id;
    if (!id) return true;
    if (SIMPLE_BLACKLIST.includes(id)) return true;
    if (id === 'list_V_OVZIDMarkers_Inappropriate') {
        const name = getColumnName(th);
        if (name === 'V_OVZIDMarkers_Inappropriate') return true;
    }
    return false;
  }

  function getColumnName(th) {
    const id = th.id;
    const nameDiv = th.querySelector(`div[id="jqgh_${id}"]`);
    if (nameDiv) {
        const nameNode = Array.from(nameDiv.childNodes).find(node => node.nodeType === Node.TEXT_NODE);
        if (nameNode && nameNode.textContent.trim()) {
            return nameNode.textContent.trim();
        }
    }
    return id;
  }

  function applyColumnState() {
    applyColumnOrder();
    const allColumnThs = document.querySelectorAll(RESIZABLE_HEADER_SELECTOR);
    
    allColumnThs.forEach(th => {
      const columnId = th.id;
      if (isColumnBlacklisted(th)) return;

      if (!state.isEnabled) {
        cleanAllClassesForColumn(columnId, th);
        return;
      }

      const shouldBeHidden = state.hiddenColumns.includes(columnId);
      applyClassesForColumn(columnId, th, shouldBeHidden);
      if (th !== activeResize?.header) {
        applyColumnWidth(th, state.columnWidths[columnId]);
      }
    });
  }

  function getOrderGrid() {
    const table = document.querySelector('table#list.ui-jqgrid-btable');
    const headerRow = table?.closest('.ui-jqgrid')?.querySelector('.ui-jqgrid-htable tr.ui-jqgrid-labels');
    if (!headerRow?.cells.length) return null;
    return { table, headers: Array.from(headerRow.cells) };
  }

  function mergeColumnOrder(base, preferred) {
    const available = new Set(base);
    const ordered = preferred.filter(id => available.has(id));
    const moved = new Set(ordered);
    let index = 0;
    return base.map(id => moved.has(id) ? ordered[index++] : id);
  }

  function getOrderColumnId(header) {
    if (header.id === 'list_V_OVZIDMarkers_Inappropriate' && isColumnBlacklisted(header)) {
      return `${header.id}:technical`;
    }
    return header.id;
  }

  function requestColumnOrder(table, indexes) {
    return !table.dispatchEvent(new CustomEvent('dup-jqgrid-column-order', {
      bubbles: true,
      cancelable: true,
      detail: JSON.stringify(indexes)
    }));
  }

  function applyColumnOrder() {
    const grid = getOrderGrid();
    if (!grid) return;
    const { table, headers } = grid;
    const current = headers.map(getOrderColumnId);
    if (new Set(current).size !== current.length) return;
    let original = originalOrders.get(table);
    if (!original) {
      if (!state.isEnabled || !requestColumnOrder(table, current.map((id, index) => index))) return;
      original = current;
      originalOrders.set(table, original);
    }

    const desired = state.isEnabled ? mergeColumnOrder(original, state.columnOrder) : original;
    if (desired.some((id, index) => id !== current[index])) {
      const positions = new Map(current.map((id, index) => [id, index]));
      requestColumnOrder(table, desired.map(id => positions.get(id)));
    }
    for (const header of headers) {
      const grip = header.querySelector('.jq-ext-order-grip');
      if (!state.isEnabled) {
        grip?.remove();
      } else if (!grip && !isColumnBlacklisted(header)) {
        header.querySelector(`div[id="jqgh_${header.id}"]`)?.prepend(createOrderGrip(getColumnName(header)));
      }
    }
  }

  function createOrderGrip(name) {
    const grip = document.createElement('span');
    grip.className = 'jq-ext-order-grip';
    grip.draggable = true;
    grip.title = `Перетащить: ${name}`;
    grip.setAttribute('aria-hidden', 'true');
    grip.textContent = '⠿';
    grip.addEventListener('click', event => event.stopPropagation());
    return grip;
  }

  function moveColumn(sourceId, targetId, after, focusStep) {
    const grid = getOrderGrid();
    if (!state.isEnabled || !grid || !originalOrders.has(grid.table) || sourceId === targetId) return;
    const order = grid.headers.filter(th => !isColumnBlacklisted(th)).map(th => th.id);
    if (!order.includes(sourceId) || !order.includes(targetId)) return;
    order.splice(order.indexOf(sourceId), 1);
    order.splice(order.indexOf(targetId) + Number(after), 0, sourceId);

    const known = new Set(state.columnOrder);
    // Сохраняем идентификаторы столбцов, которые есть только на других базах.
    state.columnOrder = mergeColumnOrder([...state.columnOrder, ...order.filter(id => !known.has(id))], order);
    applyColumnState();
    saveState();
    if (document.querySelector('.jq-ext-modal-overlay.open')) renderModalContent(sourceId, focusStep);
  }

  function clearColumnDrag() {
    activeColumnDrag?.target?.classList.remove('jq-ext-drop-before', 'jq-ext-drop-after');
    activeColumnDrag = null;
  }

  function handleColumnDragStart(event) {
    const grip = event.target.closest('.jq-ext-order-grip');
    if (!grip || !state.isEnabled || !event.dataTransfer) return;
    const row = grip.closest('.jq-ext-column-row');
    const source = row || grip.closest(RESIZABLE_HEADER_SELECTOR);
    if (!source) return;
    clearColumnDrag();
    activeColumnDrag = { id: row?.dataset.columnId || source.id, inList: Boolean(row), target: null };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', activeColumnDrag.id);
    event.stopPropagation();
  }

  function getColumnDrop(event) {
    if (!activeColumnDrag) return null;
    const { inList, id } = activeColumnDrag;
    const target = event.target.closest(inList ? '.jq-ext-column-row' : RESIZABLE_HEADER_SELECTOR);
    if (!target || (!inList && !target.querySelector('.jq-ext-order-grip'))) return null;
    const targetId = inList ? target.dataset.columnId : target.id;
    if (targetId === id) return null;
    const rect = target.getBoundingClientRect();
    const after = inList ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
    return { target, targetId, after };
  }

  function handleColumnDragOver(event) {
    const drop = getColumnDrop(event);
    activeColumnDrag?.target?.classList.remove('jq-ext-drop-before', 'jq-ext-drop-after');
    if (!drop) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    activeColumnDrag.target = drop.target;
    drop.target.classList.add(drop.after ? 'jq-ext-drop-after' : 'jq-ext-drop-before');
  }

  function handleColumnDrop(event) {
    const drop = getColumnDrop(event);
    const sourceId = activeColumnDrag?.id;
    clearColumnDrag();
    if (!drop) return;
    event.preventDefault();
    moveColumn(sourceId, drop.targetId, drop.after);
  }

  function cleanAllClassesForColumn(columnId, thElement) {
    removeClasses(thElement);
    removeClasses(getFirstRowCell(thElement));
    getManagedCellsForColumn(columnId, thElement).forEach(el => removeClasses(el));
    applyColumnWidth(thElement);
  }

  function applyClassesForColumn(columnId, thElement, shouldBeHidden) {
    setClasses(thElement, shouldBeHidden);
    setClasses(getFirstRowCell(thElement), shouldBeHidden);
    getManagedCellsForColumn(columnId, thElement).forEach(el => setClasses(el, shouldBeHidden));
  }

  function getManagedCellsForColumn(columnId, thElement) {
    const headerIndex = thElement?.cellIndex;
    const gridRoot = thElement?.closest('.ui-jqgrid') || document;
    return Array.from(gridRoot.querySelectorAll(`[aria-describedby="${columnId}"]`)).filter(el => {
      if (!el.matches('th, td')) return false;
      if (headerIndex === -1 || typeof el.cellIndex !== 'number') return true;
      return el.cellIndex === headerIndex;
    });
  }

  function getFirstRowCell(thElement) {
    const gridRoot = thElement.closest('.ui-jqgrid');
    const firstRow = gridRoot?.querySelector('.ui-jqgrid-btable tr.jqgfirstrow');
    return firstRow?.cells[thElement.cellIndex];
  }

  function applyColumnWidth(header, savedWidth) {
    const width = Number(savedWidth);
    const widthValue = Number.isFinite(width) && width > 0 ? `${width}px` : null;
    for (const cell of [header, getFirstRowCell(header)]) {
      if (!cell) continue;
      const original = originalWidths.get(cell);
      if (widthValue) {
        if (!original) {
          originalWidths.set(cell, {
            value: cell.style.width,
            priority: cell.style.getPropertyPriority('width')
          });
        }
        cell.style.setProperty('width', widthValue, 'important');
      } else if (original) {
        cell.style.setProperty('width', original.value, original.priority);
        originalWidths.delete(cell);
      }
    }
  }

  function handleResizeStart(event) {
    if (!state.isEnabled || event.button !== 0) return;
    const handle = event.target?.closest?.('.ui-jqgrid-resize');
    if (!handle) return;

    const header = handle.closest(RESIZABLE_HEADER_SELECTOR);
    if (!header || isColumnBlacklisted(header)) return;
    const startWidth = Math.round(header.getBoundingClientRect().width);
    if (!startWidth) return;

    // jqGrid рассчитывает перетаскивание от ширины в своей модели, которая может отличаться от видимой.
    event.preventDefault();
    event.stopPropagation();
    activeResize = {
      header,
      startX: event.clientX,
      startWidth,
      width: startWidth,
      direction: getComputedStyle(header).direction === 'rtl' ? -1 : 1
    };
    document.documentElement.classList.add('jq-ext-resizing');
  }

  function handleResizeMove(event) {
    if (!activeResize) return;
    const { header, startX, startWidth, direction } = activeResize;
    const width = Math.max(Math.min(24, startWidth), startWidth + direction * (event.clientX - startX));
    if (width === activeResize.width) return;
    activeResize.width = width;
    applyColumnWidth(header, width);
  }

  function handleResizeEnd() {
    if (!activeResize) return;
    const { header, width, startWidth } = activeResize;
    activeResize = null;
    document.documentElement.classList.remove('jq-ext-resizing');

    if (width === startWidth) {
      applyColumnWidth(header, state.columnWidths[header.id]);
      return;
    }
    state.columnWidths[header.id] = width;
    applyColumnState();
    saveState();
  }

  function resetColumnWidths() {
    state.columnWidths = {};
    applyColumnState();
    saveState();
  }

  function setClasses(el, hidden) {
    if (!el) return;
    if (hidden) {
      el.classList.add(HIDDEN_CLASS);
      el.classList.remove(VISIBLE_CLASS);
    } else {
      el.classList.remove(HIDDEN_CLASS);
      el.classList.add(VISIBLE_CLASS);
    }
  }

  function removeClasses(el) {
    if (!el) return;
    el.classList.remove(HIDDEN_CLASS);
    el.classList.remove(VISIBLE_CLASS);
  }

  // --- 3. ИНТЕРФЕЙС (КНОПКА И МОДАЛКА) ---

  function createUI() {
    // 1. Ищем место для кнопки (после .LogoutLink)
    const logoutLink = document.querySelector('.LogoutLink');
    if (!logoutLink) {
        // Если кнопки выхода нет (еще не загрузилась), попробуем позже
        setTimeout(createUI, 1000);
        return;
    }

    if (document.getElementById('jqgrid-manager-btn')) return; // Уже создана

    // Создаем кнопку
    const btn = document.createElement('a');
    btn.id = 'jqgrid-manager-btn';
    btn.className = 'btn btn-default btn-sm'; // Используем стили сайта
    btn.style.marginLeft = '.5em';
    btn.title = 'Настройка столбцов';
    btn.innerHTML = '<i class="fa fa-columns fa-1x" aria-hidden="true"></i>'; // Иконка колонок
    
    // Вставляем после кнопки выхода
    logoutLink.parentNode.insertBefore(btn, logoutLink.nextSibling);

    // Создаем Модалку (скрытую)
    const modalOverlay = document.createElement('div');
    modalOverlay.className = 'jq-ext-modal-overlay';
    modalOverlay.innerHTML = `
      <div class="jq-ext-modal">
        <div class="jq-ext-header">
            <h3 class="jq-ext-title">Управление столбцами</h3>
            <button class="jq-ext-close">×</button>
        </div>
        <div class="jq-ext-body">
            ${IS_GLOBAL_SEARCH ? `
            <div class="jq-ext-switch-row">
                <span id="jq-ext-highlight-label">Подсветка по столбцам</span>
                <label class="jq-ext-switch">
                    <input type="checkbox" id="jq-ext-highlight-toggle" aria-labelledby="jq-ext-highlight-label">
                    <span class="jq-ext-slider"></span>
                </label>
            </div>` : ''}
            <div class="jq-ext-switch-row">
                <span>Включить управление</span>
                <label class="jq-ext-switch">
                    <input type="checkbox" id="jq-ext-master-toggle">
                    <span class="jq-ext-slider"></span>
                </label>
            </div>
            <div class="jq-ext-actions">
                <button type="button" class="btn btn-default btn-sm jq-ext-reset-widths">Сбросить ширину столбцов</button>
                <button type="button" class="btn btn-default btn-sm jq-ext-reset-order" hidden>Сбросить порядок</button>
            </div>
            <div id="jq-ext-columns-list" class="jq-ext-list">
                <!-- Список будет здесь -->
                <div style="text-align:center; color:#999;">Загрузка...</div>
            </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalOverlay);

    // --- ОБРАБОТЧИКИ СОБЫТИЙ UI ---
    
    // Открытие
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        modalOverlay.classList.add('open');
        renderModalContent(); // Генерируем список при открытии
    });

    // Закрытие
    modalOverlay.querySelector('.jq-ext-close').addEventListener('click', () => {
        modalOverlay.classList.remove('open');
    });
    modalOverlay.addEventListener('click', (e) => {
        if (e.target === modalOverlay) modalOverlay.classList.remove('open');
    });
    modalOverlay.querySelector('.jq-ext-reset-widths').addEventListener('click', resetColumnWidths);
    modalOverlay.querySelector('.jq-ext-reset-order').addEventListener('click', () => {
        state.columnOrder = [];
        applyColumnState();
        saveState();
        renderModalContent();
        masterToggle.focus();
    });
    modalOverlay.querySelector('#jq-ext-highlight-toggle')?.addEventListener('change', (event) => {
        state.highlightEnabled = event.target.checked;
        applyHighlightState();
        saveState();
    });

    // Главный переключатель
    const masterToggle = document.getElementById('jq-ext-master-toggle');
    masterToggle.addEventListener('change', (e) => {
        state.isEnabled = e.target.checked;
        
        if (state.isEnabled) {
             // Синхронизация при включении (если первый раз)
             syncInitialStateFromDOM();
        }

        saveState();
        applyColumnState();
        renderModalContent();
    });
  }

  // Генерация списка столбцов в модалке
  function renderModalContent(focusColumn, focusStep) {
    const listContainer = document.getElementById('jq-ext-columns-list');
    const masterToggle = document.getElementById('jq-ext-master-toggle');
    const resetOrder = document.querySelector('.jq-ext-reset-order');
    const grid = getOrderGrid();
    const canReorder = Boolean(grid && originalOrders.has(grid.table));
    resetOrder.hidden = !canReorder || !state.isEnabled;
    resetOrder.disabled = state.columnOrder.length === 0;
    
    masterToggle.checked = state.isEnabled;
    applyHighlightState();
    listContainer.innerHTML = '';

    if (!state.isEnabled) {
        listContainer.innerHTML = '<div style="text-align:center; color:#999;">Включите управление, чтобы настроить столбцы.</div>';
        return;
    }

    // Собираем данные о столбцах
    const allColumnThs = grid?.headers || document.querySelectorAll(RESIZABLE_HEADER_SELECTOR);
    const columns = [];

    allColumnThs.forEach(th => {
        if (isColumnBlacklisted(th)) return;
        
        const id = th.id;
        const name = getColumnName(th);
        const computedStyle = window.getComputedStyle(th);
        const isVisibleOnScreen = computedStyle.display !== 'none';

        // Фильтр списка
        let shouldShow = false;
        if (FORCE_INCLUDE_IDS.includes(id)) shouldShow = true;
        else if (state.hiddenColumns.includes(id)) shouldShow = true;
        else if (isVisibleOnScreen) shouldShow = true;

        if (shouldShow) {
            columns.push({ id, name });
        }
    });

    if (columns.length === 0) {
        listContainer.innerHTML = '<div style="text-align:center; color:#999;">Нет доступных столбцов</div>';
        return;
    }

    columns.forEach((col, index) => {
        const row = document.createElement('div');
        row.className = 'jq-ext-column-row';
        row.dataset.columnId = col.id;
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        
        // Галочка стоит, если НЕ скрыт
        const isHidden = state.hiddenColumns.includes(col.id);
        checkbox.checked = !isHidden;

        if (isHidden) label.classList.add('disabled-look');

        checkbox.addEventListener('change', (e) => {
            const isChecked = e.target.checked;
            if (isChecked) {
                // Убрать из скрытых
                state.hiddenColumns = state.hiddenColumns.filter(id => id !== col.id);
                label.classList.remove('disabled-look');
            } else {
                // Добавить в скрытые
                if (!state.hiddenColumns.includes(col.id)) state.hiddenColumns.push(col.id);
                label.classList.add('disabled-look');
            }
            saveState();
            applyColumnState();
        });

        label.appendChild(checkbox);
        label.appendChild(document.createTextNode(col.name));
        if (canReorder) row.append(createOrderGrip(col.name));
        row.append(label);
        if (canReorder) {
            const steps = [-1, 1].map(step => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn-default btn-sm jq-ext-order-step';
                button.textContent = step < 0 ? '↑' : '↓';
                button.setAttribute('aria-label', `Переместить ${col.name} ${step < 0 ? 'выше' : 'ниже'}`);
                const target = columns[index + step];
                button.disabled = !target;
                button.addEventListener('click', () => moveColumn(col.id, target.id, step > 0, step));
                row.append(button);
                return button;
            });
            if (focusColumn === col.id && focusStep) {
                listContainer.append(row);
                (steps.find((button, stepIndex) => !button.disabled && stepIndex === Number(focusStep > 0))
                    || steps.find(button => !button.disabled))?.focus();
                return;
            }
        }
        listContainer.append(row);
    });
  }

  // Синхронизация при первом включении
  function syncInitialStateFromDOM() {
    if (state.hiddenColumns.length > 0) return; // Уже есть настройки

    const allColumnThs = document.querySelectorAll(RESIZABLE_HEADER_SELECTOR);
    const newHidden = [];

    allColumnThs.forEach(th => {
        if (isColumnBlacklisted(th)) return;
        
        const computedStyle = window.getComputedStyle(th);
        const isVisibleOnScreen = computedStyle.display !== 'none';
        
        // Если столбец невидим на экране -> добавляем его в скрытые по умолчанию
        if (!isVisibleOnScreen) {
            newHidden.push(th.id);
        }
    });

    if (newHidden.length > 0) {
        state.hiddenColumns = newHidden;
    }
  }


  // --- 4. ХРАНИЛИЩЕ ДАННЫХ ---

  async function loadState() {
    const useLegacyKey = searchPath || settingsPath === '/ovzid/status/all';
    const data = await chrome.storage.local.get(useLegacyKey ? [STORAGE_KEY, LEGACY_STORAGE_KEY] : STORAGE_KEY);
    applySavedState(data[STORAGE_KEY] ?? (useLegacyKey ? data[LEGACY_STORAGE_KEY] : undefined));
  }

  function defaultState() {
    return { isEnabled: false, highlightEnabled: false, hiddenColumns: [], columnWidths: {}, columnOrder: [] };
  }

  function applySavedState(savedState) {
    state = { ...defaultState(), ...savedState };
    state.highlightEnabled = state.highlightEnabled === true;
    if (!Array.isArray(state.hiddenColumns)) state.hiddenColumns = [];
    if (!state.columnWidths || typeof state.columnWidths !== 'object' || Array.isArray(state.columnWidths)) {
      state.columnWidths = {};
    }
    state.columnOrder = Array.isArray(state.columnOrder)
      ? [...new Set(state.columnOrder.filter(id => typeof id === 'string'))] : [];
    applyHighlightState();
    applyColumnState();
    if (document.querySelector('.jq-ext-modal-overlay.open')) renderModalContent();
  }

  function applyHighlightState() {
    if (!IS_GLOBAL_SEARCH) return;
    document.documentElement.toggleAttribute('data-jqgrid-highlights', state.highlightEnabled);
    const toggle = document.getElementById('jq-ext-highlight-toggle');
    if (toggle) toggle.checked = state.highlightEnabled;
  }

  function sendSyncSet(values) {
    pendingWrites++;
    try {
      chrome.runtime.sendMessage({
        action: 'DUP_SYNC_SET',
        data: {
          values,
          options: { reason: 'column-manager-state' }
        }
      }, () => {
        pendingWrites--;
        void chrome.runtime.lastError;
      });
    } catch (error) {
      pendingWrites--;
      // background недоступен
    }
  }

  function saveState() {
    sendSyncSet({ [STORAGE_KEY]: state });
  }


  // --- 5. ИНИЦИАЛИЗАЦИЯ ---

  // Запуск при старте
  loadState();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY] || pendingWrites) return;
    applySavedState(changes[STORAGE_KEY].newValue);
  });
  createUI();
  linkGlobalSearchEDocCells();

  // Следим за изменениями DOM (чтобы держать таблицу в узде)
  const observer = new MutationObserver(() => {
    linkGlobalSearchEDocCells();
    if (state.isEnabled) applyColumnState();
    
    // Повторная проверка кнопки, если сайт перерисовал шапку (SPA)
    if (!document.getElementById('jqgrid-manager-btn')) createUI();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  document.addEventListener('mousedown', handleResizeStart, true);
  document.addEventListener('mousemove', handleResizeMove, true);
  document.addEventListener('mouseup', handleResizeEnd, true);
  document.addEventListener('dragstart', handleColumnDragStart);
  document.addEventListener('dragover', handleColumnDragOver);
  document.addEventListener('drop', handleColumnDrop);
  document.addEventListener('dragend', clearColumnDrag);
  window.addEventListener('blur', handleResizeEnd);

})();
