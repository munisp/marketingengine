export const PUBLIC_API_VERSION = "2026-12-01" as const;

export type PublicApiSection = "capabilities" | "connections" | "syncs" | "observations" | "memory" | "analytics" | "postiz_channels" | "social_posts" | "social_metrics";

export const firstPartyPlugins = [
  {
    key: "warehouse-readonly",
    name: "Warehouse Read Only",
    version: "1.0.0",
    description: "Structured analytics, schema discovery, connection freshness and sync evidence.",
    scopes: ["analytics:read"],
    tools: ["warehouse.query", "warehouse.explore_schema", "warehouse.list_sync_runs"],
  },
  {
    key: "intelligence-observer",
    name: "Intelligence Observer",
    version: "1.0.0",
    description: "Dated competitor-ad, AI-visibility and competitive-SEO observations with source evidence.",
    scopes: ["analytics:read"],
    tools: ["intelligence.list_observations"],
  },
  {
    key: "workspace-memory",
    name: "Workspace Memory",
    version: "1.0.0",
    description: "Inspectable, tenant-scoped memory records; no hidden vector store or implicit writes.",
    scopes: ["analytics:read"],
    tools: ["workspace.recall"],
  },
  {
    key: "postiz-readonly",
    name: "Postiz Read Only",
    version: "1.0.0",
    description: "Discovered channels, approval-gated post states and dated provider observations; no upload, scheduling, publishing or deletion tools.",
    scopes: ["analytics:read"],
    tools: ["postiz.list_channels", "social.list_posts", "social.list_metrics"],
  },
  {
    key: "slack-readonly",
    name: "Slack Read Only",
    version: "1.0.0",
    description: "Signed Slack slash-command reads bound to one Slack team and one tenant workspace.",
    scopes: ["analytics:read"],
    tools: ["workspace.recall", "warehouse.query", "intelligence.list_observations"],
  },
] as const;

export const runtimeTemplates = [
  {
    key: "connector-sync",
    name: "Managed connector sync",
    version: "1.0.0",
    description: "Runs only the built-in bounded connector adapters with brokered tenant credentials.",
    allowedActions: ["connector_sync"],
    policy: {
      arbitraryCode: false,
      network: "provider_allowlist",
      filesystem: "ephemeral",
      secrets: "server_brokered_never_in_environment",
      maxDurationSeconds: 300,
      maxMemoryMb: 512,
      maxCpu: 1,
      automaticRetries: 0,
    },
  },
  {
    key: "creative-transcript-qa",
    name: "Creative transcript QA",
    version: "1.0.0",
    description: "Validates supplied transcripts against expected scripts without executing uploaded media or code.",
    allowedActions: ["transcript_qa"],
    policy: {
      arbitraryCode: false,
      network: "none",
      filesystem: "ephemeral",
      secrets: "none",
      maxDurationSeconds: 60,
      maxMemoryMb: 256,
      maxCpu: 1,
      automaticRetries: 0,
    },
  },
] as const;

export function findRuntimeTemplate(key: string) {
  return runtimeTemplates.find(template => template.key === key);
}

export function findFirstPartyPlugin(key: string) {
  return firstPartyPlugins.find(plugin => plugin.key === key);
}
