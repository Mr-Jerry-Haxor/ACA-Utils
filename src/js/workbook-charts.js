const colors = ['#08b5d2', '#ff5733', '#6029df', '#dc169d', '#4bb85e', '#893ac4', '#de9b00', '#bd2859', '#e880cd'];

export function chartSeries(rows, group, stack = '') {
  const groups = new Map();
  const series = new Set();
  for (const row of rows) {
    const label = String(row[group] ?? '').trim() || '(Blank)';
    const name = stack ? String(row[stack] ?? '').trim() || '(Blank)' : 'Tasks';
    series.add(name);
    if (!groups.has(label)) groups.set(label, new Map());
    groups.get(label).set(name, (groups.get(label).get(name) ?? 0) + 1);
  }
  const names = [...series].sort();
  return { names, values: [...groups].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([label, cells]) => ({ label, cells: names.map((name) => cells.get(name) ?? 0) })) };
}

export function weekLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

function svgNode(tag, attrs = {}, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  return node;
}

export function drawGraph(container, data, type = 'column', title = 'Task count') {
  const format = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 });
  if (!data.values.length) {
    const empty = document.createElement('p');
    empty.textContent = 'No matching values for this chart.';
    container.append(empty);
    return;
  }
  // Keep every category readable by scrolling wide charts instead of truncating data.
  const width = type === 'doughnut' ? 460 : Math.max(620, data.values.length * Math.max(70, type === 'grouped' ? data.names.length * 24 : 70));
  const svg = svgNode('svg', { viewBox: `0 0 ${width} 340`, width, height: 340, role: 'img', 'aria-label': title });
  svg.append(svgNode('title', {}, title));
  const total = data.values.reduce((sum, row) => sum + row.cells.reduce((a, b) => a + b, 0), 0);
  if (type === 'doughnut') {
    if (data.values.some(({ cells }) => cells.some((value) => value < 0))) {
      const note = document.createElement('p');
      note.textContent = 'Doughnut charts require non-negative values. Showing columns instead.';
      container.append(note);
      return drawGraph(container, data, 'column', title);
    }
    const radius = 100;
    let offset = 0;
    const circumference = 2 * Math.PI * radius;
    data.values.forEach(({ label, cells }, index) => {
      const value = cells.reduce((a, b) => a + b, 0);
      const length = total ? value / total * circumference : 0;
      const circle = svgNode('circle', { cx: 230, cy: 165, r: radius, fill: 'none', stroke: colors[index % colors.length], 'stroke-width': 48,
        'stroke-dasharray': `${length} ${circumference}`, 'stroke-dashoffset': -offset, transform: 'rotate(-90 230 165)' });
      circle.append(svgNode('title', {}, `${label}: ${format.format(value)} (${total ? (value / total * 100).toFixed(1) : 0}%)`));
      svg.append(circle);
      offset += length;
    });
    svg.append(svgNode('text', { x: 230, y: 174, 'text-anchor': 'middle', 'font-size': 28, fill: '#12374d' }, format.format(total)));
  } else {
    const stacked = type === 'stacked';
    const positive = data.values.map(({ cells }) => stacked ? cells.reduce((sum, v) => sum + Math.max(0, v), 0) : Math.max(0, ...cells));
    const negative = data.values.map(({ cells }) => stacked ? cells.reduce((sum, v) => sum + Math.min(0, v), 0) : Math.min(0, ...cells));
    const range = Math.max(1, ...positive) - Math.min(0, ...negative);
    const magnitude = 10 ** Math.floor(Math.log10(range / 4));
    const step = [1, 2, 5, 10].map((value) => value * magnitude).find((value) => value >= range / 4);
    const top = Math.ceil(Math.max(1, ...positive) / step) * step;
    const bottom = Math.floor(Math.min(0, ...negative) / step) * step;
    const y = (v) => 230 - (v - bottom) / (top - bottom) * 200;
    for (let value = bottom; value <= top + step / 100; value += step) {
      svg.append(svgNode('line', { x1: 58, x2: width - 20, y1: y(value), y2: y(value), stroke: '#dee5eb' }),
        svgNode('text', { x: 50, y: y(value) + 4, 'text-anchor': 'end', 'font-size': 11, fill: '#31566a' }, format.format(value)));
    }
    const slot = (width - 90) / data.values.length;
    const labels = [];
    data.values.forEach(({ label, cells }, index) => {
      let above = 0, below = 0;
      cells.forEach((value, seriesIndex) => {
        const start = stacked ? value >= 0 ? above : below : 0;
        if (value >= 0) above += value; else below += value;
        const barWidth = slot * .78 / (stacked ? 1 : data.names.length);
        const x = 65 + index * slot + (stacked ? 0 : seriesIndex * barWidth);
        const rect = svgNode('rect', { x, y: Math.min(y(start), y(start + value)), width: Math.max(1, barWidth - 2), height: Math.abs(y(start) - y(start + value)), rx: 2, fill: colors[(data.names.length === 1 ? 0 : seriesIndex) % colors.length] });
        rect.append(svgNode('title', {}, `${label} · ${data.names[seriesIndex]}: ${format.format(value)}`));
        svg.append(rect);
        if (value) {
          const inside = stacked && Math.abs(y(start) - y(start + value)) >= 18;
          labels.push(svgNode('text', { x: x + barWidth / 2, y: inside ? (y(start) + y(start + value)) / 2 + 4 : Math.min(y(start), y(start + value)) - 5, 'text-anchor': 'middle', 'font-size': 11, fill: inside ? '#fff' : '#174e6c' }, format.format(value)));
        }
      });
      const x = 65 + index * slot + slot * .35;
      svg.append(svgNode('text', { x, y: 250, transform: `rotate(35 ${x} 250)`, 'font-size': 11, fill: '#174e6c' }, label.length > 24 ? label.slice(0, 23) + '…' : label));
    });
    svg.append(...labels);
  }
  const scroll = document.createElement('div');
  scroll.className = `graph-scroll${type === 'doughnut' ? ' graph-doughnut' : ''}`;
  scroll.append(svg);
  container.append(scroll);
  const legend = document.createElement('div');
  legend.className = 'graph-legend';
  const entries = type === 'doughnut' ? data.values.map(({ label, cells }) => ({ label, value: cells.reduce((a, b) => a + b, 0) }))
    : data.names.map((label) => ({ label }));
  entries.forEach(({ label, value }, index) => {
    const item = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.style.backgroundColor = colors[index % colors.length];
    item.append(swatch, document.createTextNode(value == null ? label : `${label}: ${format.format(value)}`));
    legend.append(item);
  });
  container.append(legend);
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = `View all ${data.values.length} categories and values`;
  const table = document.createElement('table');
  const header = table.createTHead().insertRow();
  for (const label of ['Category', ...data.names]) { const th = document.createElement('th'); th.textContent = label; header.append(th); }
  const body = table.createTBody();
  for (const { label, cells } of data.values) { const row = body.insertRow(); for (const value of [label, ...cells.map((v) => format.format(v))]) row.insertCell().textContent = value; }
  details.append(summary, table);
  container.append(details);
}
