import { useState, type FormEvent } from "react";
import { tabLabel } from "@/lib/plain-copy";
import { Link } from "react-router";
import { ListChecks, Mail, MessageCircle, Plus, Send, ShieldCheck, UsersRound } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel, titleCase } from "@/lib/format";

type Channel = "email" | "whatsapp";
type Tab = "audience" | "templates" | "campaigns" | "sequences" | "evidence";

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell.trim()); cell = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += character;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function value(data: FormData, name: string): string {
  return String(data.get(name) ?? "").trim();
}

export default function Messaging() {
  const { workspaceId, canWrite, isAdmin, readOnlyDemo } = useWorkspace();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("campaigns");
  const [channel, setChannel] = useState<Channel>("email");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const overview = trpc.messaging.overview.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null, retry: false });
  const refresh = async () => { await utils.messaging.overview.invalidate(); };
  const options = {
    onSuccess: async () => { setNotice("Saved to the workspace messaging ledger. No provider request was made by this action."); setError(""); await refresh(); },
    onError: (failure: { message: string }) => { setError(failure.message); setNotice(""); },
  };
  const createList = trpc.messaging.createList.useMutation(options);
  const importContacts = trpc.messaging.importContacts.useMutation({ ...options, onSuccess: async result => { setNotice(`${result.inserted} contacts added and ${result.updated} updated. Only explicitly supplied channel consent was recorded.`); setError(""); await refresh(); } });
  const createSegment = trpc.messaging.createSegment.useMutation(options);
  const createTemplate = trpc.messaging.createTemplate.useMutation(options);
  const createCampaign = trpc.messaging.createCampaign.useMutation(options);
  const reviewCampaign = trpc.messaging.reviewCampaign.useMutation({ ...options, onSuccess: async () => { setNotice("Campaign review state saved. Approval prepares local deliveries; it does not contact the provider."); setError(""); await refresh(); } });
  const dispatchCampaign = trpc.messaging.dispatchCampaign.useMutation({ onSuccess: async result => { setNotice(result.message); setError(""); await refresh(); }, onError: options.onError });
  const cancelCampaign = trpc.messaging.cancelCampaign.useMutation({ ...options, onSuccess: async () => { setNotice("Campaign cancelled. Only still-queued deliveries were cancelled; existing provider evidence remains unchanged."); setError(""); await refresh(); } });
  const createSequence = trpc.messaging.createSequence.useMutation(options);
  const addSequenceStep = trpc.messaging.addSequenceStep.useMutation(options);
  const reviewSequence = trpc.messaging.reviewSequence.useMutation(options);
  const enrollSequence = trpc.messaging.enrollSequence.useMutation({ ...options, onSuccess: async result => { setNotice(result.reused ? "Existing sequence deliveries were reused; nothing was sent again." : `${result.deliveryIds.length} local sequence deliveries scheduled. No provider request was made.`); setError(""); await refresh(); } });
  const dispatchSequence = trpc.messaging.dispatchSequence.useMutation({ onSuccess: async result => { setNotice(result.message); setError(""); await refresh(); }, onError: options.onError });
  const suppressContact = trpc.messaging.suppressContact.useMutation({ ...options, onSuccess: async () => { setNotice("Active channel suppression saved and matching queued deliveries were stopped before submission."); setError(""); await refresh(); } });

  if (overview.isLoading) return <LoadingState label="Loading permissioned messaging ledger…" />;
  if (overview.error) return <ErrorState error={overview.error} />;
  const data = overview.data;
  if (!data || !workspaceId) return <EmptyState title="No workspace selected" description="Choose a workspace to manage permissioned messaging." />;

  const channelConnections = (selected: Channel) => data.connections.filter(connection => connection.status === "connected" && connection.provider === (selected === "email" ? "resend" : "whatsapp"));
  const channelTemplates = (selected: Channel) => data.templates.filter(template => template.channel === selected && template.status === "active");
  const channelSegments = (selected: Channel) => data.segments.filter(segment => segment.channel === selected);
  const campaignCounts = {
    queued: data.deliveries.filter(delivery => delivery.status === "queued").length,
    accepted: data.deliveries.filter(delivery => delivery.providerAccepted).length,
    signed: data.events.length,
  };

  const submitCampaign = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const scheduled = value(form, "scheduledFor");
    createCampaign.mutate({
      workspaceId,
      name: value(form, "name"), channel,
      connectionId: Number(value(form, "connectionId")), templateId: Number(value(form, "templateId")), segmentId: Number(value(form, "segmentId")),
      scheduledFor: scheduled ? new Date(scheduled).toISOString() : undefined,
      throttlePerMinute: Number(value(form, "throttlePerMinute")),
    });
    event.currentTarget.reset();
  };

  return (
    <div className="page-stack">
      <PageTitle eyebrow="Permissioned email + WhatsApp" title="Messaging with evidence, not assumed delivery." description="Build consented audiences, independently review campaigns and sequences, throttle deliberate sends, and reconcile signed provider events. Provider acceptance is not delivery, engagement, a customer, or revenue." actions={<Link className="button button-secondary" to="/operations">Configure connections</Link>} />
      {readOnlyDemo ? <Notice title="Read-only evidence view">The public demo cannot import contacts, approve sends, change suppression, or call messaging providers.</Notice> : null}
      <Notice title="Consent remains channel-specific">An imported contact, CRM record, inbound reply, or WhatsApp message does not create marketing permission. Suppression is checked again immediately before each one-attempt send.</Notice>
      {notice ? <Notice tone="info" title="Messaging operation">{notice}</Notice> : null}
      {error ? <Notice tone="error" title="Messaging operation did not complete">{error}</Notice> : null}

      <div className="seo-metric-strip">
        <div><span>Permissioned contacts</span><strong>{data.contacts.filter(contact => contact.emailConsentAt || contact.whatsappOptInAt).length}</strong></div>
        <div><span>Queued locally</span><strong>{campaignCounts.queued}</strong></div>
        <div><span>Provider accepted</span><strong>{campaignCounts.accepted}</strong></div>
        <div><span>Signed events</span><strong>{campaignCounts.signed}</strong></div>
      </div>
      <div className="tab-list" role="tablist" aria-label="Messaging views">
        {(["audience", "templates", "campaigns", "sequences", "evidence"] as Tab[]).map(item => <button key={item} role="tab" aria-selected={tab === item} className={tab === item ? "tab-active" : ""} onClick={() => setTab(item)}>{tabLabel(item, titleCase)}</button>)}
      </div>

      {tab === "audience" ? <>
        <div className="seo-two-column">
          <Panel>
            <div className="panel-heading"><div><span className="eyebrow">Lists and consent evidence</span><h2>Import contacts</h2></div><UsersRound className="size-5 text-[var(--cyan)]" /></div>
            <form className="form-stack" onSubmit={event => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const [header, ...lines] = parseCsv(value(form, "csv"));
              if (!header) return;
              const indexes = Object.fromEntries(header.map((name, index) => [name, index]));
              importContacts.mutate({ workspaceId, listId: Number(value(form, "listId")) || undefined, rows: lines.map(line => ({
                fullName: line[indexes.fullName ?? -1] ?? "", email: line[indexes.email ?? -1] || undefined, phoneE164: line[indexes.phoneE164 ?? -1] || undefined,
                emailConsent: ["true", "yes", "1"].includes((line[indexes.emailConsent ?? -1] ?? "").toLowerCase()), emailConsentSource: line[indexes.emailConsentSource ?? -1] ?? "",
                whatsappOptIn: ["true", "yes", "1"].includes((line[indexes.whatsappOptIn ?? -1] ?? "").toLowerCase()), whatsappOptInSource: line[indexes.whatsappOptInSource ?? -1] ?? "",
              })) });
            }}>
              <Field label="Destination list (optional)"><select name="listId" disabled={!canWrite}><option value="">No list</option>{data.lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}</select></Field>
              <Field label="CSV contacts" hint="Header: fullName,email,phoneE164,emailConsent,emailConsentSource,whatsappOptIn,whatsappOptInSource. Use E.164 phone numbers. Maximum 1,000 rows."><textarea name="csv" required rows={8} disabled={!canWrite} defaultValue={"fullName,email,phoneE164,emailConsent,emailConsentSource,whatsappOptIn,whatsappOptInSource\nAda Example,ada@example.com,,true,Signed checkout consent,,"} /></Field>
              <ActionButton type="submit" loading={importContacts.isPending} disabled={!canWrite}>Import contacts</ActionButton>
            </form>
          </Panel>
          <div className="page-stack">
            <Panel>
              <div className="panel-heading"><div><span className="eyebrow">Audience organization</span><h2>Create a list</h2></div><Plus className="size-5 text-[var(--cyan)]" /></div>
              <form className="form-stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); createList.mutate({ workspaceId, name: value(form, "name"), description: value(form, "description") }); event.currentTarget.reset(); }}>
                <Field label="List name"><input name="name" required minLength={2} maxLength={180} disabled={!canWrite} /></Field>
                <Field label="Purpose"><textarea name="description" rows={2} maxLength={2000} disabled={!canWrite} /></Field>
                <ActionButton type="submit" loading={createList.isPending} disabled={!canWrite}>Create list</ActionButton>
              </form>
            </Panel>
            <Panel>
              <div className="panel-heading"><div><span className="eyebrow">Reusable audience rule</span><h2>Create a segment</h2></div><ListChecks className="size-5 text-[var(--cyan)]" /></div>
              <form className="form-stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); createSegment.mutate({ workspaceId, name: value(form, "name"), channel: value(form, "channel") as Channel, listIds: form.getAll("listIds").map(Number).filter(Boolean) }); event.currentTarget.reset(); }}>
                <Field label="Segment name"><input name="name" required minLength={2} maxLength={180} disabled={!canWrite} /></Field>
                <Field label="Channel"><select name="channel" disabled={!canWrite}><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select></Field>
                <Field label="Included lists" hint="Hold Ctrl/Cmd to select multiple. An empty selection uses the full workspace audience, still filtered by consent and suppression."><select name="listIds" multiple size={Math.min(4, Math.max(2, data.lists.length))} disabled={!canWrite}>{data.lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}</select></Field>
                <ActionButton type="submit" loading={createSegment.isPending} disabled={!canWrite}>Create segment</ActionButton>
              </form>
            </Panel>
          </div>
        </div>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Permission and suppression ledger</span><h2>Contacts ({data.contacts.length})</h2></div></div>
          {data.contacts.length ? <div className="table-scroll"><table><thead><tr><th>Contact</th><th>Email permission</th><th>WhatsApp permission</th><th>Status</th><th>Suppression</th></tr></thead><tbody>{data.contacts.map(contact => <tr key={contact.id}><td><strong>{contact.fullName}</strong><small>{contact.email ?? contact.phoneE164 ?? "No address"}</small></td><td>{contact.emailConsentAt ? <><StatusBadge value="recorded" /><small>{contact.emailConsentSource}</small></> : "Not recorded"}</td><td>{contact.whatsappOptInAt ? <><StatusBadge value="recorded" /><small>{contact.whatsappOptInSource}</small></> : "Not recorded"}</td><td><StatusBadge value={contact.status} /></td><td><div className="inline-actions">{contact.email ? <ActionButton variant="ghost" disabled={!canWrite || data.suppressions.some(row => row.contactId === contact.id && row.channel === "email" && row.active)} onClick={() => suppressContact.mutate({ workspaceId, contactId: contact.id, channel: "email", reason: "unsubscribe" })}>Suppress email</ActionButton> : null}{contact.phoneE164 ? <ActionButton variant="ghost" disabled={!canWrite || data.suppressions.some(row => row.contactId === contact.id && row.channel === "whatsapp" && row.active)} onClick={() => suppressContact.mutate({ workspaceId, contactId: contact.id, channel: "whatsapp", reason: "unsubscribe" })}>Suppress WhatsApp</ActionButton> : null}</div></td></tr>)}</tbody></table></div> : <EmptyState title="No contacts" description="Import contacts with explicit channel-consent evidence above." />}
        </Panel>
      </> : null}

      {tab === "templates" ? <>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Email content + provider-approved WhatsApp templates</span><h2>Create an active template</h2></div><Mail className="size-5 text-[var(--cyan)]" /></div>
          <form className="form-stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); createTemplate.mutate({
            workspaceId, channel, name: value(form, "name"), subject: value(form, "subject"), body: value(form, "body"), providerTemplateName: value(form, "providerTemplateName"),
            languageCode: value(form, "languageCode") || "en_US", providerCategory: value(form, "providerCategory") as "marketing" | "utility" | "authentication",
            providerApproved: form.get("providerApproved") === "on", providerStatusEvidence: value(form, "providerStatusEvidence"),
            bodyParameters: value(form, "bodyParameters").split("\n").map(item => item.trim()).filter(Boolean),
          }); }}>
            <div className="form-two"><Field label="Template name"><input name="name" required minLength={2} maxLength={180} disabled={!canWrite} /></Field><Field label="Channel"><select value={channel} onChange={event => setChannel(event.target.value as Channel)} disabled={!canWrite}><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select></Field></div>
            {channel === "email" ? <Field label="Email subject"><input name="subject" required maxLength={300} disabled={!canWrite} /></Field> : <><div className="form-two"><Field label="Exact provider template name"><input name="providerTemplateName" required maxLength={255} disabled={!canWrite} /></Field><Field label="Language code"><input name="languageCode" defaultValue="en_US" pattern="[a-z]{2,3}_[A-Z]{2}" required disabled={!canWrite} /></Field></div><Field label="Provider category"><select name="providerCategory" disabled={!canWrite}><option>marketing</option><option>utility</option><option>authentication</option></select></Field><Field label="Body parameters" hint="One literal text parameter per line, in provider template order."><textarea name="bodyParameters" rows={3} disabled={!canWrite} /></Field><label className="checkbox-row"><input type="checkbox" name="providerApproved" disabled={!canWrite} /><span>I inspected this exact template and its approval status in Meta Business Manager.</span></label><Field label="Provider approval evidence" hint="Human reconciliation evidence; this is not automated provider read-back."><textarea name="providerStatusEvidence" rows={2} maxLength={3000} disabled={!canWrite} /></Field></>}
            <Field label="Message body" hint="Supported local merge fields: {{full_name}} and {{first_name}}. WhatsApp sends the exact provider template; this body is retained for review."><textarea name="body" required minLength={2} rows={6} maxLength={30000} disabled={!canWrite} /></Field>
            <ActionButton type="submit" loading={createTemplate.isPending} disabled={!canWrite}>Save active template</ActionButton>
          </form>
        </Panel>
        <Panel><div className="panel-heading"><div><span className="eyebrow">Reusable content</span><h2>Template ledger ({data.templates.length})</h2></div></div>{data.templates.length ? <div className="table-scroll"><table><thead><tr><th>Template</th><th>Channel</th><th>Provider status</th><th>Content</th></tr></thead><tbody>{data.templates.map(template => <tr key={template.id}><td><strong>{template.name}</strong><small>{template.providerTemplateName || "Local email content"}</small></td><td>{titleCase(template.channel)}</td><td><StatusBadge value={template.providerStatus} /><small>{template.providerStatusEvidence || "No provider approval claimed"}</small></td><td><strong>{template.subject || template.languageCode}</strong><details><summary>Review body</summary><pre>{template.body}</pre></details></td></tr>)}</tbody></table></div> : <EmptyState title="No templates" description="Create an email template or record a provider-approved WhatsApp template." />}</Panel>
      </> : null}

      {tab === "campaigns" ? <>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Draft → independent review → local preparation → deliberate dispatch</span><h2>Create campaign</h2></div><Send className="size-5 text-[var(--cyan)]" /></div>
          <form className="form-stack" onSubmit={submitCampaign}>
            <div className="form-two"><Field label="Campaign name"><input name="name" required minLength={2} maxLength={180} disabled={!canWrite} /></Field><Field label="Channel"><select value={channel} onChange={event => setChannel(event.target.value as Channel)} disabled={!canWrite}><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select></Field></div>
            <div className="form-two"><Field label="Connected provider"><select name="connectionId" required disabled={!canWrite}><option value="">Choose {channel === "email" ? "Resend" : "WhatsApp"} connection</option>{channelConnections(channel).map(connection => <option key={connection.id} value={connection.id}>{connection.accountName}</option>)}</select></Field><Field label="Template"><select name="templateId" required disabled={!canWrite}><option value="">Choose active template</option>{channelTemplates(channel).map(template => <option key={template.id} value={template.id}>{template.name}</option>)}</select></Field></div>
            <div className="form-two"><Field label="Segment"><select name="segmentId" required disabled={!canWrite}><option value="">Choose segment</option>{channelSegments(channel).map(segment => <option key={segment.id} value={segment.id}>{segment.name}</option>)}</select></Field><Field label="Schedule (optional)"><input name="scheduledFor" type="datetime-local" disabled={!canWrite} /></Field></div>
            <Field label="Maximum provider attempts per minute"><input name="throttlePerMinute" type="number" min={1} max={120} defaultValue={20} required disabled={!canWrite} /></Field>
            <ActionButton type="submit" loading={createCampaign.isPending} disabled={!canWrite}>Save draft campaign</ActionButton>
          </form>
        </Panel>
        <Panel><div className="panel-heading"><div><span className="eyebrow">Approval and execution controls</span><h2>Campaign ledger ({data.campaigns.length})</h2></div></div>{data.campaigns.length ? <div className="table-scroll"><table><thead><tr><th>Campaign</th><th>Status</th><th>Schedule / throttle</th><th>Delivery evidence</th><th>Actions</th></tr></thead><tbody>{data.campaigns.map(campaign => { const deliveries = data.deliveries.filter(delivery => delivery.campaignId === campaign.id); return <tr key={campaign.id}><td><strong>{campaign.name}</strong><small>{titleCase(campaign.channel)} · creator #{campaign.createdBy}{campaign.approvedBy ? ` · reviewer #${campaign.approvedBy}` : ""}</small></td><td><StatusBadge value={campaign.status} />{campaign.failureReason ? <small className="negative">{campaign.failureReason}</small> : null}</td><td>{campaign.scheduledFor ? dateLabel(campaign.scheduledFor) : "Manual dispatch"}<small>{campaign.throttlePerMinute}/minute</small></td><td>{deliveries.length} prepared<small>{deliveries.filter(delivery => delivery.providerAccepted).length} accepted · {deliveries.filter(delivery => ["delivered", "opened", "clicked"].includes(delivery.status)).length} signed delivery/engagement states</small></td><td><div className="inline-actions">{["draft", "rejected"].includes(campaign.status) ? <ActionButton variant="secondary" disabled={!canWrite} onClick={() => reviewCampaign.mutate({ workspaceId, campaignId: campaign.id, decision: "submit" })}>Submit</ActionButton> : null}{campaign.status === "waiting_review" ? <><ActionButton variant="secondary" disabled={!isAdmin} onClick={() => reviewCampaign.mutate({ workspaceId, campaignId: campaign.id, decision: "approve" })}>Approve & prepare</ActionButton><ActionButton variant="ghost" disabled={!isAdmin} onClick={() => reviewCampaign.mutate({ workspaceId, campaignId: campaign.id, decision: "reject" })}>Reject</ActionButton></> : null}{["approved", "scheduled", "dispatching"].includes(campaign.status) ? <ActionButton loading={dispatchCampaign.isPending && dispatchCampaign.variables?.campaignId === campaign.id} disabled={!canWrite} onClick={() => dispatchCampaign.mutate({ workspaceId, campaignId: campaign.id })}>Dispatch due</ActionButton> : null}{!["completed", "cancelled"].includes(campaign.status) ? <ActionButton variant="danger" disabled={!canWrite} onClick={() => cancelCampaign.mutate({ workspaceId, campaignId: campaign.id })}>Cancel queued</ActionButton> : null}</div></td></tr>; })}</tbody></table></div> : <EmptyState title="No campaigns" description="Configure a connected provider, active template, and segment before creating a draft." />}</Panel>
      </> : null}

      {tab === "sequences" ? <>
        <div className="seo-two-column">
          <Panel><div className="panel-heading"><div><span className="eyebrow">Consent-preserving follow-up</span><h2>Create sequence</h2></div><MessageCircle className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); createSequence.mutate({ workspaceId, name: value(form, "name"), channel, connectionId: Number(value(form, "connectionId")), throttlePerMinute: Number(value(form, "throttlePerMinute")) }); event.currentTarget.reset(); }}>
            <Field label="Sequence name"><input name="name" required minLength={2} maxLength={180} disabled={!canWrite} /></Field><Field label="Channel"><select value={channel} onChange={event => setChannel(event.target.value as Channel)} disabled={!canWrite}><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select></Field><Field label="Connected provider"><select name="connectionId" required disabled={!canWrite}><option value="">Choose connection</option>{channelConnections(channel).map(connection => <option key={connection.id} value={connection.id}>{connection.accountName}</option>)}</select></Field><Field label="Attempts per minute"><input name="throttlePerMinute" type="number" min={1} max={120} defaultValue={10} required disabled={!canWrite} /></Field><ActionButton type="submit" loading={createSequence.isPending} disabled={!canWrite}>Create draft sequence</ActionButton>
          </form></Panel>
          <Panel><div className="panel-heading"><div><span className="eyebrow">Ordered templates and delays</span><h2>Add a sequence step</h2></div></div><form className="form-stack" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); addSequenceStep.mutate({ workspaceId, sequenceId: Number(value(form, "sequenceId")), templateId: Number(value(form, "templateId")), position: Number(value(form, "position")), delayMinutes: Number(value(form, "delayMinutes")) }); }}>
            <Field label="Draft or rejected sequence"><select name="sequenceId" required disabled={!canWrite}><option value="">Choose sequence</option>{data.sequences.filter(sequence => ["draft", "rejected"].includes(sequence.status)).map(sequence => <option key={sequence.id} value={sequence.id}>{sequence.name} · {sequence.channel}</option>)}</select></Field><Field label="Template"><select name="templateId" required disabled={!canWrite}><option value="">Choose template</option>{data.templates.filter(template => template.status === "active").map(template => <option key={template.id} value={template.id}>{template.name} · {template.channel}</option>)}</select></Field><div className="form-two"><Field label="Position"><input name="position" type="number" min={1} max={20} defaultValue={1} required disabled={!canWrite} /></Field><Field label="Delay after previous step (minutes)"><input name="delayMinutes" type="number" min={0} max={525600} defaultValue={0} required disabled={!canWrite} /></Field></div><ActionButton type="submit" loading={addSequenceStep.isPending} disabled={!canWrite}>Add step</ActionButton>
          </form></Panel>
        </div>
        <Panel><div className="panel-heading"><div><span className="eyebrow">Independent activation and deliberate enrollment</span><h2>Sequence ledger ({data.sequences.length})</h2></div></div>{data.sequences.length ? <div className="table-scroll"><table><thead><tr><th>Sequence</th><th>Status</th><th>Steps</th><th>Enrollment</th><th>Actions</th></tr></thead><tbody>{data.sequences.map(sequence => <tr key={sequence.id}><td><strong>{sequence.name}</strong><small>{titleCase(sequence.channel)} · {sequence.throttlePerMinute}/minute</small></td><td><StatusBadge value={sequence.status} /><small>{sequence.approvedBy ? `Reviewer #${sequence.approvedBy}` : "No independent approval"}</small></td><td>{data.steps.filter(step => step.sequenceId === sequence.id).map(step => <small key={step.id}>#{step.position} · template {step.templateId} · +{step.delayMinutes}m</small>)}</td><td>{sequence.status === "active" ? <form className="inline-form" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); enrollSequence.mutate({ workspaceId, sequenceId: sequence.id, contactId: Number(value(form, "contactId")), idempotencyKey: crypto.randomUUID() }); }}><select name="contactId" required disabled={!canWrite}><option value="">Choose consented contact</option>{data.contacts.map(contact => <option key={contact.id} value={contact.id}>{contact.fullName} · {sequence.channel === "email" ? contact.email ?? "no email" : contact.phoneE164 ?? "no phone"}</option>)}</select><ActionButton type="submit" disabled={!canWrite} loading={enrollSequence.isPending && enrollSequence.variables?.sequenceId === sequence.id}>Enroll locally</ActionButton></form> : "Activate before enrollment"}</td><td><div className="inline-actions">{["draft", "rejected"].includes(sequence.status) ? <ActionButton variant="secondary" disabled={!canWrite} onClick={() => reviewSequence.mutate({ workspaceId, sequenceId: sequence.id, decision: "submit" })}>Submit</ActionButton> : null}{sequence.status === "waiting_review" ? <><ActionButton variant="secondary" disabled={!isAdmin} onClick={() => reviewSequence.mutate({ workspaceId, sequenceId: sequence.id, decision: "approve" })}>Activate</ActionButton><ActionButton variant="ghost" disabled={!isAdmin} onClick={() => reviewSequence.mutate({ workspaceId, sequenceId: sequence.id, decision: "reject" })}>Reject</ActionButton></> : null}{sequence.status === "active" ? <ActionButton disabled={!canWrite} loading={dispatchSequence.isPending && dispatchSequence.variables?.sequenceId === sequence.id} onClick={() => dispatchSequence.mutate({ workspaceId, sequenceId: sequence.id })}>Dispatch due</ActionButton> : null}</div></td></tr>)}</tbody></table></div> : <EmptyState title="No sequences" description="Create a draft, add ordered steps, and obtain independent activation." />}</Panel>
      </> : null}

      {tab === "evidence" ? <>
        <Notice title="Evidence semantics">Accepted means the provider returned a message ID after an actual request. Delivered, opened, clicked, read, bounced, complained, and explicitly correlated replies require separate signed events. No automatic retry is performed.</Notice>
        <Panel><div className="panel-heading"><div><span className="eyebrow">One-attempt delivery archive</span><h2>Deliveries ({data.deliveries.length})</h2></div><ShieldCheck className="size-5 text-[var(--cyan)]" /></div>{data.deliveries.length ? <div className="table-scroll"><table><thead><tr><th>Delivery</th><th>Recipient</th><th>Status</th><th>Attempt</th><th>External evidence</th></tr></thead><tbody>{data.deliveries.map(delivery => { const contact = data.contacts.find(item => item.id === delivery.contactId); return <tr key={delivery.id}><td><strong>#{delivery.id} · {delivery.provider}</strong><small>{delivery.campaignId ? `Campaign ${delivery.campaignId}` : `Sequence step ${delivery.sequenceStepId}`} · due {dateLabel(delivery.scheduledFor)}</small></td><td>{contact?.fullName ?? `Contact ${delivery.contactId}`}<small>{delivery.provider === "resend" ? contact?.email : contact?.phoneE164}</small></td><td><StatusBadge value={delivery.status} />{delivery.error ? <small className="negative">{delivery.error}</small> : null}</td><td>{delivery.attemptCount} / 1<small>{delivery.externalCallMade ? "Provider request entered" : "No provider request"}</small></td><td><code>{delivery.externalMessageId ?? "No external message ID"}</code><small>{delivery.lastEventAt ? `Last signed event ${dateLabel(delivery.lastEventAt)}` : "No signed event"}</small></td></tr>; })}</tbody></table></div> : <EmptyState title="No deliveries" description="Approval and enrollment create local queued deliveries before any provider request." />}</Panel>
        <div className="seo-two-column">
          <Panel><div className="panel-heading"><div><span className="eyebrow">Signed provider archive</span><h2>Events ({data.events.length})</h2></div></div>{data.events.length ? <div className="archive-list">{data.events.map(event => <div className="archive-row" key={event.id}><span><strong>{event.eventType}</strong><small>{event.provider} · {dateLabel(event.occurredAt)}</small></span><StatusBadge value={event.signatureVerified ? "verified" : "invalid"} /><code>{event.externalMessageId}</code></div>)}</div> : <EmptyState title="No signed events" description="Configure Resend Svix or WhatsApp app-secret verification and expose the documented webhook endpoints." />}</Panel>
          <Panel><div className="panel-heading"><div><span className="eyebrow">Active stops</span><h2>Suppressions ({data.suppressions.filter(row => row.active).length})</h2></div></div>{data.suppressions.filter(row => row.active).length ? <div className="archive-list">{data.suppressions.filter(row => row.active).map(row => <div className="archive-row" key={row.id}><span><strong>{row.address}</strong><small>{row.channel} · {row.reason} · {dateLabel(row.createdAt)}</small></span><StatusBadge value="active" /></div>)}</div> : <EmptyState title="No active suppressions" description="Manual opt-outs and signed bounce, complaint, or STOP events appear here." />}</Panel>
        </div>
      </> : null}
    </div>
  );
}
