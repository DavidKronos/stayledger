export function parseCsv(input: string): string[][] {
  if (input.length > 2_000_000) throw new Error('CSV file exceeds 2 MB.');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i] ?? '';
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field.');
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter(item => item.some(value => value.trim() !== ''));
}
export function csvRowsToObjects(input: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(input);
  if (!header?.length) throw new Error('CSV must include a header row.');
  return rows.map(values => Object.fromEntries(header.map((key, index) => [key.trim(), values[index] ?? ''])));
}
export function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  const text = /^[\s]*[=+@-]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
