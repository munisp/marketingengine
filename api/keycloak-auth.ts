import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { users, type User } from "@db/schema";
import { getDb } from "./queries/connection";

let keycloakVerifier: ReturnType<typeof createRemoteJWKSet> | undefined;

function tokenFromHeaders(headers: Headers): string | undefined {
  const gatewayToken = headers.get("x-access-token")?.trim();
  if (gatewayToken) return gatewayToken;
  const authorization = headers.get("authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : undefined;
}

export async function authenticateKeycloakRequest(headers: Headers): Promise<User | undefined> {
  const issuer = process.env.KEYCLOAK_ISSUER?.replace(/\/$/, "");
  const audience = process.env.KEYCLOAK_AUDIENCE;
  const token = tokenFromHeaders(headers);
  if (!issuer || !token) return undefined;
  if (!audience) throw new Error("KEYCLOAK_AUDIENCE is required when KEYCLOAK_ISSUER is configured");
  if (!keycloakVerifier) {
    const jwksUrl = process.env.KEYCLOAK_JWKS_URL
      ?? `${issuer}/protocol/openid-connect/certs`;
    keycloakVerifier = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: 10_000 });
  }
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keycloakVerifier, {
      issuer,
      audience,
      algorithms: ["RS256"],
      clockTolerance: 30,
    }));
  } catch {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid Keycloak access token" });
  }
  if (!payload.sub) return undefined;
  const unionId = `keycloak_${createHash("sha256").update(`${issuer}\0${payload.sub}`).digest("hex").slice(0, 48)}`;
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  const name = typeof payload.name === "string"
    ? payload.name
    : typeof payload.preferred_username === "string" ? payload.preferred_username : null;
  const avatar = typeof payload.picture === "string" ? payload.picture : null;
  const db = getDb();
  await db.insert(users).values({
    unionId,
    email,
    name,
    avatar,
    lastSignInAt: new Date(),
  }).onDuplicateKeyUpdate({
    set: { email, name, avatar, lastSignInAt: new Date() },
  });
  return db.query.users.findFirst({ where: eq(users.unionId, unionId) });
}
