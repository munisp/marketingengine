import { requestProviderJson } from "./providers/http";

// The address people use to reach the app. Behind the gateway the request URL can be the internal service
// address, so a configured PUBLIC_APP_URL wins.
export function publicAppUrl(requestUrl: string): string {
  const configured = process.env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  if (configured && /^https:\/\/[^/\s]+$/.test(configured)) return configured;
  return new URL(requestUrl).origin;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

// Platform mail (not a workspace's own Resend connection): sent only when PLATFORM_MAIL_API_KEY is set.
// Returns whether the provider accepted the message; a failure never blocks the invitation itself.
export async function sendInvitationEmail(input: {
  to: string;
  workspaceName: string;
  inviterName: string;
  role: string;
  acceptUrl: string;
  expiresAt: Date;
}): Promise<boolean> {
  const apiKey = process.env.PLATFORM_MAIL_API_KEY?.trim();
  if (!apiKey) return false;
  const from = process.env.PLATFORM_MAIL_FROM?.trim() || "Marketing Engine <marketing@upi.dev>";
  const expires = input.expiresAt.toUTCString().slice(0, 16);
  const subject = `${input.inviterName} invited you to ${input.workspaceName} on Marketing Engine`;
  const text = [
    `${input.inviterName} invited you to join "${input.workspaceName}" on Marketing Engine as ${input.role}.`,
    "",
    `Accept the invitation: ${input.acceptUrl}`,
    "",
    `Sign in (or create an account) with ${input.to}. The link works once and expires on ${expires}.`,
    "If you were not expecting this, you can ignore this email.",
  ].join("\n");
  const html = `<p>${escapeHtml(input.inviterName)} invited you to join <strong>${escapeHtml(input.workspaceName)}</strong> on Marketing Engine as ${escapeHtml(input.role)}.</p>`
    + `<p><a href="${escapeHtml(input.acceptUrl)}">Accept the invitation</a></p>`
    + `<p>Sign in (or create an account) with ${escapeHtml(input.to)}. The link works once and expires on ${escapeHtml(expires)}.</p>`
    + "<p>If you were not expecting this, you can ignore this email.</p>";
  try {
    const result = await requestProviderJson<{ id?: string }>({
      provider: "resend",
      url: "https://api.resend.com/emails",
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}` },
      body: { from, to: [input.to], subject, text, html },
      maxBytes: 100_000,
    });
    return Boolean(result.id);
  } catch {
    return false;
  }
}
