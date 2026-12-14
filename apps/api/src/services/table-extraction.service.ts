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
  return rows.sort((a, b) => b.y - a.y).map((row) => {
    const ordered = row.cells.sort((a, b) => a.x - b.x);
    const merged: TextFragment[] = [];
    for (const cell of ordered) {
      const prev = merged.at(-1);
      // Merge normal word-spaced fragments on the same line while preserving column gaps (>= 10pt).
      if (prev && cell.x - (prev.x + Math.max(prev.width, 0)) < 10) {
        const right = Math.max(prev.x + prev.width, cell.x + cell.width);
        prev.text = `${prev.text} ${cell.text}`.replace(/\s+/g, ' ').trim();
        prev.width = right - prev.x;
      } else {
        merged.push({ ...cell });
      }
    }
    return { ...row, cells: merged };
  });
}

function escapeMarkdown(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

interface ColumnBand {
  minX: number;
  maxX: number;
  center: number;
}

function buildColumnBands(cells: TextFragment[]): ColumnBand[] {
  const centers = cells.map((cell) => cell.x + Math.max(cell.width, 12) / 2);
  return cells.map((cell, index) => {
    const prevRight = index > 0 ? cells[index - 1].x + Math.max(cells[index - 1].width, 12) : -Infinity;
    const nextLeft = index < cells.length - 1 ? cells[index + 1].x : Infinity;
    const minX = index === 0 ? cell.x - 45 : Math.min((prevRight + cell.x) / 2, cell.x - 6);
    const maxX = index === cells.length - 1 ? cell.x + Math.max(cell.width, 12) + 80 : Math.max((cell.x + Math.max(cell.width, 12) + nextLeft) / 2, cell.x + Math.max(cell.width, 12) + 6);
    return { minX, maxX, center: centers[index] };
  });
}

function alignRowToColumns(row: TextRow, bands: ColumnBand[]): string[] | null {
  if (!row.cells.length || row.cells.length > bands.length) return null;
  const aligned = Array<string>(bands.length).fill('');
  let lastCol = -1;
  for (const cell of row.cells) {
    const cellCenter = cell.x + Math.max(cell.width, 12) / 2;
    let bestCol = -1;
    let bestDist = Infinity;
    for (let col = lastCol + 1; col < bands.length; col += 1) {
      const band = bands[col];
      const inside = (cell.x >= band.minX && cell.x <= band.maxX) || (cellCenter >= band.minX && cellCenter <= band.maxX);
      if (!inside) continue;
      const dist = Math.abs(cellCenter - band.center);
      if (dist < bestDist) { bestDist = dist; bestCol = col; }
    }
    if (bestCol === -1) return null;
    aligned[bestCol] = cell.text.trim();
    lastCol = bestCol;
  }
  return aligned;
}

export function extractTables(rows: TextRow[]): { tables: ExtractedTable[]; warnings: string[] } {
  const tables: ExtractedTable[] = [];
  const warnings: string[] = [];
  let index = 0;
  while (index < rows.length) {
    const first = rows[index];
    if (first.cells.length < 2 || first.cells.length > 20) { index += 1; continue; }
    const hasClearGaps = first.cells.every((cell, i) => i === 0 || cell.x - (first.cells[i - 1].x + Math.max(first.cells[i - 1].width, 0)) >= 12);
    if (!hasClearGaps) { index += 1; continue; }
    const bands = buildColumnBands(first.cells);
    const headers = first.cells.map((cell) => cell.text.trim());
    const dataRows: string[][] = [];
    let lastY = first.y;
    let cursor = index + 1;
    while (cursor < rows.length && dataRows.length < 100) {
      const next = rows[cursor];
      if (lastY - next.y > 45) break;
      const aligned = alignRowToColumns(next, bands);
      if (!aligned) break;
      dataRows.push(aligned);
      lastY = next.y;
      cursor += 1;
    }
    const numericData = dataRows.some((row) => row.some((cell) => /\d/.test(cell)));
    const proseLike = headers.length === 2 && !numericData && dataRows.every((row) => row.some((cell) => cell.length >= 24 && /[.!?]$/.test(cell)));
    const isTable = !proseLike && ((dataRows.length >= 1 && numericData) || dataRows.length >= 2);
    if (isTable) {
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
      if (nearby.length === 3 && nearby.every((row) => row.cells.length === first.cells.length) &&
        nearby.slice(1).some((row) => row.cells.some((cell) => /\d/.test(cell.text)))) {
        warnings.push('Possible table layout could not be reconstructed reliably; raw text was preserved.');
      }
      index += 1;
    }
  }
  return { tables, warnings: [...new Set(warnings)].slice(0, 10) };
}

export function reorderTwoColumnRows(rows: TextRow[]): TextRow[] {
  const twoPart = rows.filter((row) => row.cells.length === 2);
  if (twoPart.length < 4) return rows;
  const gaps = twoPart.map((row) => ({
    leftEnd: row.cells[0].x + Math.max(row.cells[0].width, 0),
    rightStart: row.cells[1].x,
    wideText: row.cells[0].text.length >= 20 || row.cells[1].text.length >= 20,
  }));
  if (!gaps.some((g) => g.wideText)) return rows;
  const splitX = Math.max(...gaps.map((g) => g.leftEnd)) + 8;
  const minRight = Math.min(...gaps.map((g) => g.rightStart));
  if (minRight - splitX < 8) return rows;
  const spansGutter = rows.some((row) => row.cells.some((cell) => cell.x < splitX && cell.x + cell.width > minRight));
  if (spansGutter) return rows;
  const left: TextRow[] = [];
  const right: TextRow[] = [];
  for (const row of rows) {
    const leftCells = row.cells.filter((cell) => cell.x < splitX);
    const rightCells = row.cells.filter((cell) => cell.x >= splitX);
    if (leftCells.length) left.push({ y: row.y, cells: leftCells });
    if (rightCells.length) right.push({ y: row.y, cells: rightCells });
  }
  return [...left, ...right];
}
