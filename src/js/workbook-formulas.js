export function columnAddress(index) {
  let result = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    result = String.fromCharCode(65 + (number - 1) % 26) + result;
  }
  return result;
}

export function calculateWorksheet(rows, columns) {
  const cache = new Map();
  const visiting = new Set();

  function read(row, column) {
    if (!rows[row] || !columns[column]) throw new FormulaError('#REF!');
    const raw = rows[row][columns[column].key] ?? '';
    if (typeof raw !== 'string' || !raw.startsWith('=')) return raw;
    const key = `${row}:${column}`;
    if (cache.has(key)) return cache.get(key);
    if (visiting.has(key)) throw new FormulaError('#CYCLE!');
    if (visiting.size >= 256) throw new FormulaError('#LIMIT!');
    visiting.add(key);
    let value;
    try {
      value = evaluate(raw.slice(1), read);
    } catch (error) {
      value = error instanceof FormulaError ? error.message : '#ERROR!';
    } finally {
      visiting.delete(key);
    }
    cache.set(key, value);
    return value;
  }

  return rows.map((row, index) => {
    const calculated = { ...row };
    columns.forEach(({ key }, column) => { calculated[key] = read(index, column); });
    return calculated;
  });
}

class FormulaError extends Error {}

function evaluate(source, read) {
  if (source.length > 2048) throw new FormulaError('#LIMIT!');
  const tokens = source.match(/\$?[A-Z]+\$?[1-9]\d*|\d+(?:\.\d*)?|\.\d+|[A-Z]+|[^\s]/gi) ?? [];
  let index = 0;
  const peek = () => tokens[index];
  const take = () => tokens[index++];
  function expect(token) {
    if (take() !== token) throw new FormulaError('#ERROR!');
  }
  function address(token) {
    const match = /^\$?([A-Z]+)\$?([1-9]\d*)$/i.exec(token);
    if (!match) throw new FormulaError('#REF!');
    const column = [...match[1].toUpperCase()].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
    return [Number(match[2]) - 1, column];
  }
  function numeric(value) {
    if (typeof value === 'string' && /^#(?:REF!|CYCLE!|LIMIT!|ERROR!|VALUE!|DIV\/0!|NAME\?)$/.test(value)) throw new FormulaError(value);
    if (!Number.isFinite(Number(value))) throw new FormulaError('#VALUE!');
    return Number(value);
  }
  function primary() {
    const token = take();
    if (token === '+' || token === '-') return (token === '-' ? -1 : 1) * numeric(primary());
    if (token === '(') {
      const value = expression();
      expect(')');
      return value;
    }
    if (/^(?:\d|\.\d)/.test(token ?? '')) return Number(token);
    if (/^\$?[A-Z]+\$?[1-9]\d*$/i.test(token ?? '')) return read(...address(token));
    if (!/^[A-Z]+$/i.test(token ?? '')) throw new FormulaError('#ERROR!');
    expect('(');
    const values = [];
    do {
      if (/^\$?[A-Z]+\$?[1-9]\d*$/i.test(peek() ?? '') && tokens[index + 1] === ':') {
        const [r1, c1] = address(take());
        take();
        const [r2, c2] = address(take());
        if ((Math.abs(r2 - r1) + 1) * (Math.abs(c2 - c1) + 1) > 100000) throw new FormulaError('#LIMIT!');
        for (let row = Math.min(r1, r2); row <= Math.max(r1, r2); row++) {
          for (let col = Math.min(c1, c2); col <= Math.max(c1, c2); col++) values.push(read(row, col));
        }
      } else values.push(expression());
      if (peek() !== ',') break;
      take();
    } while (true);
    expect(')');
    const numbers = values.filter((value) => {
      if (typeof value === 'string' && /^#(?:REF!|CYCLE!|LIMIT!|ERROR!|VALUE!|DIV\/0!|NAME\?)$/.test(value)) throw new FormulaError(value);
      return String(value).trim() !== '' && Number.isFinite(Number(value));
    }).map(Number);
    const sum = numbers.reduce((total, number) => total + number, 0);
    switch (token.toUpperCase()) {
      case 'SUM': return sum;
      case 'COUNT': return numbers.length;
      case 'AVERAGE': if (numbers.length) return sum / numbers.length; throw new FormulaError('#DIV/0!');
      case 'MIN': return numbers.reduce((min, n) => Math.min(min, n), numbers[0] ?? 0);
      case 'MAX': return numbers.reduce((max, n) => Math.max(max, n), numbers[0] ?? 0);
      default: throw new FormulaError('#NAME?');
    }
  }
  function product() {
    let value = primary();
    while (peek() === '*' || peek() === '/') {
      const op = take();
      const rhs = numeric(primary());
      if (op === '/' && rhs === 0) throw new FormulaError('#DIV/0!');
      value = op === '*' ? numeric(value) * rhs : numeric(value) / rhs;
    }
    return value;
  }
  function expression() {
    let value = product();
    while (peek() === '+' || peek() === '-') {
      const op = take();
      const rhs = numeric(product());
      value = op === '+' ? numeric(value) + rhs : numeric(value) - rhs;
    }
    return value;
  }
  const result = expression();
  if (index !== tokens.length) throw new FormulaError('#ERROR!');
  return Number.isFinite(result) || typeof result === 'string' ? result : '#VALUE!';
}
