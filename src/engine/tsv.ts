/**
 * Tab-separated values as spreadsheets put them on the clipboard (Excel / LibreOffice), for the
 * scenario grid's copy and paste (PLAN-rule-editor-keyboard-ledger KL-C10).
 *
 * Write: cells joined by a tab, every row ending with CRLF (Excel's convention — so a trailing row
 * of empty cells survives the reader's dropped final line break); a cell holding a tab, a line
 * break or a quote is quoted with `"` and its quotes doubled. Read: a field that STARTS with `"` is
 * quoted only when its closing `"` (one not followed by another; `""` reads as `"`) is followed by
 * a tab, a line break or the end — a quoted field may hold tabs and line breaks; any other field
 * starting with `"` (no closing quote, or text after it, as `"A" or "B"`) is literal from its
 * start. Outside quotes a row ends at CRLF, LF or CR; one trailing line break is dropped, so a
 * spreadsheet's single-cell copy `value\r\n` is one row of one cell.
 */

/** The index of the quote closing a quoted field opened at `open`, or -1 when it is not one. */
function closingQuote(text: string, open: number): number {
  let j = open + 1;
  while (j < text.length) {
    if (text[j] === '"') {
      if (text[j + 1] === '"') {
        j += 2;
        continue;
      }
      const after = text[j + 1];
      return after === undefined || after === "\t" || after === "\r" || after === "\n" ? j : -1;
    }
    j++;
  }
  return -1;
}

/** Rows of cells (see the module comment). */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "";
  let atStart = true;
  let i = 0;
  const endCell = () => {
    rows[rows.length - 1].push(cell);
    cell = "";
    atStart = true;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' && atStart) {
      const close = closingQuote(text, i);
      if (close >= 0) {
        cell = text.slice(i + 1, close).replace(/""/g, '"');
        atStart = false;
        i = close + 1;
        continue;
      }
    }
    if (ch === "\t") {
      endCell();
      i++;
    } else if (ch === "\r" || ch === "\n") {
      endCell();
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      rows.push([]);
    } else {
      cell += ch;
      atStart = false;
      i++;
    }
  }
  endCell();
  const last = rows[rows.length - 1];
  if (rows.length > 1 && last.length === 1 && last[0] === "") rows.pop(); // one trailing break
  return rows;
}

/** The rows as spreadsheet TSV (see the module comment). */
export function writeTsv(rows: string[][]): string {
  const field = (c: string) => (/[\t\r\n"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return rows.map((row) => row.map(field).join("\t") + "\r\n").join("");
}
