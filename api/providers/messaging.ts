import { TRPCError } from "@trpc/server";
import type { TenantSecret } from "../credential-vault";
import { requestProviderJson } from "./http";

function apiKey(secret: TenantSecret): string {
  if (!secret.apiKey) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The selected Resend connection has no tenant-owned API key. No external request was made.",
    });
  }
  return secret.apiKey;
}

function accessToken(secret: TenantSecret): string {
  if (!secret.accessToken) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The selected WhatsApp connection has no tenant-owned access token. No external request was made.",
    });
  }
  return secret.accessToken;
}

export async function sendTenantResendEmail(input: {
  secret: TenantSecret;
  fromEmail: string;
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
  onExternalCall: () => void;
}) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.fromEmail) || input.fromEmail.length > 320) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure a valid verified Resend sender address. No external request was made." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.to) || input.to.length > 320 || !input.subject.trim() || !input.text.trim()) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The recipient, subject, and message body must be valid. No external request was made." });
  }
  const result = await requestProviderJson<{ id?: string }>({
    provider: "resend",
    url: "https://api.resend.com/emails",
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey(input.secret)}`,
      "Idempotency-Key": input.idempotencyKey,
    },
    body: {
      from: input.fromEmail,
      to: [input.to],
      subject: input.subject,
      text: input.text,
    },
    onExternalCall: input.onExternalCall,
    maxBytes: 1_000_000,
  });
  if (!result.id) {
    throw new TRPCError({
      code: "BAD_GATEWAY",
      message: "Resend returned no message ID. Provider acceptance was not recorded.",
    });
  }
  return { externalMessageId: result.id };
}

export async function sendTenantWhatsAppTemplate(input: {
  secret: TenantSecret;
  phoneNumberId: string;
  to: string;
  templateName: string;
  languageCode: string;
  bodyParameters: string[];
  onExternalCall: () => void;
}) {
  if (!/^[0-9]{5,30}$/.test(input.phoneNumberId)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure the numeric WhatsApp phone number ID. No external request was made." });
  }
  if (!/^\+[1-9][0-9]{7,14}$/.test(input.to) || !input.templateName.trim() || !/^[a-z]{2,3}_[A-Z]{2}$/.test(input.languageCode)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The WhatsApp recipient, template name, and language must be valid. No external request was made." });
  }
  const version = process.env.META_API_VERSION?.trim() || "v25.0";
  const result = await requestProviderJson<{ messages?: Array<{ id?: string }> }>({
    provider: "whatsapp",
    url: `https://graph.facebook.com/${version}/${encodeURIComponent(input.phoneNumberId)}/messages`,
    method: "POST",
    headers: { authorization: `Bearer ${accessToken(input.secret)}` },
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.to,
      type: "template",
      template: {
        name: input.templateName,
        language: { code: input.languageCode },
        ...(input.bodyParameters.length
          ? {
              components: [{
                type: "body",
                parameters: input.bodyParameters.map(text => ({ type: "text", text })),
              }],
            }
          : {}),
      },
    },
    onExternalCall: input.onExternalCall,
    maxBytes: 1_000_000,
  });
  const externalMessageId = result.messages?.[0]?.id;
  if (!externalMessageId) {
    throw new TRPCError({
      code: "BAD_GATEWAY",
      message: "WhatsApp returned no message ID. Provider acceptance was not recorded.",
    });
  }
  return { externalMessageId };
}
