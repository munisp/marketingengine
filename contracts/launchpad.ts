import { parseCsv } from "./csv";
import type { AdvertisingGuide, DraftAdPlanView, GrowthPlatformGuide } from "./growth-catalog";
import { mailingListGuide } from "./growth-catalog";

export const paymentMethods = [
  "cash",
  "pos",
  "transfer",
  "paystack",
  "flutterwave",
  "stripe",
  "mb_way",
  "multibanco",
  "other",
] as const;

export type PaymentMethod = (typeof paymentMethods)[number];
export type SettlementStatus = "not_required" | "pending" | "matched" | "mismatch";
export type PaymentSettlementStatus = "unmatched" | "matched" | "mismatch";

export type LaunchpadSaleInput = {
  saleReference: string;
  saleDate: string;
  amountMinor: number;
  currency: string;
  paymentMethod: PaymentMethod;
  paymentReference: string | null;
  customerReference: string;
  campaignId: number | null;
  description: string;
};

export type LaunchpadSettlementInput = {
  settlementReference: string;
  settlementDate: string;
  amountMinor: number;
  feeMinor: number;
  currency: string;
  provider: string;
  paymentReference: string;
};

export type LaunchpadSummary = {
  currency: string;
  saleCount: number;
  recordedSalesMinor: number;
  campaignSalesMinor: number;
  matchedSettlementMinor: number;
  providerFeesMinor: number;
  pendingSalesMinor: number;
  mismatchSalesMinor: number;
  exceptionCount: number;
  handoffsPrepared: number;
  handoffLinksClicked: number;
  checklistCompleted: number;
  checklistTotal: number;
  // A return ratio is deliberately absent: launchpad revenue and existing
  // workspace analytics may use different currencies and cost bases.
  roas: null;
};

export type LaunchpadProfileView = {
  id: number;
  countryCode: string;
  domainId: string;
  currency: string;
  businessName: string;
  location: string;
  checklist: Record<string, boolean>;
  liteMode: boolean;
  status: "active" | "paused";
  activatedAt?: Date | string | null;
  /** The business's own WhatsApp hand-off message; null means the category's default is used. */
  handoffTemplate?: string | null;
};

export type LaunchpadSaleView = {
  id: number;
  saleReference: string;
  saleDate: string;
  amountMinor: number;
  currency: string;
  paymentMethod: PaymentMethod;
  paymentReference: string | null;
  customerReference: string;
  campaignId: number | null;
  source: "manual" | "csv" | "seed" | "stripe";
  settlementStatus: SettlementStatus;
  description: string;
};

export type LaunchpadSettlementView = {
  id: number;
  settlementReference: string;
  settlementDate: string;
  amountMinor: number;
  feeMinor: number;
  currency: string;
  provider: string;
  paymentReference: string;
  status: PaymentSettlementStatus;
  matchReason: string | null;
  source: "csv" | "seed" | "stripe";
};

export type LaunchpadHandoffView = {
  id: number;
  customerName: string;
  phoneE164: string;
  enquiryContext: string;
  message: string;
  status: "prepared" | "link_clicked";
  externalCallMade: boolean;
  handoffUrl: string;
};

export type LaunchpadListView = {
  profile: LaunchpadProfileView | null;
  profiles: LaunchpadProfileView[];
  campaigns: Array<{ id: number; name: string; channel: string }>;
  sales: LaunchpadSaleView[];
  settlements: LaunchpadSettlementView[];
  handoffs: LaunchpadHandoffView[];
  summary: LaunchpadSummary;
  liteMode: boolean;
  growth: {
    guides: GrowthPlatformGuide[];
    advertising: AdvertisingGuide[];
    plans: DraftAdPlanView[];
    mailingList: typeof mailingListGuide;
  };
  external: {
    livePaymentSync: false;
    whatsappDelivery: false;
    fxConversion: false;
    externalAccountsConnected: false;
    externalCampaignsCreated: false;
    performanceGuaranteed: false;
  };
};

