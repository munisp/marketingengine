import type { PaymentMethod } from "@contracts/launchpad";

export type OfflineSaleDraft = {
  clientDraftId: string;
  saleReference: string;
  saleDate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  paymentReference: string;
  customerReference: string;
  campaignId: number | null;
  description: string;
  createdAt: string;
  conflict: string | null;
};

const MAX_DRAFTS = 25;
const MAX_STORAGE_CHARS = 200_000;

function storageKey(workspaceId: number, profileId: number) {
  return `marketing-engine.offline-sales.${workspaceId}.${profileId}`;
}

function validDraft(value: unknown): value is OfflineSaleDraft {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<OfflineSaleDraft>;
  return typeof row.clientDraftId === "string"
    && /^[0-9a-f-]{36}$/i.test(row.clientDraftId)
    && typeof row.saleReference === "string" && row.saleReference.length <= 120
    && typeof row.saleDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.saleDate)
    && typeof row.amount === "string" && row.amount.length <= 40
    && typeof row.paymentMethod === "string"
    && typeof row.paymentReference === "string" && row.paymentReference.length <= 160
    && typeof row.customerReference === "string" && row.customerReference.length <= 120
    && (row.campaignId === null || (Number.isSafeInteger(row.campaignId) && Number(row.campaignId) > 0))
    && typeof row.description === "string" && row.description.length <= 500
    && typeof row.createdAt === "string"
    && (row.conflict === null || typeof row.conflict === "string");
}

export function loadOfflineSaleDrafts(workspaceId: number, profileId: number): OfflineSaleDraft[] {
  try {
    const raw = window.localStorage.getItem(storageKey(workspaceId, profileId));
    if (!raw || raw.length > MAX_STORAGE_CHARS) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(validDraft).slice(0, MAX_DRAFTS) : [];
  } catch {
    return [];
  }
}

export function saveOfflineSaleDrafts(workspaceId: number, profileId: number, drafts: OfflineSaleDraft[]) {
  if (drafts.length > MAX_DRAFTS) throw new Error(`This device outbox is limited to ${MAX_DRAFTS} unresolved drafts. Synchronize or review existing drafts first.`);
  const serialized = JSON.stringify(drafts);
  if (serialized.length > MAX_STORAGE_CHARS) throw new Error("The device outbox is full. Synchronize or review existing drafts before adding more.");
  window.localStorage.setItem(storageKey(workspaceId, profileId), serialized);
}
