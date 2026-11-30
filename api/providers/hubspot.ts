import { requestProviderJson } from "./http";

const CONTACTS_BASE = "https://api.hubapi.com/crm/objects/2026-09/contacts";

export type HubSpotContact = {
  id?: unknown;
  properties?: {
    email?: unknown;
    phone?: unknown;
    firstname?: unknown;
    lastname?: unknown;
    message?: unknown;
    hs_lastmodifieddate?: unknown;
  };
  updatedAt?: unknown;
};

type HubSpotList = {
  results?: HubSpotContact[];
  paging?: { next?: { after?: string } };
};

type HubSpotBatchUpsert = {
  results?: Array<{ id?: string; updatedAt?: string }>;
};

export async function listHubSpotContacts(input: {
  accessToken: string;
  after?: string;
  onExternalCall: () => void;
}): Promise<HubSpotList> {
  const query = new URLSearchParams({
    limit: "100",
    archived: "false",
    properties: "email,phone,firstname,lastname,message,hs_lastmodifieddate",
  });
  if (input.after) query.set("after", input.after);
  return requestProviderJson<HubSpotList>({
    provider: "hubspot",
    url: `${CONTACTS_BASE}?${query}`,
    headers: { authorization: `Bearer ${input.accessToken}` },
    maxBytes: 5_000_000,
    onExternalCall: input.onExternalCall,
  });
}

export async function upsertHubSpotContact(input: {
  accessToken: string;
  email: string;
  properties: Record<string, string>;
  onExternalCall: () => void;
}): Promise<{ id: string; updatedAt: string | null }> {
  const result = await requestProviderJson<HubSpotBatchUpsert>({
    provider: "hubspot",
    method: "POST",
    url: `${CONTACTS_BASE}/batch/upsert`,
    headers: { authorization: `Bearer ${input.accessToken}` },
    body: {
      inputs: [
        { idProperty: "email", id: input.email, properties: input.properties },
      ],
    },
    maxBytes: 1_000_000,
    onExternalCall: input.onExternalCall,
  });
  const contact = result.results?.[0];
  if (!contact?.id)
    throw new Error(
      "HubSpot returned no contact ID; local provider acceptance was not recorded"
    );
  return {
    id: contact.id,
    updatedAt: typeof contact.updatedAt === "string" ? contact.updatedAt : null,
  };
}
