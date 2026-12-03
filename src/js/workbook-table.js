export const MIN_COLUMN_WIDTH = 90;
export const MAX_COLUMN_WIDTH = 1200;

export function normalizeColumnWidth(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(number))) : 160;
}

export function columnResizeHandle(column, { getWidth, resize, commit, start, finish }) {
  const handle = document.createElement('div');
  handle.className = 'column-resize-handle';
  handle.tabIndex = 0;
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', `Resize ${column.label}`);
  handle.setAttribute('aria-valuemin', MIN_COLUMN_WIDTH);
  handle.setAttribute('aria-valuemax', MAX_COLUMN_WIDTH);
  handle.setAttribute('aria-valuenow', getWidth());
  handle.title = 'Drag to resize. Use arrow keys for smaller adjustments.';
  handle.addEventListener('click', (event) => event.stopPropagation());
  const update = (value) => {
    const width = normalizeColumnWidth(value);
    resize(width);
    handle.setAttribute('aria-valuenow', width);
  };
  handle.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    update(event.key === 'Home' ? MIN_COLUMN_WIDTH : event.key === 'End' ? MAX_COLUMN_WIDTH
      : getWidth() + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 50 : 10));
    commit();
  });
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const original = getWidth();
    const origin = event.clientX;
    const pointer = event.pointerId;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const doc = handle.ownerDocument;
    start();
    handle.focus({ preventScroll: true });
    try { handle.setPointerCapture(pointer); } catch { /* Synthetic or already released pointer. */ }
    const done = (cancelled) => {
      controller.abort();
      if (cancelled) update(original);
      try { handle.releasePointerCapture(pointer); } catch { /* Pointer may have been released by the browser. */ }
      commit();
      finish();
    };
    doc.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointer) return;
      move.preventDefault();
      update(original + move.clientX - origin);
    }, options);
    doc.addEventListener('pointerup', (up) => { if (up.pointerId === pointer) done(false); }, options);
    doc.addEventListener('pointercancel', (cancel) => { if (cancel.pointerId === pointer) done(true); }, options);
    handle.addEventListener('lostpointercapture', () => done(true), options);
    doc.defaultView.addEventListener('blur', () => done(true), options);
  });
  return handle;
}
