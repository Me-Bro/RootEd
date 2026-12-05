// Pure helpers for the marks-entry grid (TICKET-012 phase 4): spreadsheet paste, the optional
// "correct/wrong" counts helper for negative marking, and turning grid rows into the request.
// Stored marks are always final numbers; the helper only converts what the teacher typed.

const NUMBER = /^-?\d+(\.\d+)?$/;
const COUNTS = /^(\d+)\s*\/\s*(\d+)$/;

/** A cell's text to marks. Blank is null (not entered), never zero. */
export function parseCell(raw, nm = {}) {
  const text = String(raw ?? '').trim();
  if (text === '') return { value: null };
  if (NUMBER.test(text)) return { value: Number(text) };
  const counts = nm.helper ? COUNTS.exec(text) : null;
  if (counts) {
    const [, correct, wrong] = counts;
    const value = Number(correct) * (nm.perCorrect ?? 1) - Number(wrong) * (nm.perWrong ?? 0);
    return { value: Math.round(value * 100) / 100 };
  }
  return { error: 'invalid' };
}

/** Rows of a pasted spreadsheet selection: tabs between cells, newlines between rows. */
export function parsePaste(text) {
  const rows = String(text ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.split('\t').map((c) => c.trim()));
  while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return rows;
}

/** Writes `matrix` into a copy of `grid` from `start`, clipped at the grid's edges. */
export function applyPaste(grid, start, matrix) {
  const next = grid.map((r) => [...r]);
  matrix.forEach((line, i) => {
    const target = next[start.row + i];
    if (!target) return;
    line.forEach((value, j) => {
      if (start.col + j < target.length) target[start.col + j] = value;
    });
  });
  return next;
}

/**
 * Grid rows ({ studentId, absent, cells[], remark }) to the PUT body. Absent rows go as
 * absent; a row with nothing typed is skipped; a bad cell is reported and its row not sent.
 */
export function rowsToEntries(rows, sections, nm = {}) {
  const entries = [];
  const errors = [];
  for (const row of rows) {
    if (row.absent) {
      entries.push({ studentId: row.studentId, absent: true });
      continue;
    }
    const marks = [];
    let bad = false;
    sections.forEach((section, col) => {
      const cell = parseCell(row.cells[col], nm);
      if (cell.error) {
        errors.push({ studentId: row.studentId, col });
        bad = true;
      } else if (cell.value !== null) {
        marks.push({ sectionKey: section.key, marks: cell.value });
      }
    });
    if (bad || marks.length === 0) continue;
    entries.push({
      studentId: row.studentId,
      marks,
      ...(row.remark?.trim() && { remark: row.remark.trim() }),
    });
  }
  return { entries, errors };
}
