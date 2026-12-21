// Read a sheet number and title from positioned PDF text. Never infer a sequence.
// Browser port of the former server-side reader (engine/sheet_names.py), so new
// uploads keep their sheet labels without a paid renderer. Optional metadata:
// returns null whenever the title block is ambiguous.

const word = '(?![\\p{L}\\p{N}_])';
const NUMBER = /^(?:(?:sheet|drawing)\s*(?:no\.?|number|#|№)|(?:зургийн|хуудасны)\s*(?:дугаар|№|д\/д)|лист\s*№?)/iu;
const TITLE = /^(?:(?:drawing|sheet)\s+(?:name|title)|(?:зургийн|хуудасны)\s+нэр(?:шил)?|наименование(?: чертежа)?|title)/iu;
const CODE = /^([A-ZА-ЯЁӨҮ]{1,5})([-.]?)(\d{1,4}(?:[.-]\d{1,3})?[A-ZА-ЯЁӨҮ]?)$/u;
const OTHER = new RegExp('^(?:project|job|date|revision|rev\\.?|scale|client|checked|drawn|approved|designed|' +
  'огноо|масштаб|шалгасан|зурсан|гүйцэтгэсэн|баталсан|захиалагч|төслийн|' +
  'өөрчлөлт|үе шат|гарын үсэг|sheet|drawing|хуудас|лист|стадия|марк|www\\.)' + word, 'iu');
const DRAWING = /plan|section|elevation|detail|layout|schedule|diagram|floor|roof|site|давхар|план|байгуулалт|огтлол|зүсэлт|фасад|хэсэглэл|зангилаа|бүдүүвч|схем|ерөнхий|харагдах|хучилт|суурь|дээвэр|байршил/iu;

export const cell = (text, x, y, size) => ({ text, x, y, size });

// Group PDF.js text runs into visual cells in the lower third of the sheet.
// x and y are fractions of the printed sheet, y measured from the bottom.
export function textCells(viewport, items) {
  const { width, height, transform: [a, b, c, d, e, f] } = viewport;
  const scale = Math.hypot(a, b);
  const runs = [];
  let characters = 0;
  for (const item of items) {
    const text = item.str?.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
    if (!text || !(item.width > 0)) continue;
    const [u, v, m, n, tx, ty] = item.transform;
    const dx = a * u + c * v, dy = b * u + d * v;
    if (dx <= 0 || Math.abs(dy) > dx * 0.12) continue;
    const size = Math.hypot(a * m + c * n, b * m + d * n);
    if (!(size > 0)) continue;
    const left = a * tx + c * ty + e, right = left + item.width * scale;
    // Glyph centre, measured upwards from the printed bottom edge.
    const y = height - (b * tx + d * ty + f) + size * 0.35;
    const middle = (left + right) / 2;
    if (left < 0 || right > width + size || y < 0 || y > 0.33 * height || Math.abs(middle / width - 0.5) < 0.09) continue;
    characters += text.length;
    if (characters > 5000) return [];
    runs.push({ text, left, right, y, size });
  }
  // Start with tall runs so small punctuation joins its line.
  const lines = [];
  for (const run of runs.sort((p, q) => q.size - p.size)) {
    let line = null, best = Infinity;
    for (const row of lines) {
      const distance = Math.abs(row[0].y - run.y);
      if (distance < best) { best = distance; line = row; }
    }
    if (line && best <= line[0].size * 0.48) line.push(run);
    else lines.push([run]);
    if (lines.length > 400) return [];
  }
  const cells = [];
  for (const line of lines) {
    const { y, size } = line[0];
    let value = '', end = 0, start = 0;
    for (const run of line.sort((p, q) => p.left - q.left)) {
      const gap = run.left - end;
      if (value && gap > size * 1.55) {
        cells.push(cell(value, start / width, y / height, size / height));
        value = '';
      }
      if (!value) start = run.left;
      else if (gap > size * 0.32) value += ' ';
      value += run.text;
      end = Math.max(end, run.right);
    }
    cells.push(cell(value, start / width, y / height, size / height));
  }
  return cells;
}

function field(pattern, value) {
  const match = pattern.exec(value);
  if (!match) return null;
  const end = match[0].length;
  if (end === value.length || ' :.-'.includes(value[end])) return value.slice(end).replace(/^[ :.-]+/, '');
  return null;
}

function near(label, other) {
  const dx = other.x - label.x, dy = label.y - other.y;
  return (dx >= -0.09 && dx <= 0.12 && dy > 0 && dy <= 0.065) || (dx > 0 && dx < 0.23 && Math.abs(dy) <= 0.012);
}

const letters = text => (text.match(/\p{L}/gu) ?? []).length;

export function identify(cells) {
  const numbers = [], titles = [];
  const numberLabels = cells.filter(c => field(NUMBER, c.text) === '');
  const titleLabels = cells.filter(c => field(TITLE, c.text) === '');
  if (numberLabels.length > 20 || titleLabels.length > 20) return null;
  for (const c of cells) {
    const inline = field(NUMBER, c.text);
    const value = (inline || c.text).normalize('NFKC');
    const compact = value.replace(/[‐‑‒–—−]/g, '-').replace(/\s+/gu, '').toUpperCase();
    const match = CODE.exec(compact);
    const labelled = Boolean(inline) || numberLabels.some(label => near(label, c));
    if (!match && !(labelled && /^\d{1,4}$/.test(compact))) continue;
    if (!labelled && ((!match[2] && match[3].length < 3) || ['REV', 'ISO', 'ГОСТ'].includes(match[1]))) continue;
    if (!labelled && (c.y > 0.19 || (c.x > 0.23 && c.x < 0.69))) continue;
    const score = 6 * labelled + 2 * (c.x >= 0.69) + Math.min(3, c.size * 100) - c.y * 9;
    numbers.push({ score, code: compact, cell: c });
  }
  if (!numbers.length || numbers.length > 24) return null;
  numbers.sort((p, q) => q.score - p.score);
  const [{ score, code: number, cell: anchor }] = numbers;
  if (numbers.slice(1).some(other => score - other.score < 0.3 && other.code !== number)) return null;
  const numberCells = new Set(numbers.map(item => item.cell));
  for (const c of cells) {
    const dx = Math.abs(c.x - anchor.x), dy = c.y - anchor.y;
    if (dx > 0.31 || dy < -0.09 || dy > 0.24 || numberCells.has(c)) continue;
    const inline = field(TITLE, c.text);
    const title = (inline ?? c.text).trim();
    if (title.length > 180 || letters(title) < 3 || field(NUMBER, title) !== null) continue;
    const labelled = Boolean(inline) || titleLabels.some(label => near(label, c));
    if (!inline && (OTHER.test(title) || CODE.test(title.replaceAll(' ', '').toUpperCase()))) continue;
    const drawing = DRAWING.test(title);
    if (!(drawing || labelled || (c.size >= anchor.size * 0.65 && dx < 0.12 && dy > 0 && dy < 0.095))) continue;
    titles.push({ rank: 7 * labelled + 4 * drawing + Math.min(2, c.size * 100) - dx * 3 - Math.abs(dy) * 5, title });
  }
  titles.sort((p, q) => q.rank - p.rank || (q.title > p.title ? 1 : q.title < p.title ? -1 : 0));
  return { number, title: titles[0]?.title ?? '' };
}

export function sheetName(viewport, items) {
  try {
    if (items.length > 100000) return null;
    return identify(textCells(viewport, items));
  } catch { return null; }
}
