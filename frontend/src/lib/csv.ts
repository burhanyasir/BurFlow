// CSV export escaping, mirror of the API's utils/csv-formatter.ts
// (keep in sync). Spreadsheet formula injection: a cell starting with
// =, +, -, @ (optionally after whitespace/tab/CR, which some parsers
// strip) can execute as a formula when the export is opened — lead /
// visitor / member-controlled names and details reach these exports.
// Prefix with an apostrophe so it renders as inert text. Plain
// negative numbers are data, not formulas, and stay untouched.
export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[\t\r ]*[=+@]/.test(str) || (/^[\t\r ]*-/.test(str) && !/^-\d+(\.\d+)?$/.test(str.trim()))) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [
    headers.map(escapeCsvField).join(','),
    ...rows.map((row) => row.map(escapeCsvField).join(',')),
  ].join('\r\n');
}
