import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  connectorDeadLetters,
  crmLeads,
  crmProviderLinks,
  crmSyncOperations,
  type Connection,
} from "@db/pg-schema";
import {
  listHubSpotContacts,
  upsertHubSpotContact,
  type HubSpotContact,
} from "./providers/hubspot";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const validDate = (value: unknown) => {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export async function pushLeadToHubSpot(input: {
  workspaceId: number;
  leadId: number;
  connectionId: number;
  actorId: number;
  privacyReviewConfirmed: boolean;
  idempotencyKey: string;
}) {
  const db = getDb();
  const lead = await db.query.crmLeads.findFirst({
    where: and(
      eq(crmLeads.workspaceId, input.workspaceId),
      eq(crmLeads.id, input.leadId)
    ),
  });
  if (!lead)
    throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
  const { connection, secret } = await requireTenantSecret(
    input.workspaceId,
    input.connectionId
  );
  if (connection.provider !== "hubspot")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a HubSpot connection",
    });
  if (!secret.accessToken)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "HubSpot requires a tenant-owned access token",
    });
  const email = lead.email?.trim().toLowerCase() ?? "";
  const phone = lead.phoneE164?.trim() ?? "";
  const [firstname = "", ...nameRest] = lead.customerName.trim().split(/\s+/);
  const properties = Object.fromEntries(
    Object.entries({
      email,
      ...(phone ? { phone } : {}),
      ...(firstname ? { firstname } : {}),
      ...(nameRest.length
        ? { lastname: nameRest.join(" ").slice(0, 160) }
        : {}),
      lifecyclestage: "lead",
    }).filter(([, value]) => value)
  );
  const payloadHash = sha256(JSON.stringify(properties));
  const existing = await db.query.crmSyncOperations.findFirst({
    where: and(
      eq(crmSyncOperations.workspaceId, input.workspaceId),
      eq(crmSyncOperations.connectionId, input.connectionId),
      eq(crmSyncOperations.idempotencyKey, input.idempotencyKey)
    ),
  });
  if (existing) {
    if (
      existing.leadId !== input.leadId ||
      existing.payloadHash !== payloadHash
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "This idempotency key was already used for a different CRM write",
      });
    }
    return {
      operationId: existing.id,
      status: existing.status,
      externalCallMade: existing.externalCallMade,
      providerAccepted: existing.providerAccepted,
      externalId: existing.externalId,
      idempotent: true,
      message:
        existing.failureReason ||
        "Existing CRM operation returned without another provider request.",
    };
  }
  if (
    !input.privacyReviewConfirmed ||
    !email ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    const reason = !input.privacyReviewConfirmed
      ? "Confirm that this CRM transfer has a lawful privacy basis and matches the contact's expectations"
      : "A valid email is required for HubSpot email-based upsert";
    const [blocked] = await db
      .insert(crmSyncOperations)
      .values({
        workspaceId: input.workspaceId,
        leadId: input.leadId,
        connectionId: input.connectionId,
        direction: "outbound",
        status: "blocked",
        idempotencyKey: input.idempotencyKey,
        payloadHash,
        failureReason: reason,
        createdBy: input.actorId,
        completedAt: new Date(),
      })
      .returning();
    return {
      operationId: blocked.id,
      status: "blocked" as const,
      externalCallMade: false,
      providerAccepted: false,
      externalId: null,
      idempotent: false,
      message: reason,
    };
  }

  const [operation] = await db
    .insert(crmSyncOperations)
    .values({
      workspaceId: input.workspaceId,
      leadId: input.leadId,
      connectionId: input.connectionId,
      direction: "outbound",
      status: "running",
      idempotencyKey: input.idempotencyKey,
      payloadHash,
      createdBy: input.actorId,
    })
    .returning();
  let externalCallMade = false;
  try {
    const accepted = await upsertHubSpotContact({
      accessToken: secret.accessToken,
      email,
      properties,
      onExternalCall: () => {
        externalCallMade = true;
      },
    });
    await db
      .update(crmSyncOperations)
      .set({
        status: "accepted",
        externalCallMade,
        providerAccepted: true,
        externalId: accepted.id,
        completedAt: new Date(),
      })
      .where(
        and(
          eq(crmSyncOperations.workspaceId, input.workspaceId),
          eq(crmSyncOperations.id, operation.id)
        )
      );
    await db
      .insert(crmProviderLinks)
      .values({
        workspaceId: input.workspaceId,
        leadId: input.leadId,
        connectionId: input.connectionId,
        provider: "hubspot",
        externalId: accepted.id,
        payloadHash,
        externalUpdatedAt: validDate(accepted.updatedAt),
        lastOutboundAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          crmProviderLinks.workspaceId,
          crmProviderLinks.leadId,
          crmProviderLinks.connectionId,
        ],
        set: {
          externalId: accepted.id,
          payloadHash,
          externalUpdatedAt: validDate(accepted.updatedAt),
          lastOutboundAt: new Date(),
          updatedAt: new Date(),
        },
      });
    return {
      operationId: operation.id,
      status: "accepted" as const,
      externalCallMade,
      providerAccepted: true,
      externalId: accepted.id,
      idempotent: false,
      message:
        "HubSpot accepted the contact upsert. This is not delivery, engagement, a sale, or marketing permission.",
    };
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : "HubSpot synchronization failed";
    await db
      .update(crmSyncOperations)
      .set({
        status: "failed",
        externalCallMade,
        failureReason: reason.slice(0, 2000),
        completedAt: new Date(),
      })
      .where(
        and(
          eq(crmSyncOperations.workspaceId, input.workspaceId),
          eq(crmSyncOperations.id, operation.id)
        )
      );
    return {
      operationId: operation.id,
      status: "failed" as const,
      externalCallMade,
      providerAccepted: false,
      externalId: null,
      idempotent: false,
      message: `${reason} No automatic retry was attempted.`,
    };
  }
}

