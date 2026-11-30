import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type TenantSecret = {
  accessToken?: string;
  refreshToken?: string;
  apiKey?: string;
  webhookSecret?: string;
  appSecret?: string;
  verifyToken?: string;
};

type Envelope = { v: number; iv: string; tag: string; data: string };

function keyMaterial(): { key: Buffer; version: number } {
  const configured = process.env.TENANT_CREDENTIAL_KEY?.trim() ?? "";
  let key: Buffer;
  try {
    key = /^[0-9a-fA-F]{64}$/.test(configured) ? Buffer.from(configured, "hex") : Buffer.from(configured, "base64");
  } catch {
    throw new Error("TENANT_CREDENTIAL_KEY is not valid base64 or hexadecimal key material");
  }
  if (key.length !== 32) throw new Error("TENANT_CREDENTIAL_KEY must encode exactly 32 bytes; tenant credentials cannot be saved");
  const version = Number(process.env.TENANT_CREDENTIAL_KEY_VERSION ?? "1");
  if (!Number.isSafeInteger(version) || version < 1) throw new Error("TENANT_CREDENTIAL_KEY_VERSION must be a positive integer");
  return { key, version };
}

function envelopeText(envelope: Envelope): string {
  return Buffer.from(JSON.stringify(envelope)).toString("base64url");
}

export function sealText(plaintext: string, context: string): { ciphertext: string; keyVersion: number } {
  if (!plaintext || plaintext.length > 32_768) throw new Error("Credential payload is empty or exceeds the plaintext size limit");
  const { key, version } = keyMaterial();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"), { plaintextLength: Buffer.byteLength(plaintext) });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: envelopeText({ v: version, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: encrypted.toString("base64url") }),
    keyVersion: version,
  };
}

export function openText(ciphertext: string, context: string, expectedVersion?: number): string {
  let envelope: Envelope;
  try {
    envelope = JSON.parse(Buffer.from(ciphertext, "base64url").toString("utf8")) as Envelope;
  } catch {
    throw new Error("Stored credential envelope is invalid");
  }
  const { key, version } = keyMaterial();
  if (!Number.isSafeInteger(envelope.v) || envelope.v < 1 || (expectedVersion !== undefined && envelope.v !== expectedVersion)) {
    throw new Error("Stored credential key version is invalid");
  }
  if (envelope.v !== version) throw new Error("This credential uses an older key version; configure that key through the server keyring before rotation");
  let iv: Buffer;
  let tag: Buffer;
  let data: Buffer;
  try {
    iv = Buffer.from(envelope.iv, "base64url");
    tag = Buffer.from(envelope.tag, "base64url");
    data = Buffer.from(envelope.data, "base64url");
  } catch {
    throw new Error("Stored credential envelope is malformed");
  }
  if (iv.length !== 12 || tag.length !== 16 || data.length < 1) throw new Error("Stored credential envelope is malformed");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(context, "utf8"), { plaintextLength: data.length });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function sealSecret(secret: TenantSecret, workspaceId: number, connectionId: number) {
  const normalized = Object.fromEntries(Object.entries(secret).filter(([, value]) => typeof value === "string" && value.length > 0));
  if (Object.keys(normalized).length === 0) throw new Error("At least one non-empty credential value is required");
  return sealText(JSON.stringify(normalized), `tenant-credential:${workspaceId}:${connectionId}`);
}

export function openSecret(ciphertext: string, workspaceId: number, connectionId: number, keyVersion: number): TenantSecret {
  const parsed = JSON.parse(openText(ciphertext, `tenant-credential:${workspaceId}:${connectionId}`, keyVersion)) as Record<string, unknown>;
  const secret: TenantSecret = {};
  for (const name of ["accessToken", "refreshToken", "apiKey", "webhookSecret", "appSecret", "verifyToken"] as const) {
    const value = parsed[name];
    if (typeof value === "string" && value) secret[name] = value;
  }
  if (!Object.values(secret).some(Boolean)) throw new Error("Stored credential contains no supported secret");
  return secret;
}

export function credentialDigest(ciphertext: string): string {
  return createHash("sha256").update(ciphertext).digest("hex");
}
