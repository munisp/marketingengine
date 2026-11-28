import { useState, type FormEvent } from "react";
import { Mail, Plus, Search, ShieldCheck, Upload, UserCheck } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel, titleCase } from "@/lib/format";

type Permission = "first_party_business" | "consent" | "legitimate_interest";
type Engagement = "reaction" | "comment" | "share" | "manual" | "import";

function parseCsv(text: string) {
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

export default function Growth() {
  const { workspaceId, canWrite, isAdmin } = useWorkspace();
  const utils = trpc.useUtils();
  const query = trpc.growth.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const [tab, setTab] = useState<"prospects" | "outbound">("prospects");
  const [filter, setFilter] = useState("");
  const [selectedProspectId, setSelectedProspectId] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"manual" | "csv">("manual");
  const [messageOpen, setMessageOpen] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [fullName, setFullName] = useState("");
  const [headline, setHeadline] = useState("");
  const [profileUrl, setProfileUrl] = useState("https://");
  const [company, setCompany] = useState("");
  const [businessEmail, setBusinessEmail] = useState("");
  const [sourceUrl, setSourceUrl] = useState("https://");
  const [engagementType, setEngagementType] = useState<Engagement>("manual");
  const [permissionBasis, setPermissionBasis] = useState<Permission>("first_party_business");
  const [csv, setCsv] = useState("fullName,profileUrl,company,businessEmail,headline,sourceUrl\n");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const selectedProspect = query.data?.prospects.find((prospect) => prospect.id === selectedProspectId) ?? null;
  const invalidate = async () => { await utils.growth.list.invalidate(); };
  const importProspects = trpc.growth.importProspects.useMutation({ onSuccess: async (result) => { await invalidate(); setImportOpen(false); setNotice(`${result.rows} permissioned business records imported or updated. No scraping or external enrichment occurred.`); } });
  const enrich = trpc.growth.enrich.useMutation({ onSuccess: async (result) => { await invalidate(); setNotice(result.status === "completed" ? "Apollo enrichment saved with personal-contact revelation disabled." : result.message ?? "Enrichment did not complete."); } });
  const unsubscribe = trpc.growth.unsubscribe.useMutation({ onSuccess: async () => { await invalidate(); setNotice("Contact marked unsubscribed; unsent drafts and approvals were rejected."); } });
  const createMessage = trpc.growth.createMessage.useMutation({ onSuccess: async () => { await invalidate(); setMessageOpen(false); setTab("outbound"); setNotice("Outbound draft saved with an opt-out footer. It has not been sent."); } });
  const updateMessage = trpc.growth.updateMessage.useMutation({ onSuccess: async (result) => { await invalidate(); setMessageOpen(false); setNotice(result.status === "pending" ? "Message submitted for independent review." : "Outbound draft updated."); } });
  const reviewMessage = trpc.growth.reviewMessage.useMutation({ onSuccess: async (result) => { await invalidate(); setNotice(`Independent review recorded: ${result.status}.`); } });
  const sendMessage = trpc.growth.sendMessage.useMutation({ onSuccess: async (result) => { await invalidate(); setNotice(result.status === "sent" ? `Resend accepted message ${result.externalMessageId}.` : result.message ?? "The send did not complete."); } });
  const activeError = importProspects.error ?? createMessage.error ?? updateMessage.error ?? reviewMessage.error;

  if (query.isLoading) return <LoadingState label="Loading permissioned growth records…" />;
  if (query.error) return <ErrorState error={query.error} />;
  const prospects = query.data?.prospects ?? [];
  const messages = query.data?.messages ?? [];
  const filtered = prospects.filter((prospect) => `${prospect.fullName} ${prospect.company ?? ""} ${prospect.businessEmail ?? ""}`.toLowerCase().includes(filter.toLowerCase()));
  const openComposer = (prospectId: number, messageId?: number) => {
    setSelectedProspectId(prospectId);
    setEditingMessageId(messageId ?? null);
    const message = messageId ? messages.find((item) => item.message.id === messageId)?.message : null;
    setSubject(message?.subject ?? "");
    setBody(message?.body ?? "");
    setMessageOpen(true);
  };
  const submitImport = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    if (importMode === "manual") {
      importProspects.mutate({ workspaceId, rows: [{ fullName, headline: headline || undefined, profileUrl, company: company || undefined, businessEmail, engagementType, sourceUrl, permissionBasis }] });
      return;
    }
    const [header, ...lines] = parseCsv(csv);
    if (!header) return;
    const indexes = Object.fromEntries(header.map((name, index) => [name, index]));
    const rows = lines.map((line) => ({
      fullName: line[indexes.fullName ?? -1] ?? "",
      profileUrl: line[indexes.profileUrl ?? -1] ?? "",
      company: line[indexes.company ?? -1] || undefined,
      businessEmail: line[indexes.businessEmail ?? -1] ?? "",
      headline: line[indexes.headline ?? -1] || undefined,
      sourceUrl: line[indexes.sourceUrl ?? -1] ?? "",
      engagementType: "import" as const,
      permissionBasis,
    }));
    importProspects.mutate({ workspaceId, rows });
  };

  return (
    <div className="page-stack">
      <PageTitle eyebrow="Permissioned engagers + outbound" title="Research with consent. Send with review." description="Manual and CSV business records retain their source and permission basis. Apollo excludes personal-contact revelation; every Resend message requires a second-person approval and offers an opt-out." actions={<ActionButton onClick={() => setImportOpen(true)} disabled={!canWrite}><Plus className="size-4" />Import engagers</ActionButton>} />
      <Notice title="No uncontrolled social scraping">This module processes only manual or imported business records. A selected permission basis is an auditable user assertion, not automated legal clearance. Honor opt-outs and applicable law.</Notice>
      {notice ? <Notice tone="info" title="Growth ledger update">{notice}</Notice> : null}
      {activeError ? <Notice tone="error" title="Growth operation did not complete">{activeError.message}</Notice> : null}
      <div className="tab-list" role="tablist" aria-label="Growth workspace views"><button role="tab" aria-selected={tab === "prospects"} className={tab === "prospects" ? "tab-active" : ""} onClick={() => setTab("prospects")}>Engagers ({prospects.length})</button><button role="tab" aria-selected={tab === "outbound"} className={tab === "outbound" ? "tab-active" : ""} onClick={() => setTab("outbound")}>Outbound ({messages.length})</button></div>

      {tab === "prospects" ? <div className="seo-content-layout"><Panel><div className="panel-heading"><div><span className="eyebrow">Manual + CSV business records</span><h2>Engager archive</h2></div><Field label="Filter"><div className="input-with-icon"><Search className="size-4" /><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Name, company or email" /></div></Field></div>{filtered.length ? <div className="archive-list">{filtered.map((prospect) => <button key={prospect.id} className={selectedProspectId === prospect.id ? "archive-row archive-selected" : "archive-row"} onClick={() => setSelectedProspectId(prospect.id)}><span><strong>{prospect.fullName}</strong><small>{prospect.company ?? "No company"} · {titleCase(prospect.engagementType)}</small></span><StatusBadge value={prospect.status} /><span className="archive-metric">{titleCase(prospect.permissionBasis)}</span></button>)}</div> : <EmptyState title="No matching engagers" description="Import permissioned business records or change the archive filter." />}</Panel><Panel className="sticky-inspector">{selectedProspect ? <><div className="panel-heading"><div><span className="eyebrow">Permission and research inspector</span><h2>{selectedProspect.fullName}</h2></div><UserCheck className="size-5 text-[var(--cyan)]" /></div><dl className="definition-list"><div><dt>Company</dt><dd>{selectedProspect.company ?? "Not supplied"}</dd></div><div><dt>Business email</dt><dd>{selectedProspect.businessEmail ?? "Not supplied"}</dd></div><div><dt>Engagement</dt><dd>{titleCase(selectedProspect.engagementType)}</dd></div><div><dt>Permission basis</dt><dd>{titleCase(selectedProspect.permissionBasis)}</dd></div><div><dt>Source</dt><dd><a className="text-link" href={selectedProspect.sourceUrl} target="_blank" rel="noreferrer">Open supplied source</a></dd></div><div><dt>Profile</dt><dd><a className="text-link" href={selectedProspect.profileUrl} target="_blank" rel="noreferrer">Open supplied profile</a></dd></div></dl>{selectedProspect.headline ? <p>{selectedProspect.headline}</p> : null}<div className="inspector-actions"><ActionButton variant="secondary" onClick={() => workspaceId && enrich.mutate({ workspaceId, prospectId: selectedProspect.id })} loading={enrich.isPending} disabled={!canWrite || ["unsubscribed", "archived"].includes(selectedProspect.status)}><ShieldCheck className="size-4" />Apollo business enrichment</ActionButton><ActionButton onClick={() => openComposer(selectedProspect.id)} disabled={!canWrite || !selectedProspect.businessEmail || ["unsubscribed", "archived"].includes(selectedProspect.status)}><Mail className="size-4" />Draft outbound</ActionButton><ActionButton variant="danger" onClick={() => workspaceId && unsubscribe.mutate({ workspaceId, prospectId: selectedProspect.id })} disabled={!canWrite || selectedProspect.status === "unsubscribed"}>Mark unsubscribed</ActionButton></div>{selectedProspect.enrichment ? <details open><summary>Sanitized enrichment record</summary><pre>{JSON.stringify(selectedProspect.enrichment, null, 2)}</pre></details> : <EmptyState title="No enrichment" description="Run the credential-configured Apollo adapter to research this business record." />}</> : <EmptyState title="Select an engager" description="Inspect source, permission basis, enrichment and contact controls." />}</Panel></div> : null}

      {tab === "outbound" ? <Panel><div className="panel-heading"><div><span className="eyebrow">Draft → pending → independent approval → deliberate send</span><h2>Outbound message ledger</h2></div></div>{messages.length ? <div className="table-scroll"><table><thead><tr><th>Recipient</th><th>Subject</th><th>Status</th><th>Created</th><th>External message</th><th>Actions</th></tr></thead><tbody>{messages.map(({ message, prospectName, prospectEmail }) => <tr key={message.id}><td><strong>{prospectName}</strong><small>{prospectEmail}</small></td><td><strong>{message.subject}</strong><details><summary>Message body</summary><pre>{message.body}</pre></details></td><td><StatusBadge value={message.status} />{message.error ? <small className="negative">{message.error}</small> : null}</td><td>{dateLabel(message.createdAt)}</td><td><strong>{message.externalMessageId ?? "Not sent"}</strong><small>{message.externalCallMade ? "External call recorded" : "No external call"}</small></td><td><div className="inline-actions">{["draft", "pending", "rejected"].includes(message.status) ? <ActionButton variant="ghost" onClick={() => openComposer(message.prospectId, message.id)} disabled={!canWrite}>Edit</ActionButton> : null}{message.status === "pending" ? <><ActionButton variant="secondary" onClick={() => workspaceId && reviewMessage.mutate({ workspaceId, messageId: message.id, decision: "approved" })} disabled={!isAdmin}>Approve</ActionButton><ActionButton variant="ghost" onClick={() => workspaceId && reviewMessage.mutate({ workspaceId, messageId: message.id, decision: "rejected" })} disabled={!isAdmin}>Reject</ActionButton></> : null}{["approved", "blocked", "failed", "sent"].includes(message.status) ? <ActionButton onClick={() => workspaceId && sendMessage.mutate({ workspaceId, messageId: message.id })} loading={sendMessage.isPending} disabled={!canWrite || message.status === "sent"}>{message.status === "sent" ? "Sent" : "Send with Resend"}</ActionButton> : null}</div></td></tr>)}</tbody></table></div> : <EmptyState title="No outbound drafts" description="Select an engager with a permissioned business email and draft a message." />}</Panel> : null}

      <Modal open={importOpen} onClose={() => setImportOpen(false)} title="Import permissioned engagers" description="No LinkedIn or social page is scraped. You supply the records, source URLs and permission basis." wide><div className="tab-list" role="tablist" aria-label="Import method"><button role="tab" aria-selected={importMode === "manual"} className={importMode === "manual" ? "tab-active" : ""} onClick={() => setImportMode("manual")}>Single record</button><button role="tab" aria-selected={importMode === "csv"} className={importMode === "csv" ? "tab-active" : ""} onClick={() => setImportMode("csv")}>CSV records</button></div><form className="form-stack" onSubmit={submitImport}>{importMode === "manual" ? <><div className="form-two"><Field label="Full name"><input required value={fullName} onChange={(event) => setFullName(event.target.value)} /></Field><Field label="Company"><input value={company} onChange={(event) => setCompany(event.target.value)} /></Field></div><Field label="Profile URL"><input required type="url" value={profileUrl} onChange={(event) => setProfileUrl(event.target.value)} /></Field><Field label="Source / engagement URL"><input required type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} /></Field><div className="form-two"><Field label="Business email"><input type="email" value={businessEmail} onChange={(event) => setBusinessEmail(event.target.value)} /></Field><Field label="Engagement"><select value={engagementType} onChange={(event) => setEngagementType(event.target.value as Engagement)}>{["reaction", "comment", "share", "manual", "import"].map((value) => <option key={value}>{value}</option>)}</select></Field></div><Field label="Headline / business context"><textarea rows={3} value={headline} onChange={(event) => setHeadline(event.target.value)} /></Field></> : <Field label="CSV records" hint="Required header: fullName,profileUrl,company,businessEmail,headline,sourceUrl. Leave optional cells empty. Maximum 1,000 rows."><textarea required rows={12} value={csv} onChange={(event) => setCsv(event.target.value)} /></Field>}<Field label="Permission basis for imported records"><select value={permissionBasis} onChange={(event) => setPermissionBasis(event.target.value as Permission)}>{["first_party_business", "consent", "legitimate_interest"].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setImportOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={importProspects.isPending}><Upload className="size-4" />Validate and import</ActionButton></div></form></Modal>

      <Modal open={messageOpen} onClose={() => setMessageOpen(false)} title={editingMessageId ? "Edit outbound draft" : "Draft permissioned outbound"} description="An opt-out footer is added when absent. Sending requires review by a different workspace administrator." wide><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (!workspaceId || !selectedProspectId) return; if (editingMessageId) updateMessage.mutate({ workspaceId, messageId: editingMessageId, subject, body, submit: true }); else createMessage.mutate({ workspaceId, prospectId: selectedProspectId, subject, body }); }}><Field label="Subject"><input required minLength={3} value={subject} onChange={(event) => setSubject(event.target.value)} /></Field><Field label="Message"><textarea required minLength={20} rows={12} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Relevant business context, a specific reason for contact, and a clear opt-out." /></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setMessageOpen(false)}>Cancel</ActionButton>{editingMessageId ? <><ActionButton type="button" variant="secondary" onClick={() => workspaceId && updateMessage.mutate({ workspaceId, messageId: editingMessageId, subject, body, submit: false })} disabled={!canWrite}>Save draft</ActionButton><ActionButton type="submit" loading={updateMessage.isPending}>Submit for review</ActionButton></> : <ActionButton type="submit" loading={createMessage.isPending}>Save draft</ActionButton>}</div></form></Modal>
    </div>
  );
}
