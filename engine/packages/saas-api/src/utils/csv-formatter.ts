export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Spreadsheet formula injection: a lead-controlled cell starting with
  // =, +, -, @ (optionally after whitespace/tab/CR, which some parsers
  // strip) can execute as a formula when the export is opened. Prefix
  // with an apostrophe so it renders as inert text. Plain negative
  // numbers are data, not formulas, and stay untouched.
  if (/^[\t\r ]*[=+@]/.test(str) || (/^[\t\r ]*-/.test(str) && !/^-\d+(\.\d+)?$/.test(str.trim()))) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [
    headers.map(escapeCsvField).join(','),
    ...rows.map(row => row.map(escapeCsvField).join(',')),
  ];
  return lines.join('\r\n');
}

export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { current += '"'; i++; }
        else inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}
