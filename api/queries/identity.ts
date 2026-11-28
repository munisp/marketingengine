import { sql, type SQLWrapper } from "drizzle-orm";
import type {
  ApiToken,
  Dashboard,
  InsertUser,
  Membership,
  User,
  Workspace,
} from "@db/pg-schema";
import { getDb } from "./connection";

const bigintFields = new Set(["id", "workspaceId", "userId", "ownerId"]);
const timestampFields = new Set([
  "createdAt",
  "updatedAt",
  "lastSignInAt",
  "lastUsedAt",
  "expiresAt",
  "revokedAt",
]);

function applicationRecord<T>(row: unknown): T {
  const record = row as Record<string, unknown>;
  return Object.fromEntries(Object.entries(record).map(([key, value]) => {
    const field = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (bigintFields.has(field) && typeof value === "string") return [field, Number(value)];
    if (timestampFields.has(field) && typeof value === "string") return [field, new Date(value)];
    return [field, value];
  })) as T;
}

async function one<T>(query: SQLWrapper): Promise<T | undefined> {
  const result = await getDb().execute(query);
  const row = result.rows[0];
  return row === undefined ? undefined : applicationRecord<T>(row);
}

async function many<T>(query: SQLWrapper): Promise<T[]> {
  const result = await getDb().execute(query);
  return result.rows.map((row) => applicationRecord<T>(row));
}

export function findUserByUnionIdRecord(unionId: string) {
  return one<User>(sql`SELECT * FROM find_user_by_union_id(${unionId})`);
}

export function findUserByEmailRecord(email: string) {
  return one<User>(sql`SELECT * FROM find_user_by_email(${email})`);
}

export function provisionUserRecord(data: InsertUser, signIn = false) {
  return one<User>(sql`SELECT * FROM provision_user(
    ${data.unionId},
    ${data.name ?? null},
    ${data.email ?? null},
    ${data.avatar ?? null},
    ${data.role ?? null},
    ${signIn}
  )`);
}

export function listUserWorkspaceRecords(userId: number) {
  return many<Workspace>(sql`SELECT * FROM list_user_workspaces(${userId})`);
}

export function provisionWorkspaceRecord(input: {
  userId: number;
  name: string;
  slug: string;
  brandUrl?: string | null;
  isDemo: boolean;
  monthlySpendCap: string;
}) {
  return one<Workspace>(sql`SELECT * FROM provision_workspace(
    ${input.userId},
    ${input.name},
    ${input.slug},
    ${input.brandUrl ?? null},
    ${input.isDemo},
    ${input.monthlySpendCap}
  )`);
}

export function provisionDemoMembershipRecord(
  workspaceId: number,
  userId: number,
  role: Membership["role"],
) {
  return one<Membership>(sql`SELECT * FROM provision_demo_membership(${workspaceId}, ${userId}, ${role})`);
}

export function findPublishedDashboardRecord(token: string) {
  return one<Dashboard>(sql`SELECT * FROM find_published_dashboard(${token})`);
}

export function findApiTokenRecord(tokenHash: string, workspaceId: number) {
  return one<ApiToken>(sql`SELECT * FROM find_api_token(${tokenHash}, ${workspaceId})`);
}
