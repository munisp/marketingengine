import type { RevenueWorkspaceView } from "@contracts/revenue-assurance";

export type RevenueData = RevenueWorkspaceView;

export function revenueMoney(minor: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}
