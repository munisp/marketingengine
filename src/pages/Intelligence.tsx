import { useState, type FormEvent } from "react";
import { tabLabel } from "@/lib/plain-copy";
import { Eye, Grid3X3, Radar, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel, titleCase } from "@/lib/format";

type ObservationKind = "competitor_ad" | "ai_visibility" | "competitive_seo";

export default function Intelligence() {
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const input = { workspaceId: workspaceId ?? 0 };
  const query = trpc.intelligence.overview.useQuery(input, { enabled: workspaceId !== null });
  const connections = trpc.connectivity.overview.useQuery(input, { enabled: workspaceId !== null });
  const [tab, setTab] = useState<"observations" | "live" | "enrichment" | "schedules">("observations");
  const [notice, setNotice] = useState("");
  const [kind, setKind] = useState<ObservationKind>("competitor_ad");
  const [subject, setSubject] = useState("");
  const [source, setSource] = useState("manual");
  const [sourceReference, setSourceReference] = useState("");
  const [observationQuery, setObservationQuery] = useState("");
  const [metrics, setMetrics] = useState("{}");
  const [brand, setBrand] = useState("");
  const [brandDomain, setBrandDomain] = useState("");
  const [prompt, setPrompt] = useState("");
  const [connectionId, setConnectionId] = useState(0);
  const [searchTerms, setSearchTerms] = useState("");
  const [gridName, setGridName] = useState("");
  const [columnKey, setColumnKey] = useState("organization.name");
  const [columnSource, setColumnSource] = useState<"manual" | "apollo">("apollo");
  const [gridId, setGridId] = useState(0);
  const [cell, setEditingCell] = useState<{ prospectId: number; columnKey: string } | null>(null);
  const [cellValue, setCellValue] = useState("");
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleKind, setScheduleKind] = useState<ObservationKind>("ai_visibility");
  const [frequency, setFrequency] = useState<"daily" | "weekly">("daily");

  const invalidate = async () => { await utils.intelligence.overview.invalidate(); };
  const record = trpc.intelligence.recordObservation.useMutation({ onSuccess: async result => { await invalidate(); setNotice(result.note); } });
  const measure = trpc.intelligence.measureAiVisibility.useMutation({ onSuccess: async () => { await invalidate(); setNotice("One model response was measured and stored with its usage evidence. No automatic retry was made."); setTab("observations"); } });
  const fetchAds = trpc.intelligence.fetchCompetitorAds.useMutation({ onSuccess: async result => { await invalidate(); setNotice(`Meta Ad Library returned ${result.returned} ads; ${result.imported} new immutable observations were stored.`); setTab("observations"); } });
  const createGrid = trpc.intelligence.createGrid.useMutation({ onSuccess: async grid => { await invalidate(); setGridId(grid.id); setNotice("Enrichment grid created. Select a cell to edit it or run an Apollo-backed column deliberately."); } });
  const setCell = trpc.intelligence.setCell.useMutation({ onSuccess: async () => { await invalidate(); setEditingCell(null); setNotice("Grid cell saved with manual-source evidence."); } });
  const enrich = trpc.intelligence.enrichColumn.useMutation({ onSuccess: async result => { await invalidate(); setNotice(`${result.results.filter(item => item.status === "completed").length} column cells enriched; failures and suppressions remain visible.`); } });
  const schedule = trpc.intelligence.scheduleObservation.useMutation({ onSuccess: async result => { await invalidate(); setNotice(result.note); } });
  const activeError = record.error ?? measure.error ?? fetchAds.error ?? createGrid.error ?? setCell.error ?? enrich.error ?? schedule.error;

  if (query.isLoading) return <LoadingState label="Loading dated intelligence evidence…" />;
  if (query.error) return <ErrorState error={query.error} />;
  const data = query.data;
  const selectedGrid = data?.grids.find(grid => grid.id === gridId) ?? data?.grids[0] ?? null;
  const prospects = data?.prospects ?? [];
  const metaConnections = connections.data?.connections.filter(connection => connection.provider === "meta") ?? [];

  const submitObservation = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    try {
      const parsedMetrics = JSON.parse(metrics) as Record<string, unknown>;
      record.mutate({ workspaceId, kind, subject, source, sourceReference, query: observationQuery || undefined, observedAt: new Date().toISOString(), metrics: parsedMetrics, evidence: { importMethod: "product_ui", providerAcceptance: false } });
    } catch { setNotice("Metrics must be a valid JSON object."); }
  };

  return <div className="page-stack">
    <PageTitle eyebrow="Dated intelligence + evidence" title="Observe the market without inventing certainty." description="Competitor ads, AI answers and competitive SEO stay attached to a source, timestamp and evidence hash. Live calls are deliberate; imports never become provider acceptance." />
    <Notice title="Observation is not attribution">A mention, ad snapshot or imported SEO metric describes one observed source and time. It does not establish market share, incrementality, customer acquisition or revenue uplift.</Notice>
    {notice ? <Notice title="Intelligence ledger">{notice}</Notice> : null}
    {activeError ? <Notice tone="error" title="Intelligence operation did not complete">{activeError.message}</Notice> : null}
    <div className="tab-list" role="tablist" aria-label="Intelligence workflows">
      {(["observations", "live", "enrichment", "schedules"] as const).map(value => <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? "tab-active" : ""} onClick={() => setTab(value)}>{tabLabel(value, titleCase)}</button>)}
    </div>

    {tab === "observations" ? <div className="space-y-6">
      <Panel><div className="panel-heading"><div><span className="eyebrow">Manual provider export or first-party evidence</span><h2>Record a dated observation</h2></div><ShieldCheck className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={submitObservation}>
        <div className="form-two"><Field label="Observation kind"><select value={kind} onChange={event => setKind(event.target.value as ObservationKind)}><option value="competitor_ad">Competitor ad</option><option value="ai_visibility">AI visibility</option><option value="competitive_seo">Competitive SEO</option></select></Field><Field label="Subject / brand / domain"><input required value={subject} onChange={event => setSubject(event.target.value)} /></Field></div>
        <div className="form-two"><Field label="Source"><input required value={source} onChange={event => setSource(event.target.value)} /></Field><Field label="Unique source reference"><input required value={sourceReference} onChange={event => setSourceReference(event.target.value)} placeholder="Export row ID, response ID or URL" /></Field></div>
        <Field label="Observed query"><input value={observationQuery} onChange={event => setObservationQuery(event.target.value)} /></Field>
        <Field label="Metrics JSON" hint="Examples: mentioned, ownDomainCited, backlinks, referringDomains, shareOfVoice."><textarea rows={4} value={metrics} onChange={event => setMetrics(event.target.value)} /></Field>
        <ActionButton type="submit" loading={record.isPending} disabled={!canWrite}>Save this observation</ActionButton>
      </form></Panel>
      <Panel><div className="panel-heading"><div><span className="eyebrow">Newest first · immutable</span><h2>Observation archive ({data?.observations.length ?? 0})</h2></div><Radar className="size-5 text-[var(--cyan)]" /></div>{data?.observations.length ? <div className="table-scroll"><table><thead><tr><th>Observed</th><th>Kind</th><th>Subject</th><th>Source</th><th>Metrics</th><th>Evidence</th></tr></thead><tbody>{data.observations.map(observation => <tr key={observation.id}><td>{dateLabel(observation.observedAt)}</td><td>{titleCase(observation.kind)}</td><td><strong>{observation.subject}</strong><small>{observation.query ?? "No query"}</small></td><td><strong>{observation.source}</strong><small>{observation.sourceReference}</small></td><td><code>{JSON.stringify(observation.metrics)}</code></td><td><StatusBadge value={observation.externalCallMade ? "provider_read" : "imported"} /><details><summary>Inspect evidence</summary><pre>{JSON.stringify(observation.evidence, null, 2)}</pre></details></td></tr>)}</tbody></table></div> : <EmptyState title="No observations yet" description="Import dated evidence or check live from the “Check now” tab." />}</Panel>
    </div> : null}

    {tab === "live" ? <div className="form-two">
      <Panel><div className="panel-heading"><div><span className="eyebrow">One billed model call · zero automatic retries</span><h2>Measure AI visibility</h2></div><Eye className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={event => { event.preventDefault(); if (workspaceId) measure.mutate({ workspaceId, brand, prompt, brandDomain: brandDomain || undefined, idempotencyKey: `ui-${crypto.randomUUID()}` }); }}><Field label="Brand"><input required value={brand} onChange={event => setBrand(event.target.value)} /></Field><Field label="Brand domain (optional)"><input value={brandDomain} onChange={event => setBrandDomain(event.target.value)} placeholder="example.com" /></Field><Field label="Buyer prompt"><textarea required rows={6} value={prompt} onChange={event => setPrompt(event.target.value)} /></Field><Notice tone="warning" title="Uses the site owner's AI quota">A completed response records mention and URL evidence. Usage is not a provider-reported monetary cost.</Notice><ActionButton type="submit" loading={measure.isPending} disabled={!canWrite}>Run one measurement</ActionButton></form></Panel>
      <Panel><div className="panel-heading"><div><span className="eyebrow">Tenant-owned Meta credential · public ad archive</span><h2>Read competitor ads</h2></div><Search className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={event => { event.preventDefault(); if (workspaceId) fetchAds.mutate({ workspaceId, connectionId, searchTerms }); }}><Field label="Meta connection"><select required value={connectionId} onChange={event => setConnectionId(Number(event.target.value))}><option value={0}>Select a connection</option>{metaConnections.map(connection => <option key={connection.id} value={connection.id}>{connection.accountName}</option>)}</select></Field><Field label="Advertiser or search terms"><input required value={searchTerms} onChange={event => setSearchTerms(event.target.value)} /></Field><Notice title="Permission still applies">The provider must authorize Ad Library API access. A rejected request is recorded as failed and is never retried automatically.</Notice><ActionButton type="submit" loading={fetchAds.isPending} disabled={!canWrite || !connectionId}>Read Ad Library once</ActionButton></form></Panel>
    </div> : null}

    {tab === "enrichment" ? <div className="space-y-6">
      <Panel><div className="panel-heading"><div><span className="eyebrow">Flexible per-column definitions</span><h2>Create an enrichment grid</h2></div><Grid3X3 className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={event => { event.preventDefault(); if (workspaceId) createGrid.mutate({ workspaceId, name: gridName, columns: [{ key: columnKey, label: columnKey, source: columnSource }] }); }}><div className="form-two"><Field label="Grid name"><input required value={gridName} onChange={event => setGridName(event.target.value)} /></Field><Field label="First column key"><input required value={columnKey} onChange={event => setColumnKey(event.target.value)} /></Field></div><Field label="Column source"><select value={columnSource} onChange={event => setColumnSource(event.target.value as "manual" | "apollo")}><option value="apollo">Apollo business data</option><option value="manual">Manual evidence</option></select></Field><ActionButton type="submit" disabled={!canWrite}>Create grid</ActionButton></form></Panel>
      {selectedGrid ? <Panel><div className="panel-heading"><div><span className="eyebrow">Prospects × columns</span><h2>{selectedGrid.name}</h2></div><Field label="Active grid"><select value={selectedGrid.id} onChange={event => setGridId(Number(event.target.value))}>{data?.grids.map(grid => <option key={grid.id} value={grid.id}>{grid.name}</option>)}</select></Field></div>
        {cell ? <form className="inline-actions" onSubmit={event => { event.preventDefault(); if (workspaceId) setCell.mutate({ workspaceId, gridId: selectedGrid.id, prospectId: cell.prospectId, columnKey: cell.columnKey, value: cellValue }); }}><input aria-label="Cell value" value={cellValue} onChange={event => setCellValue(event.target.value)} autoFocus /><ActionButton type="submit">Save cell</ActionButton><ActionButton type="button" variant="ghost" onClick={() => setEditingCell(null)}>Cancel</ActionButton></form> : null}
        <div className="table-scroll"><table><thead><tr><th>Business contact</th>{selectedGrid.columns.map(column => <th key={column.key}>{column.label}<small>{column.source}</small></th>)}</tr></thead><tbody>{prospects.map(prospect => <tr key={prospect.id}><td><strong>{prospect.fullName}</strong><small>{prospect.company ?? prospect.status}</small></td>{selectedGrid.columns.map(column => { const value = data?.values.find(item => item.gridId === selectedGrid.id && item.prospectId === prospect.id && item.columnKey === column.key); return <td key={column.key}><button className="text-link" onClick={() => { setEditingCell({ prospectId: prospect.id, columnKey: column.key }); setCellValue(typeof value?.value === "string" ? value.value : value?.value == null ? "" : JSON.stringify(value.value)); }} disabled={!canWrite}>{value?.value == null ? "Add value" : typeof value.value === "string" ? value.value : JSON.stringify(value.value)}</button>{value ? <StatusBadge value={value.status} /> : null}</td>; })}</tr>)}</tbody></table></div>
        <div className="inline-actions">{selectedGrid.columns.filter(column => column.source === "apollo").map(column => <ActionButton key={column.key} variant="secondary" onClick={() => workspaceId && enrich.mutate({ workspaceId, gridId: selectedGrid.id, columnKey: column.key, prospectIds: prospects.slice(0, 25).map(prospect => prospect.id) })} loading={enrich.isPending} disabled={!canWrite || !prospects.length}>Enrich {column.label} for first 25</ActionButton>)}</div>
      </Panel> : <EmptyState title="No enrichment grid" description="Create a grid above. Permissioned prospects come from the existing Engagers workflow." />}
    </div> : null}

    {tab === "schedules" ? <div className="form-two"><Panel><div className="panel-heading"><div><span className="eyebrow">Recurring, idempotent observations</span><h2>Schedule measurement</h2></div><RefreshCw className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={event => { event.preventDefault(); if (workspaceId) schedule.mutate({ workspaceId, name: scheduleName, kind: scheduleKind, frequency, subject, query: observationQuery || prompt, connectionId: scheduleKind === "competitor_ad" ? connectionId : undefined, brandDomain: brandDomain || undefined }); }}><Field label="Schedule name"><input required value={scheduleName} onChange={event => setScheduleName(event.target.value)} /></Field><div className="form-two"><Field label="Kind"><select value={scheduleKind} onChange={event => setScheduleKind(event.target.value as ObservationKind)}><option value="ai_visibility">AI visibility</option><option value="competitor_ad">Competitor ads</option><option value="competitive_seo">Competitive SEO</option></select></Field><Field label="Frequency"><select value={frequency} onChange={event => setFrequency(event.target.value as "daily" | "weekly")}><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field></div><Notice title="Uses the “Check now” tab inputs">Set the subject and query on the observation or AI form. Competitor ads also use the selected Meta connection. Competitive SEO remains blocked until a supported provider is configured.</Notice><ActionButton type="submit" disabled={!canWrite || !subject || !(observationQuery || prompt)}>Create schedule</ActionButton></form></Panel><Panel><div className="panel-heading"><div><span className="eyebrow">Execution is separate from scheduling</span><h2>Observation jobs</h2></div></div>{data?.observationJobs.length ? <div className="archive-list">{data.observationJobs.map(job => <div className="archive-row" key={job.id}><span><strong>{job.name}</strong><small>{job.frequency} · next {dateLabel(job.nextRunAt)}</small></span><StatusBadge value={job.enabled ? "scheduled" : "paused"} /></div>)}</div> : <EmptyState title="No observation schedules" description="Create one to use the existing executable automation-run ledger." />}</Panel></div> : null}
  </div>;
}
