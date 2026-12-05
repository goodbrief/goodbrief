type CsvCell = string | number | boolean | null | undefined;

function csvCell(value: CsvCell): string {
  let text = String(value ?? "");
  if (typeof value === "string" && /^[\s\p{Cc}\p{Cf}]*[=+\-@\t\r]/u.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function writeCsv(rows: CsvCell[][]): string {
  return rows.map(row => row.map(csvCell).join(",")).join("\r\n");
}
