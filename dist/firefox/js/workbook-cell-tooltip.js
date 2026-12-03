export function installCellTooltips(grids) {
  const tooltip = document.createElement('div');
  tooltip.id = 'workbook-cell-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  document.body.append(tooltip);
  let activeCell;
  let leaveTimer;
  let described;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  function hide() {
    clearTimeout(leaveTimer);
    tooltip.hidden = true;
    if (described) {
      const ids = (described.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id && id !== tooltip.id);
      if (ids.length) described.setAttribute('aria-describedby', ids.join(' '));
      else described.removeAttribute('aria-describedby');
    }
    activeCell = described = undefined;
  }
  function show(cell) {
    clearTimeout(leaveTimer);
    const editor = cell.querySelector('[data-sheet-cell]');
    const output = cell.querySelector('output');
    const content = editor ?? cell.querySelector('.history-cell-content');
    if (!content) return;
    const raw = editor ? editor.value : content.textContent;
    const style = getComputedStyle(content);
    if (context) context.font = style.font;
    const available = content.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0) - (content.tagName === 'SELECT' ? 24 : 0);
    const tooWide = content.scrollWidth > content.clientWidth + 1 || (context && String(raw).split('\n').some((line) => context.measureText(line).width > available));
    if (!raw || (!tooWide && !(output && output.scrollWidth > output.clientWidth + 1))) { hide(); return; }
    if (activeCell !== cell) hide();
    activeCell = cell;
    tooltip.textContent = String(raw) + (output?.textContent && output.textContent !== String(raw) ? `\nValue: ${output.textContent}` : '');
    tooltip.hidden = false;
    described = editor ?? cell;
    const ids = new Set((described.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean));
    ids.add(tooltip.id);
    described.setAttribute('aria-describedby', [...ids].join(' '));
    const rect = cell.getBoundingClientRect();
    tooltip.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - tooltip.offsetWidth - 12))}px`;
    tooltip.style.top = `${rect.bottom + 8 + tooltip.offsetHeight < innerHeight ? rect.bottom + 8 : Math.max(12, rect.top - tooltip.offsetHeight - 8)}px`;
  }
  for (const grid of grids) {
    grid.addEventListener('pointerover', (event) => {
      const cell = event.target.closest('tbody td');
      if (cell && !cell.contains(event.relatedTarget)) show(cell);
    });
    grid.addEventListener('pointerout', (event) => {
      if (activeCell && !activeCell.contains(event.relatedTarget) && !tooltip.contains(event.relatedTarget)) { clearTimeout(leaveTimer); leaveTimer = setTimeout(hide, 150); }
    });
    grid.addEventListener('focusin', (event) => { const cell = event.target.closest('tbody td'); if (cell) show(cell); });
    grid.addEventListener('focusout', (event) => { if (activeCell && !activeCell.contains(event.relatedTarget)) hide(); });
    grid.addEventListener('input', (event) => { if (activeCell?.contains(event.target)) show(activeCell); });
    grid.addEventListener('change', (event) => { if (activeCell?.contains(event.target)) show(activeCell); });
    grid.addEventListener('scroll', hide, { passive: true });
  }
  tooltip.addEventListener('pointerenter', () => clearTimeout(leaveTimer));
  tooltip.addEventListener('pointerleave', (event) => { if (!activeCell?.contains(event.relatedTarget)) hide(); });
  addEventListener('scroll', (event) => { if (!tooltip.contains(event.target)) hide(); }, { capture: true, passive: true });
  addEventListener('resize', hide);
  addEventListener('keydown', (event) => { if (event.key === 'Escape') hide(); });
  return hide;
}
