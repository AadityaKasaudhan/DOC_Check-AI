import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ExtractedTable } from '../models/document-page.model.js';
import { extractTables, groupTextRows, reorderTwoColumnRows, type TextFragment } from './table-extraction.service.js';

export interface ExtractedPage {
  pageNumber: number;
  text: string;
  characterCount: number;
  hasTables: boolean;
  tables: ExtractedTable[];
  extractionWarnings: string[];
}

export async function extractPdf(
  data: Uint8Array,
  maxPages: number,
  onPage: (page: ExtractedPage) => void,
  onMetadata?: (pageCount: number) => void,
): Promise<{ pageCount: number; totalCharacters: number; warningCount: number }> {
  const fontDirectory = fileURLToPath(new URL('../../standard_fonts/', import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')))
    .replace(/\\/g, '/');
  const task = getDocument({
    data: new Uint8Array(data),
    standardFontDataUrl: fontDirectory.endsWith('/') ? fontDirectory : `${fontDirectory}/`,
    verbosity: 0,
    enableXfa: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: true,
  });
  let totalCharacters = 0;
  let warningCount = 0;
  try {
    const pdf = await task.promise;
    if (!pdf.numPages) throw new Error('EMPTY_PDF');
    if (pdf.numPages > maxPages) throw new Error('PAGE_LIMIT');
    onMetadata?.(pdf.numPages);
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        if (content.items.length > 20_000) throw new Error('PAGE_COMPLEXITY');
        const items: TextFragment[] = content.items
          .filter((item): item is typeof item & { str: string; transform: number[]; width: number } => 'str' in item)
          .map((item) => ({ text: item.str.replace(/\s+/g, ' ').trim(), x: item.transform[4], y: item.transform[5], width: item.width }))
          .filter((item) => item.text.length > 0);
        const rows = groupTextRows(items);
        const reconstructed = extractTables(rows);
        const orderedRows = reconstructed.tables.length === 0 ? reorderTwoColumnRows(rows) : rows;
        const text = orderedRows.map((row) => row.cells.map((cell) => cell.text).join('  ')).join('\n').trim();
        if (text.length > 200_000) throw new Error('PAGE_COMPLEXITY');
        const extractionWarnings = [...reconstructed.warnings];
        if (text.length < 10) extractionWarnings.push('Page contains little or no extractable text; it may be scanned.');
        const result: ExtractedPage = {
          pageNumber, text, characterCount: text.length,
          hasTables: reconstructed.tables.length > 0,
          tables: reconstructed.tables, extractionWarnings,
        };
        onPage(result);
        totalCharacters += text.length;
        warningCount += extractionWarnings.length;
      } finally {
        page.cleanup();
      }
    }
    if (totalCharacters < 10) throw new Error('SCANNED_PDF');
    return { pageCount: pdf.numPages, totalCharacters, warningCount };
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') throw new Error('PASSWORD_PROTECTED');
    throw error;
  } finally {
    await task.destroy();
  }
}
