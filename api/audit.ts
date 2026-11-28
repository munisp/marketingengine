import { auditLogs } from "@db/pg-schema";
import { getDb } from "./queries/connection";

export async function recordAudit(input: {
  workspaceId: number;
  actorId: number | null;
  action: string;
  entityType: string;
  entityId: string | number;
  metadata?: Record<string, unknown>;
}) {
  await getDb().insert(auditLogs).values({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: input.action,
    entityType: input.entityType,
    entityId: String(input.entityId),
    metadata: input.metadata,
  });
}
