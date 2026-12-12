import type { ExtractedTable } from '../models/document-page.model.js';

export interface TextFragment {
  text: string;
  x: number;
  y: number;
  width: number;
}

export interface TextRow {
  y: number;
  cells: TextFragment[];
}

export function groupTextRows(items: TextFragment[]): TextRow[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextRow[] = [];
  for (const item of sorted) {
    const row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= 3);
    if (row) row.cells.push(item);
    else rows.push({ y: item.y, cells: [item] });
  }
  return rows.sort((a, b) => b.y - a.y).map((row) => ({ ...row, cells: row.cells.sort((a, b) => a.x - b.x) }));
}

function escapeMarkdown(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function extractTables(rows: TextRow[]): { tables: ExtractedTable[]; warnings: string[] } {
  const tables: ExtractedTable[] = [];
  const warnings: string[] = [];
  let index = 0;
  while (index < rows.length) {
    const first = rows[index];
    if (first.cells.length < 2 || first.cells.length > 20) { index += 1; continue; }
    const columns = first.cells.map((cell) => cell.x);
    const region: TextRow[] = [first];
    let cursor = index + 1;
    while (cursor < rows.length && region.length < 101) {
      const next = rows[cursor];
      const previous = region.at(-1)!;
      if (previous.y - next.y > 45 || next.cells.length !== columns.length ||
        next.cells.some((cell, column) => Math.abs(cell.x - columns[column]) > 14)) break;
      region.push(next);
      cursor += 1;
    }
    const numericData = region.slice(1).some((row) => row.cells.some((cell) => /\d/.test(cell.text)));
    if (region.length >= 3 && numericData) {
      const headers = region[0].cells.map((cell) => cell.text.trim());
      const dataRows = region.slice(1).map((row) => row.cells.map((cell) => cell.text.trim()));
      const markdown = [
        `| ${headers.map(escapeMarkdown).join(' | ')} |`,
        `| ${headers.map(() => '---').join(' | ')} |`,
        ...dataRows.map((row) => `| ${row.map(escapeMarkdown).join(' | ')} |`),
      ].join('\n');
      if (markdown.length <= 100_000 && tables.length < 10) {
        tables.push({ tableIndex: tables.length + 1, headers, rows: dataRows, markdown });
      } else warnings.push('A large table could not be stored as structured data; raw text was preserved.');
      index = cursor;
    } else {
      const nearby = rows.slice(index, index + 3);
      if (region.length >= 3 || (nearby.length === 3 && nearby.every((row) => row.cells.length === columns.length) &&
        nearby.slice(1).some((row) => row.cells.some((cell) => /\d/.test(cell.text))))) {
        warnings.push('Possible table layout could not be reconstructed reliably; raw text was preserved.');
      }
      index += 1;
    }
  }
  return { tables, warnings: [...new Set(warnings)].slice(0, 10) };
}
