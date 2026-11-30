import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { connections, tenantCredentials } from "@db/pg-schema";
import { recordAudit } from "../audit";
import { executeAutomationRun } from "../connectivity-engine";
import { openText, sealSecret } from "../credential-vault";
import { exchangeOauthCode } from "../providers/tenant";
import {
  getDb,
  withSystemTransaction,
  withTenantTransaction,
} from "../queries/connection";

export const connectivityRoutes = new Hono();

type ClaimedGrant = {
  workspace_id: number | string;
  connection_id: number | string;
  code_verifier_ciphertext: string | null;
  return_path: string;
};
type ClaimedAutomation = {
  run_id: number | string;
  workspace_id: number | string;
  job_id: number | string;
  kind: string;
  config: Record<string, unknown> | null;
  attempt: number;
};

function positiveId(value: number | string): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function authorized(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const required = Buffer.from(expected);
  return (
    supplied.length === required.length && timingSafeEqual(supplied, required)
  );
}

connectivityRoutes.get(
  "/oauth/callback",
  bodyLimit({ maxSize: 4 * 1024, onError: c => c.body(null, 413) }),
  async c => {
    const state = c.req.query("state") ?? "";
    const code = c.req.query("code") ?? "";
    if (
      !state ||
      state.length > 256 ||
      !code ||
      code.length > 8192 ||
      c.req.query("error")
    )
      return c.redirect("/operations?oauth=failed");
    const stateHash = createHash("sha256").update(state).digest("hex");
    const claimedRow = await withSystemTransaction(null, async () => {
      const result = await getDb().execute(
        sql`SELECT * FROM consume_oauth_grant(${stateHash})`
      );
      return (result.rows as unknown as ClaimedGrant[])[0] ?? null;
    });
    const workspaceId = claimedRow ? positiveId(claimedRow.workspace_id) : null;
    const connectionId = claimedRow
      ? positiveId(claimedRow.connection_id)
      : null;
    if (!claimedRow || !workspaceId || !connectionId)
      return c.redirect("/operations?oauth=invalid_state");
    const claimed = {
      workspace_id: workspaceId,
      connection_id: connectionId,
      code_verifier_ciphertext: claimedRow.code_verifier_ciphertext,
      return_path: claimedRow.return_path.startsWith("/operations")
        ? claimedRow.return_path
        : "/operations",
    };
    let externalCallMade = false;
    try {
      const provider = await withTenantTransaction(
        { workspaceId: claimed.workspace_id, userId: null },
        async () => {
          const connection = await getDb().query.connections.findFirst({
            where: and(
              eq(connections.workspaceId, claimed.workspace_id),
              eq(connections.id, claimed.connection_id)
            ),
          });
          if (
            !connection ||
            !(["google_ads", "meta"] as string[]).includes(connection.provider)
          )
            throw new Error("OAuth provider mismatch");
          return connection.provider as "google_ads" | "meta";
        }
      );
      const codeVerifier = claimed.code_verifier_ciphertext
        ? openText(
            claimed.code_verifier_ciphertext,
            `oauth-verifier:${stateHash}`
          )
        : undefined;
      const redirectUri = `${new URL(c.req.url).origin}/api/connections/oauth/callback`;
      const token = await exchangeOauthCode(
        provider,
        { code, redirectUri, codeVerifier },
        () => {
          externalCallMade = true;
        }
      );
      if (!token.access_token)
        throw new Error("Provider returned no access token");
      await withTenantTransaction(
        { workspaceId: claimed.workspace_id, userId: null },
        async () => {
          const sealed = sealSecret(
            {
              accessToken: token.access_token,
              ...(token.refresh_token
                ? { refreshToken: token.refresh_token }
                : {}),
            },
            claimed.workspace_id,
            claimed.connection_id
          );
          await getDb()
            .insert(tenantCredentials)
            .values({
              workspaceId: claimed.workspace_id,
              connectionId: claimed.connection_id,
              ciphertext: sealed.ciphertext,
              keyVersion: sealed.keyVersion,
              scopes: token.scope?.split(" ").filter(Boolean) ?? [],
              expiresAt: token.expires_in
                ? new Date(Date.now() + token.expires_in * 1000)
                : null,
            })
            .onConflictDoUpdate({
              target: [
                tenantCredentials.workspaceId,
                tenantCredentials.connectionId,
              ],
              set: {
                ciphertext: sealed.ciphertext,
                keyVersion: sealed.keyVersion,
                scopes: token.scope?.split(" ").filter(Boolean) ?? [],
                expiresAt: token.expires_in
                  ? new Date(Date.now() + token.expires_in * 1000)
                  : null,
                revokedAt: null,
                updatedAt: new Date(),
              },
            });
          await getDb()
            .update(connections)
            .set({ status: "action_required" })
            .where(
              and(
                eq(connections.workspaceId, claimed.workspace_id),
                eq(connections.id, claimed.connection_id)
              )
            );
          await recordAudit({
            workspaceId: claimed.workspace_id,
            actorId: null,
            action: "connection.oauth_completed",
            entityType: "connection",
            entityId: claimed.connection_id,
            metadata: {
              provider,
              externalCallMade,
              connectionTestRequired: true,
            },
          });
        }
      );
      return c.redirect(
        `${claimed.return_path}?oauth=authorized&provider=${provider}`
      );
    } catch {
      await withTenantTransaction(
        { workspaceId: claimed.workspace_id, userId: null },
        async () => {
          await getDb()
            .update(connections)
            .set({ status: "error" })
            .where(
              and(
                eq(connections.workspaceId, claimed.workspace_id),
                eq(connections.id, claimed.connection_id)
              )
            );
          await recordAudit({
            workspaceId: claimed.workspace_id,
            actorId: null,
            action: "connection.oauth_failed",
            entityType: "connection",
            entityId: claimed.connection_id,
            metadata: { credentialStored: false, externalCallMade },
          });
        }
      );
      return c.redirect(`${claimed.return_path}?oauth=failed`);
    }
  }
);

connectivityRoutes.post(
  "/automation/run-due",
  bodyLimit({ maxSize: 4 * 1024, onError: c => c.body(null, 413) }),
  async c => {
    const token = process.env.AUTOMATION_INTERNAL_TOKEN?.trim();
    if (!token)
      return c.json(
        {
          status: "blocked",
          message: "AUTOMATION_INTERNAL_TOKEN is not configured",
        },
        503
      );
    if (!authorized(c.req.header("authorization"), token))
      return c.json({ status: "unauthorized" }, 401);
    const claimed = await withSystemTransaction(null, async () => {
      const result = await getDb().execute(
        sql`SELECT * FROM claim_due_automation_jobs(5)`
      );
      return result.rows as unknown as ClaimedAutomation[];
    });
    const outcomes = [];
    for (const run of claimed) {
      const runId = positiveId(run.run_id);
      const workspaceId = positiveId(run.workspace_id);
      const jobId = positiveId(run.job_id);
      if (!runId || !workspaceId || !jobId) {
        outcomes.push({
          runId: String(run.run_id),
          jobId: String(run.job_id),
          status: "failed",
          message: "The scheduler returned an invalid BIGINT identifier",
        });
        continue;
      }
      const result = await withTenantTransaction(
        { workspaceId, userId: null },
        () => executeAutomationRun(runId, workspaceId)
      );
      outcomes.push({
        runId,
        jobId,
        status: result?.status ?? "failed",
        message: result?.message ?? "No result",
      });
    }
    return c.json({ status: "completed", claimed: claimed.length, outcomes });
  }
);
