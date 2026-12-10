(function () {
  document.addEventListener('dup-jqgrid-column-order', event => {
    const table = event.target;
    if (!table.matches?.('table#list.ui-jqgrid-btable') || !table.grid || !window.jQuery?.fn?.jqGrid) return;

    let indexes;
    try {
      indexes = JSON.parse(event.detail);
    } catch {
      return;
    }
    const count = table.grid.headers?.length;
    if (!count || !Array.isArray(indexes) || indexes.length !== count || new Set(indexes).size !== count) return;
    if (indexes.some(index => !Number.isInteger(index) || index < 0 || index >= count)) return;

    if (indexes.some((index, position) => index !== position)) {
      window.jQuery(table).jqGrid('remapColumns', indexes, true, false);
    }
    event.preventDefault();
  });
})();
