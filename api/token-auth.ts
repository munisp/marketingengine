import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { apiTokens } from "@db/schema";
import { getDb } from "./queries/connection";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function mintToken(): { token: string; prefix: string; tokenHash: string } {
  const token = `mkt_${randomBytes(32).toString("base64url")}`;
  return { token, prefix: token.slice(0, 12), tokenHash: hashToken(token) };
}

export async function authenticateBearer(header: string | undefined, workspaceId: number, scope: string) {
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  if (!token.startsWith("mkt_") || token.length > 100) return null;
  const row = await getDb().query.apiTokens.findFirst({
    where: and(
      eq(apiTokens.tokenHash, hashToken(token)),
      eq(apiTokens.workspaceId, workspaceId),
      isNull(apiTokens.revokedAt),
    ),
  });
  if (!row || !row.scopes.includes(scope)) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  return row;
}