export const salesCsvHeaders = [
  "sale_reference",
  "sale_date",
  "amount",
  "currency",
  "payment_method",
  "payment_reference",
  "customer_reference",
  "campaign_id",
  "description",
] as const;

export const settlementCsvHeaders = [
  "settlement_reference",
  "settlement_date",
  "amount",
  "fee",
  "currency",
  "provider",
  "payment_reference",
] as const;

export const launchpadMeasureDefinitions = [
  { label: "Recorded sales", definition: "Gross sales entered manually or imported into this market ledger. It is not settled cash or profit." },
  { label: "Campaign-linked sales", definition: "Recorded sales with a workspace campaign ID. This is an operational attribution label, not proof of incrementality." },
  { label: "Matched settlements", definition: "Net settlement rows whose payment reference matches a sale and whose net amount plus fee equals the sale's gross amount." },
  { label: "Provider fees", definition: "Fees supplied in settlement imports. No fee is inferred when a provider omits it." },
  { label: "Pending sales", definition: "Non-cash sales without a deterministic settlement match." },
  { label: "Exceptions", definition: "Mismatch and unmatched ledger rows requiring human review. A mismatched sale and its settlement are separate exception rows." },
  { label: "Handoffs prepared", definition: "User-reviewed WhatsApp deep links created locally. This does not prove that a message was sent, delivered, read, or became an enquiry." },
  { label: "Return ratio", definition: "Not calculated in the market launchpad. Combine costs and sales only when their currency, period and attribution basis are explicitly aligned." },
] as const;

function validDate(value: string, line: number): string {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`Line ${line}: date must be a valid YYYY-MM-DD calendar date`);
  }
  return value;
}

export function amountToMinor(value: string | number, field = "amount", allowZero = false): number {
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error(`${field} must be a plain positive amount with at most two decimals`);
  const [whole, fraction = ""] = text.split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor < 0 || (!allowZero && minor === 0) || minor > 1_000_000_000_000_00) {
    throw new Error(`${field} is outside the supported range`);
  }
  return minor;
}

function requiredText(value: string | undefined, field: string, line: number, max = 160): string {
  const text = value?.trim() ?? "";
  if (!text || text.length > max) throw new Error(`Line ${line}: ${field} is required and must be at most ${max} characters`);
  return text;
}

function optionalText(value: string | undefined, max = 240): string {
  const text = value?.trim() ?? "";
  if (text.length > max) throw new Error(`${text.slice(0, 30)}… exceeds ${max} characters`);
  return text;
}

function tableRows(text: string) {
  if (text.length > 5_000_000) throw new Error("CSV imports are limited to 5 MB");
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("CSV must contain a header and at least one data row");
  if (rows.length > 5001) throw new Error("CSV imports are limited to 5,000 data rows");
  const headers = rows[0]!.map((header) => header.toLowerCase());
  const get = (row: string[], key: string) => row[headers.indexOf(key)];
  return { rows: rows.slice(1), headers, get };
}

function requireHeaders(headers: string[], required: readonly string[]) {
  for (const header of required) if (!headers.includes(header)) throw new Error(`Missing required column: ${header}`);
}

