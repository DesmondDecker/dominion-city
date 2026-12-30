import { memberFieldForHeader, parseMemberRecords } from './parseMemberCsv';

function excelDateToIso(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 2_958_465) {
    return String(value ?? '');
  }
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86_400_000);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

export function parseMemberExcelRows(sheetRows) {
  if (!Array.isArray(sheetRows) || sheetRows.length < 2) {
    throw new Error('Excel workbook must include a header row and at least one member.');
  }
  const dateColumns = new Set(
    (sheetRows[0] || [])
      .map((header, index) => memberFieldForHeader(header) === 'dateOfBirth' ? index : -1)
      .filter((index) => index >= 0)
  );
  const records = sheetRows
    .map((cells, index) => ({
      line: index + 1,
      cells: Array.from({ length: Math.max(sheetRows[0]?.length || 0, cells?.length || 0) }, (_, cellIndex) => {
        const value = cells?.[cellIndex];
        if (dateColumns.has(cellIndex) && value instanceof Date) return excelDateToIso(value);
        if (dateColumns.has(cellIndex) && typeof value === 'number') return excelDateToIso(value);
        return value == null ? '' : String(value).trim();
      }),
    }))
    .filter(({ cells }) => cells.some(Boolean));
  return parseMemberRecords(records);
}

export async function parseMemberExcel(file) {
  const { readSheet } = await import('read-excel-file/browser');
  const sheetRows = await readSheet(file);
  return parseMemberExcelRows(sheetRows);
}
