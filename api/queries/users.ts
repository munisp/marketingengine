import type { InsertUser, User } from "@db/pg-schema";
import { env } from "../lib/env";
import { withSystemTransaction } from "./connection";
import { findUserByUnionIdRecord, provisionUserRecord } from "./identity";

export async function findUserByUnionId(unionId: string) {
  return withSystemTransaction(null, () => findUserByUnionIdRecord(unionId));
}

export async function upsertUser(data: InsertUser): Promise<User> {
  const values = { ...data };
  if (values.role === undefined && values.unionId && values.unionId === env.ownerUnionId) {
    values.role = "admin";
  }
  const user = await withSystemTransaction(null, () => provisionUserRecord(values, true));
  if (!user) throw new Error("Unable to provision authenticated user");
  return user;
}
