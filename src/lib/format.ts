export const money = (value: number, currency = "USD", compact = false) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    maximumFractionDigits: compact ? 1 : 0,
  }).format(value);

export const number = (value: number, compact = false) =>
  new Intl.NumberFormat("en-US", { notation: compact ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);

export const percent = (value: number | null, digits = 1) =>
  value === null ? "—" : `${(value * 100).toFixed(digits)}%`;

export const multiple = (value: number | null) => value === null ? "—" : `${value.toFixed(2)}×`;

export const change = (value: number | null) => {
  if (value === null) return "No comparison";
  const sign = value > 0 ? "+" : "";
  return `${sign}${(value * 100).toFixed(1)}% vs prior`;
};

export const dateLabel = (value: string | Date | null | undefined) => {
  if (!value) return "Not available";
  const date = typeof value === "string" ? new Date(value.length === 10 ? `${value}T12:00:00Z` : value) : value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(date);
};

export const titleCase = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
