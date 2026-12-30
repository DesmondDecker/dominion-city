import { memberFieldForHeader, parseMemberRecords } from './parseMemberCsv';

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function excelDateToIso(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return { value: value.toISOString().slice(0, 10) };
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value < 1 || value > 2_958_465) return { value: String(value) };
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86_400_000);
    return { value: Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10) };
  }
  const text = String(value ?? '').trim();
  if (!text) return { value: '' };
  if (isIsoDate(text)) return { value: text };

  const dayFirst = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (dayFirst) {
    const day = Number(dayFirst[1]);
    const month = Number(dayFirst[2]);
    const rawYear = Number(dayFirst[3]);
    const year = dayFirst[3].length === 2 ? (rawYear < 50 ? 2000 + rawYear : 1900 + rawYear) : rawYear;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      day >= 1 && day <= 31 &&
      month >= 1 && month <= 12 &&
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      return { value: date.toISOString().slice(0, 10) };
    }
    return { value: text };
  }
  return { value: '', warning: 'date of birth was not recognized and was left blank' };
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
  const warnings = [];
  const records = sheetRows
    .map((cells, index) => ({
      line: index + 1,
      cells: Array.from({ length: Math.max(sheetRows[0]?.length || 0, cells?.length || 0) }, (_, cellIndex) => {
        const value = cells?.[cellIndex];
        if (index > 0 && dateColumns.has(cellIndex)) {
          const parsed = excelDateToIso(value);
          if (parsed.warning) warnings.push(`Row ${index + 1}: ${parsed.warning}.`);
          return parsed.value;
        }
        return value == null ? '' : String(value).trim();
      }),
    }))
    .filter(({ cells }) => cells.some(Boolean));
  return { ...parseMemberRecords(records), warnings };
}

export async function parseMemberExcel(file) {
  const { readSheet } = await import('read-excel-file/browser');
  const sheetRows = await readSheet(file);
  return parseMemberExcelRows(sheetRows);
}
