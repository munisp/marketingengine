import { externalId, providerEnv, requestProviderJson } from "./http";

export async function enrichApolloPerson(input: {
  fullName: string;
  profileUrl: string;
  company?: string | null;
}) {
  const { APOLLO_API_KEY: apiKey } = providerEnv("Apollo", ["APOLLO_API_KEY"]);
  const [firstName, ...lastParts] = input.fullName.trim().split(/\s+/);
  const result = await requestProviderJson<{ person?: Record<string, unknown> }>({
    provider: "Apollo",
    url: "https://api.apollo.io/api/v1/people/match?reveal_personal_emails=false&reveal_phone_number=false&run_waterfall_email=false&run_waterfall_phone=false",
    method: "POST",
    headers: { "x-api-key": apiKey, "cache-control": "no-cache" },
    body: {
      first_name: firstName,
      last_name: lastParts.join(" ") || undefined,
      linkedin_url: input.profileUrl,
      organization_name: input.company || undefined,
      reveal_personal_emails: false,
      reveal_phone_number: false,
    },
  });
  return { person: result.person ?? {}, externalRunId: externalId(result.person) };
}

export async function sendResendEmail(input: {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
}) {
  const env = providerEnv("Resend", ["RESEND_API_KEY", "RESEND_FROM_EMAIL"]);
  const result = await requestProviderJson<{ id?: string }>({
    provider: "Resend",
    url: "https://api.resend.com/emails",
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Idempotency-Key": input.idempotencyKey,
    },
    body: {
      from: env.RESEND_FROM_EMAIL,
      to: [input.to],
      subject: input.subject,
      text: input.text,
    },
  });
  if (!result.id) throw new Error("Resend returned no message ID");
  return { externalMessageId: result.id };
}

export async function scrapeFirecrawlPage(url: string) {
  const { FIRECRAWL_API_KEY: apiKey } = providerEnv("Firecrawl", ["FIRECRAWL_API_KEY"]);
  const result = await requestProviderJson<{ data?: { markdown?: string; metadata?: Record<string, unknown> } }>({
    provider: "Firecrawl",
    url: "https://api.firecrawl.dev/v1/scrape",
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}` },
    body: { url, formats: ["markdown"], onlyMainContent: true },
  });
  return {
    markdown: result.data?.markdown?.slice(0, 30_000) ?? "",
    metadata: result.data?.metadata ?? {},
  };
}
