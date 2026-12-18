// "Send leads to Concierge": paste a Concierge API key once; every new form lead then also lands on the Concierge
// Leads page, tagged with its channel and campaign. The key is checked by Concierge before it is kept, and stored sealed.
import { useState, type FormEvent } from "react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, Field, Panel, StatusBadge } from "@/components/product/ui";

export function ConciergeLinkPanel() {
  const { workspaceId, isAdmin } = useWorkspace();
  const utils = trpc.useUtils();
  const link = trpc.conciergeLink.get.useQuery({ workspaceId: workspaceId! }, { enabled: !!workspaceId });
  const [apiKey, setApiKey] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const done = (message: string) => { setNote(message); setApiKey(""); setConfirmed(false); void utils.conciergeLink.get.invalidate(); };
  const save = trpc.conciergeLink.save.useMutation({ onSuccess: r => done(r.message), onError: e => setNote(e.message) });
  const remove = trpc.conciergeLink.remove.useMutation({ onSuccess: r => done(r.message), onError: e => setNote(e.message) });
  if (!link.data?.available) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({ workspaceId: workspaceId!, apiKey: apiKey.trim(), privacyConfirmed: confirmed as true });
  };
  return (
    <Panel>
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Concierge CRM</span>
          <h2>Send leads to Concierge</h2>
        </div>
        <StatusBadge value={link.data.linked ? "active" : "paused"} />
      </div>
      {link.data.linked ? (
        <div className="advanced-seo-stack">
          <p>
            Every new enquiry from your forms is also added to the Leads page in Concierge ({link.data.conciergeAddress}),
            with the channel and campaign it came from. Key {link.data.keyHint}.
          </p>
          {isAdmin ? (
            <ActionButton variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate({ workspaceId: workspaceId! })}>
              Stop sending leads
            </ActionButton>
          ) : null}
        </div>
      ) : isAdmin ? (
        <form className="advanced-seo-stack" onSubmit={submit}>
          <p>In Concierge, open Integrations and create an API key with write access. Paste it here.</p>
          <Field label="Concierge API key" hint="Starts with cek_. Concierge checks it before it is saved; it is stored encrypted.">
            <input id="concierge-api-key" type="password" autoComplete="off" value={apiKey} placeholder="cek_…" onChange={e => setApiKey(e.target.value)} />
          </Field>
          <label className="checkbox-row">
            <input id="concierge-privacy" type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            These enquiries may be shared with our own Concierge workspace, where we answer them.
          </label>
          <ActionButton type="submit" loading={save.isPending} disabled={!apiKey.trim() || !confirmed}>
            Connect Concierge
          </ActionButton>
        </form>
      ) : (
        <p>A workspace administrator can connect Concierge here.</p>
      )}
      {note ? <p className="form-note" role="status">{note}</p> : null}
    </Panel>
  );
}

/** Badge + send/retry button for one lead. */
export function ConciergeLeadStatus({ lead, withAction = false }: { withAction?: boolean; lead: { id: number; conciergeStatus: "not_sent" | "sent" | "failed"; conciergeError: string | null } }) {
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const link = trpc.conciergeLink.get.useQuery({ workspaceId: workspaceId! }, { enabled: !!workspaceId });
  const send = trpc.conciergeLink.send.useMutation({ onSettled: () => void utils.acquisition.overview.invalidate() });
  if (!link.data?.linked && lead.conciergeStatus === "not_sent") return null;
  const label = lead.conciergeStatus === "sent" ? "In Concierge" : lead.conciergeStatus === "failed" ? "Not in Concierge" : "Not sent to Concierge";
  return (
    <span className="concierge-status" title={lead.conciergeError ?? undefined}>
      <span className={`status status-${lead.conciergeStatus === "sent" ? "good" : lead.conciergeStatus === "failed" ? "bad" : "warn"}`}><span aria-hidden="true" />{label}</span>
      {withAction && lead.conciergeStatus !== "sent" && canWrite && link.data?.linked ? (
        <ActionButton variant="secondary" disabled={send.isPending} onClick={() => { send.mutate({ workspaceId: workspaceId!, leadId: lead.id }); }}>
          {send.isPending ? "Sending…" : lead.conciergeStatus === "failed" ? "Try again" : "Send"}
        </ActionButton>
      ) : null}
      {withAction && lead.conciergeStatus === "failed" && lead.conciergeError ? <small>{lead.conciergeError}</small> : null}
    </span>
  );
}
