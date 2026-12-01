#!/usr/bin/env node
import { MarketingEngineClient } from "../sdk/index.mjs";

const commands = new Set(["capabilities", "connections", "syncs", "observations", "memory", "analytics"]);
const [command, ...args] = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function usage() {
  console.log(`Marketing Engine read-only CLI\n\nUsage:\n  marketing-engine <capabilities|connections|syncs|observations|memory|analytics> --workspace <id> [options]\n\nOptions:\n  --kind <competitor_ad|ai_visibility|competitive_seo>\n  --start <YYYY-MM-DD> --end <YYYY-MM-DD>\n  --limit <1-100>\n\nEnvironment:\n  MARKETING_ENGINE_URL   Server origin, for example http://localhost:3000\n  MARKETING_ENGINE_TOKEN Workspace mkt_ token with analytics:read scope\n\nNo command writes data, executes arbitrary SQL, prints tokens or performs provider actions.`);
}

if (!command || command === "help" || command === "--help" || command === "-h") {
  usage();
  process.exit(0);
}
if (!commands.has(command)) {
  console.error(`Unknown command: ${command}`);
  usage();
  process.exit(2);
}
const workspaceId = Number(option("workspace"));
const baseUrl = process.env.MARKETING_ENGINE_URL;
const token = process.env.MARKETING_ENGINE_TOKEN;
if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0 || !baseUrl || !token) {
  console.error("A positive --workspace, MARKETING_ENGINE_URL and MARKETING_ENGINE_TOKEN are required.");
  process.exit(2);
}
const rawLimit = option("limit");
const limit = rawLimit === undefined ? undefined : Number(rawLimit);
try {
  const client = new MarketingEngineClient({ baseUrl, token });
  const result = await client.read(workspaceId, command, {
    kind: option("kind"),
    start: option("start"),
    end: option("end"),
    limit,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "The read-only request failed");
  process.exit(1);
}
