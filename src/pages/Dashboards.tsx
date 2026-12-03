import { useState, type FormEvent } from "react";
import { Copy, ExternalLink, Plus, Radio, Undo2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel } from "@/lib/format";

export default function Dashboards() {
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const query = trpc.data.dashboards.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [range, setRange] = useState(30);
  const [message, setMessage] = useState("");
  const create = trpc.data.createDashboard.useMutation({ onSuccess: async () => { await utils.data.dashboards.invalidate(); setOpen(false); setTitle(""); setDescription(""); setMessage("Dashboard configuration saved to the workspace."); } });
  const publish = trpc.data.publishDashboard.useMutation({ onSuccess: async (result) => { await utils.data.dashboards.invalidate(); setMessage(`Published embed created at ${result.path}. The token grants read-only access to this dashboard's configured period.`); } });
  const unpublish = trpc.data.unpublishDashboard.useMutation({ onSuccess: async () => { await utils.data.dashboards.invalidate(); setMessage("Embed token revoked. The dashboard remains available to workspace members."); } });
  if (query.isLoading) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} />;
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Published analytics" title="Boards with a read-only boundary." description="Save analytical configurations, publish tokenized embeds, and revoke access without exposing the operational database or arbitrary SQL." actions={<ActionButton onClick={() => setOpen(true)} disabled={!canWrite}><Plus className="size-4" />New dashboard</ActionButton>} />
      {message ? <Notice tone="success" title="Dashboard updated">{message}</Notice> : null}
      {create.error || publish.error || unpublish.error ? <Notice tone="error" title="Dashboard operation failed">{(create.error ?? publish.error ?? unpublish.error)?.message}</Notice> : null}
      {query.data?.length ? <div className="dashboard-grid">{query.data.map((dashboard) => {
        const path = dashboard.publishToken ? `/embed/${dashboard.publishToken}` : null;
        return <Panel as="article" key={dashboard.id} className="dashboard-card"><div className="creative-card-top"><StatusBadge value={dashboard.visibility} /><span className="format-label">{typeof dashboard.config.range === "number" ? dashboard.config.range : 30}-day window</span></div><h2>{dashboard.title}</h2><p>{dashboard.description ?? "Workspace analytical dashboard"}</p><dl><div><dt>Charts</dt><dd>{Array.isArray(dashboard.config.charts) ? dashboard.config.charts.join(" · ") : "Area · columns"}</dd></div><div><dt>Updated</dt><dd>{dateLabel(dashboard.updatedAt)}</dd></div><div><dt>Query mode</dt><dd>Structured / read-only</dd></div></dl><div className="card-actions">{dashboard.visibility !== "published" ? <ActionButton onClick={() => workspaceId && publish.mutate({ workspaceId, dashboardId: dashboard.id })} disabled={!canWrite} loading={publish.isPending}><Radio className="size-4" />Share as link</ActionButton> : <><a className="action-button action-primary" href={path ?? ""} target="_blank" rel="noreferrer">Open shared view<ExternalLink className="size-4" /></a><ActionButton variant="secondary" onClick={async () => { if (path) { await navigator.clipboard.writeText(`${window.location.origin}${path}`); setMessage("Embed URL copied to clipboard."); } }}><Copy className="size-4" />Copy share link</ActionButton><ActionButton variant="ghost" onClick={() => workspaceId && unpublish.mutate({ workspaceId, dashboardId: dashboard.id })} disabled={!canWrite}><Undo2 className="size-4" />Stop sharing</ActionButton></>}</div></Panel>;
      })}</div> : <EmptyState title="No saved dashboards" description="Create a dashboard configuration from the executive growth ledger." />}
      <Modal open={open} onClose={() => setOpen(false)} title="Create an analytical dashboard" description="The configuration uses the same tenant-scoped metric service as the executive ledger."><form className="form-stack" onSubmit={(event: FormEvent) => { event.preventDefault(); if (workspaceId) create.mutate({ workspaceId, title, description: description || undefined, config: { range, charts: ["area", "columns", "horizontal_bars", "donut"], attribution: "workspace_default" } }); }}><Field label="Title"><input required minLength={2} maxLength={180} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Executive growth ledger" /></Field><Field label="Description"><textarea rows={4} value={description} onChange={(event) => setDescription(event.target.value)} /></Field><Field label="Embed period"><select value={range} onChange={(event) => setRange(Number(event.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option></select></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={create.isPending}>Save dashboard</ActionButton></div></form></Modal>
    </div>
  );
}
