import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArrowUpRight, Plus, Upload } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { useOverview } from "@/hooks/use-overview";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, PageTitle, Panel, StatusBadge, Localized } from "@/components/product/ui";
import { money, multiple, percent, titleCase } from "@/lib/format";

export default function Campaigns() {
  const { workspaceId, workspace, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const campaigns = trpc.workspace.campaigns.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const members = trpc.workspace.members.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const analytics = useOverview();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<"meta" | "google" | "tiktok" | "linkedin" | "email" | "organic">("meta");
  const [ownerId, setOwnerId] = useState("");
  const [dailyBudget, setDailyBudget] = useState("100");
  const [message, setMessage] = useState("");
  const create = trpc.workspace.createCampaign.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.workspace.campaigns.invalidate(), utils.workspace.audit.invalidate()]);
      setOpen(false);
      setName("");
      setMessage("Draft campaign created. Import facts before expecting measurement.");
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !ownerId) return;
    create.mutate({ workspaceId, name, channel, ownerId: Number(ownerId), dailyBudget: Number(dailyBudget) });
  };
  if (campaigns.isLoading) return <LoadingState />;
  if (campaigns.error) return <ErrorState error={campaigns.error} />;
  const currency = workspace?.currency ?? "USD";
  const metricById = new Map(analytics.data?.campaigns.map((row) => [row.campaign.id, row]) ?? []);
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Campaign registry" title="Ownership before optimization." description="Every campaign has a tenant, owner, channel, budget and explicit mutation boundary. Brand campaigns remain read-only." actions={<><Link to="/data" className="action-button action-secondary"><Upload className="size-4" /><Localized text="Import sales & spend" /></Link><ActionButton onClick={() => setOpen(true)} disabled={!canWrite}><Plus className="size-4" />New campaign</ActionButton></>} />
      {!canWrite ? <Notice title="Read-only workspace">The public demo and read-only roles cannot create campaigns. Sign in and use a writable workspace to make changes.</Notice> : null}
      {message ? <Notice tone="success" title="Campaigns updated">{message}</Notice> : null}
      {create.error ? <Notice tone="error" title="Campaign not created">{create.error.message}</Notice> : null}
      <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Your campaigns</span><h2>{campaigns.data?.length ?? 0} registered campaigns</h2></div></div>
        {campaigns.data?.length ? <div className="table-scroll"><table><thead><tr><th>Campaign</th><th>Owner</th><th>Status</th><th>Daily budget</th><th>Period spend</th><th>ROAS</th><th>Net contribution</th><th>All-in ROI</th><th>Action</th></tr></thead><tbody>{campaigns.data.map(({ campaign, ownerName }) => {
          const metric = metricById.get(campaign.id);
          return <tr key={campaign.id}><td><strong>{campaign.name}</strong><small>{titleCase(campaign.channel)} · {campaign.objective.replaceAll("_", " ")}{campaign.isBrand ? " · Brand / read-only" : ""}</small></td><td>{ownerName ?? "Unassigned"}</td><td><StatusBadge value={campaign.status} /></td><td>{money(Number(campaign.dailyBudget), currency)}</td><td>{metric ? money(metric.spend, currency) : "—"}</td><td>{metric ? multiple(metric.roas) : "—"}</td><td className={(metric?.netContribution ?? 0) >= 0 ? "positive" : "negative"}>{metric ? money(metric.netContribution, currency) : "—"}</td><td>{metric ? percent(metric.trueRoi) : "—"}</td><td>{campaign.isBrand ? <span className="muted-label">Read-only</span> : <Link className="text-link" to="/approvals">Propose<ArrowUpRight className="size-3.5" /></Link>}</td></tr>;
        })}</tbody></table></div> : <EmptyState title="No campaigns yet" description="Create a draft campaign, then import validated delivery and revenue facts." action={canWrite ? <ActionButton onClick={() => setOpen(true)}><Plus className="size-4" />Create first campaign</ActionButton> : undefined} />}
      </Panel>
      <section className="architecture-strip"><div><strong>Read from warehouse</strong><span>Normalized delivery and revenue facts</span></div><div><strong>Write to ad APIs</strong><span>Only through reviewed provider adapters</span></div><div><strong>Brand protection</strong><span>No mutation proposal on brand campaigns</span></div><div><strong>Spend caps</strong><span>Workspace-level budget guardrails</span></div></section>
      <Modal open={open} onClose={() => setOpen(false)} title="Create a draft campaign" description="No external ad-platform campaign is created by this registry action.">
        <form className="form-stack" onSubmit={submit}>
          <Field label="Campaign name"><input required minLength={2} maxLength={220} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Search · High intent" /></Field>
          <div className="form-two"><Field label="Channel"><select value={channel} onChange={(event) => setChannel(event.target.value as typeof channel)}>{["meta", "google", "tiktok", "linkedin", "email", "organic"].map((value) => <option key={value}>{value}</option>)}</select></Field><Field label="Daily budget"><input required type="number" min="0" max="10000000" step="0.01" value={dailyBudget} onChange={(event) => setDailyBudget(event.target.value)} /></Field></div>
          <Field label="Accountable owner" hint="Only current workspace members can own campaigns."><select required value={ownerId} onChange={(event) => setOwnerId(event.target.value)}><option value="">Select owner</option>{members.data?.map((member) => <option key={member.id} value={member.id}>{member.name ?? member.email}</option>)}</select></Field>
          <div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={create.isPending} disabled={!ownerId || name.trim().length < 2}>Create draft</ActionButton></div>
        </form>
      </Modal>
    </div>
  );
}
