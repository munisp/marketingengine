export type PublicApiVersion = "2026-12-01";
export type PublicApiSection = "capabilities" | "connections" | "syncs" | "observations" | "memory" | "analytics";
export type ObservationKind = "competitor_ad" | "ai_visibility" | "competitive_seo";
export type ReadOptions = {
  kind?: ObservationKind;
  start?: string;
  end?: string;
  limit?: number;
  timeoutMs?: number;
};
export type PublicApiEnvelope<T = unknown> = {
  apiVersion: PublicApiVersion;
  workspaceId: number;
  section: PublicApiSection;
  data: T;
  kind?: ObservationKind;
  start?: string;
  end?: string;
  limit?: number;
};
export type MarketingEngineClientOptions = {
  baseUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
};
export declare class MarketingEngineClient {
  constructor(options: MarketingEngineClientOptions);
  read<T = unknown>(workspaceId: number, section: PublicApiSection, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
  capabilities<T = unknown>(workspaceId: number, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
  connections<T = unknown>(workspaceId: number, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
  syncs<T = unknown>(workspaceId: number, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
  observations<T = unknown>(workspaceId: number, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
  memory<T = unknown>(workspaceId: number, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
  analytics<T = unknown>(workspaceId: number, options?: ReadOptions): Promise<PublicApiEnvelope<T>>;
}
export declare const publicApiVersion: PublicApiVersion;
