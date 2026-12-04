import { createServer, type Server } from "node:http";
import { exportJWK, generateKeyPair, importJWK, SignJWT, type CryptoKey, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => {
  const user = {
    id: 1,
    unionId: "keycloak_test",
    name: "Tenant User",
    email: "tenant@example.com",
    avatar: null,
    role: "user",
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignInAt: new Date(),
  };
  return { upsertUser: vi.fn(async () => user) };
});

vi.mock("./queries/users", () => ({ upsertUser: database.upsertUser }));

import { authenticateKeycloakRequest } from "./keycloak-auth";

let server: Server;
let privateKey: CryptoKey;
let privateJwk: JWK;
let issuer = "";
const audience = "marketing-gateway";
const subject = "user-123";
const originalEnvironment = { ...process.env };

async function token(algorithm = "RS256", tokenAudience = audience, emailVerified = true) {
  const signingKey = algorithm === "RS256" ? privateKey : await importJWK({ ...privateJwk, alg: algorithm }, algorithm);
  return new SignJWT({ email: "tenant@example.com", email_verified: emailVerified, name: "Tenant User", workspace_id: "101" })
    .setProtectedHeader({ alg: algorithm, kid: "marketing-test" })
    .setIssuer(issuer)
    .setAudience(tokenAudience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  privateJwk = await exportJWK(pair.privateKey);
  const publicJwk: JWK = { ...await exportJWK(pair.publicKey), kid: "marketing-test", alg: "RS256", use: "sig" };
  server = createServer((request, response) => {
    if (request.url === "/jwks") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("JWKS test server did not bind");
  issuer = `http://127.0.0.1:${address.port}/realms/marketing`;
  process.env.KEYCLOAK_ISSUER = issuer;
  process.env.KEYCLOAK_AUDIENCE = audience;
  process.env.KEYCLOAK_JWKS_URL = `http://127.0.0.1:${address.port}/jwks`;
});

afterAll(async () => {
  process.env = { ...originalEnvironment };
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

describe("Keycloak authentication", () => {
  it("returns no identity when no bearer token is supplied", async () => {
    await expect(authenticateKeycloakRequest(new Headers())).resolves.toBeUndefined();
  });

  it("verifies a signed token and provisions the stable issuer/subject identity", async () => {
    const user = await authenticateKeycloakRequest(new Headers({ authorization: `Bearer ${await token()}` }));
    expect(user?.email).toBe("tenant@example.com");
    expect(database.upsertUser).toHaveBeenCalledWith(expect.objectContaining({
      email: "tenant@example.com",
      name: "Tenant User",
      unionId: expect.stringMatching(/^keycloak_[a-f0-9]{48}$/),
      lastSignInAt: expect.any(Date),
    }));
  });

  it("ignores an email address Keycloak has not verified (self sign-up can type anyone's address)", async () => {
    await authenticateKeycloakRequest(new Headers({ authorization: `Bearer ${await token("RS256", audience, false)}` }));
    expect(database.upsertUser).toHaveBeenLastCalledWith(expect.objectContaining({ email: null, name: "Tenant User" }));
  });

  it("rejects the wrong audience", async () => {
    await expect(authenticateKeycloakRequest(new Headers({ "x-access-token": await token("RS256", "other-service") })))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects a token outside the RS256 algorithm allowlist", async () => {
    await expect(authenticateKeycloakRequest(new Headers({ authorization: `Bearer ${await token("RS512")}` })))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
