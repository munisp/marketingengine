import { and, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { memberships, workspaces } from "@db/pg-schema";
import type { Membership, User, Workspace } from "@db/pg-schema";
import type { TrpcContext } from "./context";
import { getDb } from "./queries/connection";

export type WorkspaceAccess = {
  workspace: Workspace;
  membership: Membership | null;
  readOnlyDemo: boolean;
};

export async function getWorkspace(workspaceId: number): Promise<Workspace> {
  const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
  if (!workspace) throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
  return workspace;
}

export async function assertWorkspaceRead(ctx: TrpcContext, workspaceId: number): Promise<WorkspaceAccess> {
  const workspace = await getWorkspace(workspaceId);
  if (workspace.isDemo) {
    if (!ctx.user) return { workspace, membership: null, readOnlyDemo: true };
    const demoMembership = await getDb().query.memberships.findFirst({
      where: and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, ctx.user.id), isNull(memberships.suspendedAt)),
    });
    return { workspace, membership: demoMembership ?? null, readOnlyDemo: true };
  }
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to access this workspace" });
  const membership = await getDb().query.memberships.findFirst({
    where: and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, ctx.user.id), isNull(memberships.suspendedAt)),
  });
  if (!membership) {
    throw new TRPCError({ code: "FORBIDDEN", message: "You are not a member of this workspace" });
  }
  return { workspace, membership, readOnlyDemo: workspace.isDemo };
}

export async function assertWorkspaceWrite(ctx: TrpcContext, workspaceId: number): Promise<WorkspaceAccess> {
  const access = await assertWorkspaceRead(ctx, workspaceId);
  if (access.readOnlyDemo) {
    throw new TRPCError({ code: "FORBIDDEN", message: "The public demo is read-only. Sign in to create your own workspace." });
  }
  if (!access.membership || ["viewer", "analyst"].includes(access.membership.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Your workspace role is read-only" });
  }
  if (access.workspace.lifecycleStatus !== "active") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace writes and provider-side effects are blocked by its lifecycle state" });
  }
  return access;
}

export async function assertWorkspaceAdmin(ctx: TrpcContext, workspaceId: number): Promise<WorkspaceAccess> {
  const access = await assertWorkspaceWrite(ctx, workspaceId);
  if (!access.membership || !["owner", "admin"].includes(access.membership.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Owner or admin access is required" });
  }
  return access;
}

export function assertUser(ctx: TrpcContext): User {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Authentication required" });
  return ctx.user;
}