function normalizeInboundContact(row: HubSpotContact, workspaceId: number) {
  if (typeof row.id !== "string" || !/^\d+$/.test(row.id)) return null;
  const email = text(row.properties?.email, 320).toLowerCase();
  const phone = text(row.properties?.phone, 16);
  if (
    (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) &&
    !/^\+[1-9]\d{7,14}$/.test(phone)
  )
    return null;
  const fullName =
    `${text(row.properties?.firstname, 80)} ${text(row.properties?.lastname, 80)}`.trim();
  const contact = email || phone;
  const normalized = {
    email: email || null,
    phone: phone || null,
    customerName: fullName || `HubSpot contact ${row.id}`,
    message: text(row.properties?.message, 4000),
    externalUpdatedAt: validDate(
      row.properties?.hs_lastmodifieddate ?? row.updatedAt
    ),
  };
  return {
    externalId: row.id,
    normalized,
    leadReference: `hubspot:${row.id}`,
    contactHash: sha256(`${workspaceId}:${contact.toLowerCase()}`),
    submissionHash: sha256(`hubspot-contact:${row.id}`),
    payloadHash: sha256(JSON.stringify(normalized)),
  };
}

export async function synchronizeHubSpotContacts(input: {
  workspaceId: number;
  connection: Connection;
  accessToken: string;
  runId: number;
  onExternalCall: () => void;
}) {
  const db = getDb();
  let rowsRead = 0;
  let rowsWritten = 0;
  let pagesRead = 0;
  let after: string | undefined;
  let hasMore = false;
  for (let page = 0; page < 5; page += 1) {
    const result = await listHubSpotContacts({
      accessToken: input.accessToken,
      after,
      onExternalCall: input.onExternalCall,
    });
    const rows = Array.isArray(result.results) ? result.results : [];
    pagesRead += 1;
    for (const row of rows) {
      rowsRead += 1;
      const normalized = normalizeInboundContact(row, input.workspaceId);
      if (!normalized) {
        await db.insert(connectorDeadLetters).values({
          workspaceId: input.workspaceId,
          connectionId: input.connection.id,
          syncRunId: input.runId,
          externalReference:
            typeof row.id === "string" ? row.id.slice(0, 255) : null,
          payload: { resource: "hubspot_contact" },
          reason:
            "Required HubSpot ID or contact fields failed validation; no CRM lead was written",
        });
        continue;
      }
      let link = await db.query.crmProviderLinks.findFirst({
        where: and(
          eq(crmProviderLinks.workspaceId, input.workspaceId),
          eq(crmProviderLinks.connectionId, input.connection.id),
          eq(crmProviderLinks.externalId, normalized.externalId)
        ),
      });
      let lead = link
        ? await db.query.crmLeads.findFirst({
            where: and(
              eq(crmLeads.workspaceId, input.workspaceId),
              eq(crmLeads.id, link.leadId)
            ),
          })
        : await db.query.crmLeads.findFirst({
            where: and(
              eq(crmLeads.workspaceId, input.workspaceId),
              eq(crmLeads.leadReference, normalized.leadReference)
            ),
          });
      if (!lead) {
        const [inserted] = await db
          .insert(crmLeads)
          .values({
            workspaceId: input.workspaceId,
            leadReference: normalized.leadReference,
            customerName: normalized.normalized.customerName,
            email: normalized.normalized.email,
            phoneE164: normalized.normalized.phone,
            contactHash: normalized.contactHash,
            message: normalized.normalized.message,
            sourceChannel: "other",
            consentBasis: "legitimate_interest",
            consentNote:
              "CRM import only. No marketing permission or outbound consent is inferred.",
            responseSlaDueAt: new Date(Date.now() + 86_400_000),
            submissionHash: normalized.submissionHash,
          })
          .returning();
        lead = inserted;
      } else if (!link || link.payloadHash !== normalized.payloadHash) {
        await db
          .update(crmLeads)
          .set({
            customerName: normalized.normalized.customerName,
            email: normalized.normalized.email,
            phoneE164: normalized.normalized.phone,
            message: normalized.normalized.message,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(crmLeads.workspaceId, input.workspaceId),
              eq(crmLeads.id, lead.id)
            )
          );
      }
      if (
        !link ||
        link.payloadHash !== normalized.payloadHash ||
        link.leadId !== lead.id
      ) {
        const [savedLink] = await db
          .insert(crmProviderLinks)
          .values({
            workspaceId: input.workspaceId,
            leadId: lead.id,
            connectionId: input.connection.id,
            provider: "hubspot",
            externalId: normalized.externalId,
            payloadHash: normalized.payloadHash,
            externalUpdatedAt: normalized.normalized.externalUpdatedAt,
            lastInboundAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [
              crmProviderLinks.workspaceId,
              crmProviderLinks.connectionId,
              crmProviderLinks.externalId,
            ],
            set: {
              leadId: lead.id,
              payloadHash: normalized.payloadHash,
              externalUpdatedAt: normalized.normalized.externalUpdatedAt,
              lastInboundAt: new Date(),
              updatedAt: new Date(),
            },
          })
          .returning();
        link = savedLink;
        rowsWritten += 1;
      }
    }
    after = result.paging?.next?.after;
    hasMore = Boolean(after && rows.length);
    if (!hasMore) break;
  }
  return {
    rowsRead,
    rowsWritten,
    pagesRead,
    backfillRemaining: hasMore,
    message: `HubSpot returned ${rowsRead} contacts across ${pagesRead} bounded pages; ${rowsWritten} mappings or CRM contact records changed. Local stages, assignments, lost reasons, and marketing permission were not inferred.${hasMore ? " More provider pages remain; run another deliberate bounded sync." : ""}`,
  };
}
