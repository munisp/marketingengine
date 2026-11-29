import { useState, type FormEvent } from "react";
import { Globe2, Plus } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "./workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, Panel, StatusBadge } from "./ui";
import { AuthorityWorkspace, DecayWorkspace, LocalAiWorkspace, PublishingWorkspace, ResearchWorkspace, TechnicalWorkspace } from "./advanced-seo-workspaces";

type AdvancedTab = "technical" | "research" | "authority" | "publishing" | "local_ai" | "refresh";
const tabs: Array<{ id: AdvancedTab; label: string }> = [
  { id: "technical", label: "Technical" },
  { id: "research", label: "Research" },
  { id: "authority", label: "Authority & PR" },
  { id: "publishing", label: "Publishing" },
  { id: "local_ai", label: "Local & AI" },
  { id: "refresh", label: "Content refresh" },
];

export function AdvancedSeo() {
  const { workspaceId, canWrite, isAdmin } = useWorkspace();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tab, setTab] = useState<AdvancedTab>("technical");
  const [createOpen, setCreateOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://");
  const [maxPages, setMaxPages] = useState("20");
  const [frequency, setFrequency] = useState<"manual" | "hourly" | "daily" | "weekly">("weekly");
  const [authorized, setAuthorized] = useState(false);
  const sites = trpc.seoAdvanced.listSites.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const siteId = selectedId ?? sites.data?.[0]?.id ?? null;
  const selectedSite = sites.data?.find((site) => site.id === siteId) ?? null;
  const overview = trpc.seoAdvanced.overview.useQuery({ workspaceId: workspaceId ?? 0, siteId: siteId ?? 0 }, { enabled: workspaceId !== null && siteId !== null });
  const utils = trpc.useUtils();
  const invalidate = async () => { await Promise.all([utils.seoAdvanced.listSites.invalidate(), utils.seoAdvanced.overview.invalidate()]); };
  const saveSite = trpc.seoAdvanced.saveSite.useMutation({
    onSuccess: async (result) => {
      await invalidate();
      setSelectedId(result.siteId);
      setCreateOpen(false);
      setAuthorized(false);
      setName("");
      setBaseUrl("https://");
      setMessage(result.frequency === "manual" ? "Authorized site saved. Run the first audit when ready." : `Site saved with ${result.frequency} audits. Temporal must be running with the internal SEO route configured for recurrence.`);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !authorized) return;
    saveSite.mutate({ workspaceId, name, baseUrl, authorizationConfirmed: true, maxPages: Number(maxPages), frequency });
  };
  const common = siteId && overview.data && selectedSite ? { siteId, siteUrl: selectedSite.baseUrl, data: overview.data, canWrite, isAdmin, onChanged: invalidate, report: setMessage } : null;

  return (
    <div className="advanced-seo-stack">
      <Panel className="advanced-seo-sitebar">
        <div className="advanced-seo-siteidentity">
          <Globe2 aria-hidden="true" />
          <div><strong>{selectedSite?.name ?? "Advanced SEO workspace"}</strong><span>{selectedSite?.baseUrl ?? "Add a site you own or are authorized to test."}</span></div>
        </div>
        <div className="advanced-seo-siteactions">
          {sites.data?.length ? (
            <label className="advanced-seo-selector"><span className="sr-only">Authorized SEO site</span><select value={siteId ?? ""} onChange={(event) => setSelectedId(Number(event.target.value))}>{sites.data.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
          ) : null}
          {selectedSite?.schedule ? <StatusBadge value={selectedSite.schedule.enabled ? selectedSite.schedule.frequency : "paused"} /> : <StatusBadge value="manual" />}
          <ActionButton type="button" variant="secondary" disabled={!canWrite} onClick={() => setCreateOpen(true)}><Plus className="size-4" /> Add site</ActionButton>
        </div>
      </Panel>

      <Notice title="Evidence before claims" tone="info">Local checks are calculated from fetched pages or imported files. Provider observations retain their source and observation time. Missing access produces a blocked or failed result—not simulated rankings, indexing, reviews, citations or performance.</Notice>
      {message ? <Notice title="Workflow update" tone="success">{message}</Notice> : null}
      {saveSite.error ? <Notice title="Site could not be saved" tone="error">{saveSite.error.message}</Notice> : null}

      {sites.isLoading ? <LoadingState label="Loading authorized SEO sites…" /> : sites.error ? <ErrorState error={sites.error} /> : !sites.data?.length ? (
        <EmptyState title="Start with an authorized website" description="The crawler is intentionally restricted to sites you own or have permission to audit. Add the first site to unlock technical, research, authority, publishing, local and AI evidence workflows." action={<ActionButton disabled={!canWrite} onClick={() => setCreateOpen(true)}><Plus className="size-4" /> Add authorized site</ActionButton>} />
      ) : (
        <>
          <div className="tab-list advanced-seo-tabs" role="tablist" aria-label="Advanced SEO workflows">
            {tabs.map((item) => <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? "tab-active" : ""} onClick={() => setTab(item.id)}>{item.label}</button>)}
          </div>
          {overview.isLoading ? <LoadingState label="Reconciling audits and evidence…" /> : overview.error ? <ErrorState error={overview.error} /> : common ? (
            <div role="tabpanel">
              {tab === "technical" ? <TechnicalWorkspace {...common} /> : null}
              {tab === "research" ? <ResearchWorkspace {...common} /> : null}
              {tab === "authority" ? <AuthorityWorkspace {...common} /> : null}
              {tab === "publishing" ? <PublishingWorkspace {...common} /> : null}
              {tab === "local_ai" ? <LocalAiWorkspace {...common} /> : null}
              {tab === "refresh" ? <DecayWorkspace {...common} /> : null}
            </div>
          ) : null}
        </>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add an authorized SEO site" description="Only crawl websites you own or have explicit permission to test. Scheduling requires the deployed Temporal worker and internal API token.">
        <form className="form-stack" onSubmit={submit}>
          <Field label="Site name"><input value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={180} required placeholder="Example retail website" /></Field>
          <Field label="Website URL" hint="The crawler stays on this origin and follows only validated public HTTP(S) redirects."><input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required /></Field>
          <div className="form-grid-2">
            <Field label="Maximum pages per audit" hint="1–50 pages; depth and byte budgets also apply."><input type="number" min={1} max={50} value={maxPages} onChange={(event) => setMaxPages(event.target.value)} required /></Field>
            <Field label="Recurring audit"><select value={frequency} onChange={(event) => setFrequency(event.target.value as typeof frequency)}><option value="manual">Manual only</option><option value="hourly">Hourly</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field>
          </div>
          <label className="check-row"><input type="checkbox" checked={authorized} onChange={(event) => setAuthorized(event.target.checked)} required /><span>I own this website or have explicit authorization to crawl and audit it.</span></label>
          <ActionButton type="submit" loading={saveSite.isPending} disabled={!canWrite || !authorized}>Save authorized site</ActionButton>
        </form>
      </Modal>
    </div>
  );
}
