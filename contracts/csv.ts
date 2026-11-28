export type CsvMetricRow = {
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
  ltvRevenue: number;
};

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field.trim());
      field = "";
    } else if (char === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") field += char;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field");
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

const requiredHeaders = ["date", "spend", "impressions", "clicks", "conversions", "revenue"] as const;

function numberCell(value: string | undefined, header: string, line: number, integer = false): number {
  const number = Number(value ?? "");
  if (value === undefined || value === "" || !Number.isFinite(number) || number < 0 || (integer && !Number.isInteger(number))) {
    throw new Error(`Line ${line}: ${header} must be a non-negative ${integer ? "integer" : "number"}`);
  }
  if (number > 1_000_000_000_000) throw new Error(`Line ${line}: ${header} exceeds the supported limit`);
  return number;
}

export function parsePerformanceCsv(text: string): CsvMetricRow[] {
  if (text.length > 5_000_000) throw new Error("CSV imports are limited to 5 MB");
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("CSV must contain a header and at least one data row");
  if (rows.length > 5001) throw new Error("CSV imports are limited to 5,000 data rows");
  const headers = rows[0]!.map((header) => header.toLowerCase());
  for (const required of requiredHeaders) {
    if (!headers.includes(required)) throw new Error(`Missing required column: ${required}`);
  }
  const get = (row: string[], key: string) => row[headers.indexOf(key.toLowerCase())];
  return rows.slice(1).map((row, index) => {
    const line = index + 2;
    const date = get(row, "date") ?? "";
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new Error(`Line ${line}: date must be a valid YYYY-MM-DD calendar date`);
    }
    return {
      date,
      spend: numberCell(get(row, "spend"), "spend", line),
      impressions: numberCell(get(row, "impressions"), "impressions", line, true),
      clicks: numberCell(get(row, "clicks"), "clicks", line, true),
      conversions: numberCell(get(row, "conversions"), "conversions", line),
      revenue: numberCell(get(row, "revenue"), "revenue", line),
      ltvRevenue: numberCell(get(row, "ltvRevenue") || get(row, "revenue"), "ltvRevenue", line),
    };
  });
}