export function parseSalesCsv(text: string, expectedCurrency: string): LaunchpadSaleInput[] {
  const { rows, headers, get } = tableRows(text);
  requireHeaders(headers, ["sale_reference", "sale_date", "amount", "payment_method"]);
  return rows.map((row, index) => {
    const line = index + 2;
    const currency = (get(row, "currency") || expectedCurrency).toUpperCase();
    if (currency !== expectedCurrency) throw new Error(`Line ${line}: currency must be ${expectedCurrency}; no FX conversion is performed`);
    const paymentMethod = requiredText(get(row, "payment_method"), "payment_method", line, 30) as PaymentMethod;
    if (!paymentMethods.includes(paymentMethod)) throw new Error(`Line ${line}: unsupported payment_method ${paymentMethod}`);
    const saleReference = requiredText(get(row, "sale_reference"), "sale_reference", line, 120);
    const paymentReference = optionalText(get(row, "payment_reference"), 160) || null;
    if (paymentMethod === "cash" && paymentReference) throw new Error(`Line ${line}: cash sales must not have a payment_reference`);
    const campaignText = optionalText(get(row, "campaign_id"), 30);
    const campaignId = campaignText ? Number(campaignText) : null;
    if (campaignId !== null && (!Number.isSafeInteger(campaignId) || campaignId <= 0)) throw new Error(`Line ${line}: campaign_id must be a positive integer`);
    try {
      return {
        saleReference,
        saleDate: validDate(get(row, "sale_date") ?? "", line),
        amountMinor: amountToMinor(requiredText(get(row, "amount"), "amount", line, 40)),
        currency,
        paymentMethod,
        paymentReference,
        customerReference: optionalText(get(row, "customer_reference"), 120) || "not_recorded",
        campaignId,
        description: optionalText(get(row, "description"), 500),
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Line ")) throw error;
      throw new Error(`Line ${line}: ${error instanceof Error ? error.message : "invalid row"}`);
    }
  });
}

export function parseSettlementsCsv(text: string, expectedCurrency: string): LaunchpadSettlementInput[] {
  const { rows, headers, get } = tableRows(text);
  requireHeaders(headers, ["settlement_reference", "settlement_date", "amount", "provider", "payment_reference"]);
  return rows.map((row, index) => {
    const line = index + 2;
    const currency = (get(row, "currency") || expectedCurrency).toUpperCase();
    if (currency !== expectedCurrency) throw new Error(`Line ${line}: currency must be ${expectedCurrency}; no FX conversion is performed`);
    try {
      return {
        settlementReference: requiredText(get(row, "settlement_reference"), "settlement_reference", line, 120),
        settlementDate: validDate(get(row, "settlement_date") ?? "", line),
        amountMinor: amountToMinor(requiredText(get(row, "amount"), "amount", line, 40)),
        feeMinor: amountToMinor(get(row, "fee") || "0", "fee", true),
        currency,
        provider: requiredText(get(row, "provider"), "provider", line, 100),
        paymentReference: requiredText(get(row, "payment_reference"), "payment_reference", line, 160),
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Line ")) throw error;
      throw new Error(`Line ${line}: ${error instanceof Error ? error.message : "invalid row"}`);
    }
  });
}

export function normalizePhone(value: string): string {
  const normalized = value.trim().replace(/[\s()-]/g, "");
  if (!/^\+[1-9]\d{6,14}$/.test(normalized)) throw new Error("Use an international phone number such as +2348012345678 or +351912345678");
  return normalized;
}

export const handoffPlaceholders = ["customer_name", "business_name", "location", "enquiry"] as const;

/** Placeholders in a hand-off message that the app cannot fill; empty when the message is usable. */
export function unknownHandoffPlaceholders(template: string): string[] {
  const known = new Set<string>(handoffPlaceholders);
  return [...template.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((match) => match[1]!).filter((key) => !known.has(key));
}

export function fillHandoffTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_, key: string, offset: number) => {
    let value = values[key]?.trim() || "not provided";
    // "You described: {{enquiry}}." with an enquiry that already ends in a full stop gave "..".
    if (/^[.!?,;:]/.test(template.slice(offset + key.length + 4))) value = value.replace(/[.!?,;:]+$/, "");
    return value;
  });
}

export function whatsappHandoffUrl(phone: string, message: string): string {
  return `https://wa.me/${normalizePhone(phone).slice(1)}?text=${encodeURIComponent(message)}`;
}

export function csvTemplate(headers: readonly string[], example: readonly string[]): string {
  const quote = (value: string) => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return `${headers.map(quote).join(",")}\n${example.map(quote).join(",")}\n`;
}
