/**
 * Tab-separated values as spreadsheets put them on the clipboard (Excel / LibreOffice), for the
 * scenario grid's copy and paste (PLAN-rule-editor-keyboard-ledger KL-C10).
 *
 * Write: cells joined by a tab, rows by CRLF, no trailing line break; a cell holding a tab, a line
 * break or a quote is quoted with `"` and its quotes doubled. Read: a field that STARTS with `"`
 * is quoted up to a `"` not followed by another (`""` reads as `"`) and may hold tabs and line
 * breaks; outside quotes a row ends at CRLF, LF or CR; one trailing line break is dropped, so a
 * spreadsheet's single-cell copy `value\r\n` is one row of one cell.
 */

/** Rows of cells, or `null` when the text is not a tab-separated block (an unterminated quote). */
export function parseTsv(text: string): string[][] | null {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  let atStart = true;
  let i = 0;
  const endCell = () => {
    rows[rows.length - 1].push(cell);
    cell = "";
    atStart = true;
  };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 2;
      } else if (ch === '"') {
        quoted = false;
        i++;
      } else {
        cell += ch;
        i++;
      }
      continue;
    }
    if (ch === '"' && atStart) {
      quoted = true;
      atStart = false;
      i++;
    } else if (ch === "\t") {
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
  if (quoted) return null;
  endCell();
  const last = rows[rows.length - 1];
  if (rows.length > 1 && last.length === 1 && last[0] === "") rows.pop(); // one trailing break
  return rows;
}

/** The rows as spreadsheet TSV (see the module comment). */
export function writeTsv(rows: string[][]): string {
  const field = (c: string) => (/[\t\r\n"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return rows.map((row) => row.map(field).join("\t")).join("\r\n");
}
