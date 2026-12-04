import { useMemo, useState, type FormEvent } from "react";
import { FileSearch, Plus, RefreshCw, Search, Sparkles, Upload } from "lucide-react";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, PageTitle, Panel, StatusBadge, Localized } from "@/components/product/ui";
import { money, number, percent } from "@/lib/format";
import { AdvancedSeo } from "@/components/product/advanced-seo";

type Tab = "opportunities" | "content" | "returns" | "advanced";
type Intent = "informational" | "commercial" | "transactional" | "navigational";

function csvLine(value: string) {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === '"') {
      if (quoted && value[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) { cells.push(cell.trim()); cell = ""; }
    else cell += character;
  }
  cells.push(cell.trim());
  return cells;
}

export default function Seo() {
  const { workspaceId, canWrite, isAdmin } = useWorkspace();
  const utils = trpc.useUtils();
  const defaultEnd = useMemo(() => addUtcDays(toDateString(new Date()), -2), []);
  const [start, setStart] = useState(addUtcDays(defaultEnd, -29));
  const [end, setEnd] = useState(defaultEnd);
  const [tab, setTab] = useState<Tab>("opportunities");
  const [queryFilter, setQueryFilter] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [costOpen, setCostOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const [targetQuery, setTargetQuery] = useState("");
  const [targetPage, setTargetPage] = useState("https://");
  const [audience, setAudience] = useState("");
  const [intent, setIntent] = useState<Intent>("informational");
  const [draft, setDraft] = useState("");
  const [costDate, setCostDate] = useState(defaultEnd);
  const [costProvider, setCostProvider] = useState("Internal content team");
  const [costCategory, setCostCategory] = useState<"content" | "ai_tool" | "research" | "distribution" | "creator">("content");
  const [costAmount, setCostAmount] = useState("0");
  const [costEvent, setCostEvent] = useState("");
  const [outcomesCsv, setOutcomesCsv] = useState("date,page,conversions,revenue\n");
  const query = trpc.seo.overview.useQuery({ workspaceId: workspaceId ?? 0, start, end }, { enabled: workspaceId !== null });
  const selected = query.data?.projects.find(({ project }) => project.id === selectedId) ?? null;
  const invalidate = async () => { await utils.seo.overview.invalidate(); };
  const sync = trpc.seo.sync.useMutation({ onSuccess: async (result) => { await invalidate(); setMessage(result.message); } });
  const create = trpc.seo.createProject.useMutation({ onSuccess: async (result) => { await invalidate(); setCreateOpen(false); setSelectedId(result.id); setTab("content"); setMessage("SEO project created. Add evidence, generate a draft, then request independent review."); } });
  const save = trpc.seo.saveProject.useMutation({ onSuccess: async () => { await invalidate(); setMessage("Project changes saved in the tenant content ledger."); } });
  const generate = trpc.seo.generateContent.useMutation({ onSuccess: async (result) => { await invalidate(); const output = result.output as { draft?: unknown } | null; if (typeof output?.draft === "string") setDraft(output.draft); setMessage(`AI brief and draft ${result.reused ? "reused from the idempotent run" : "generated"}; human review is still required.`); } });
  const review = trpc.seo.reviewProject.useMutation({ onSuccess: async (result) => { await invalidate(); setMessage(`Content status changed to ${result.status}.`); } });
  const inspect = trpc.seo.inspectProject.useMutation({ onSuccess: async (result) => { await invalidate(); setMessage(result.status === "completed" ? "URL Inspection response persisted." : result.message ?? "URL Inspection did not complete."); } });
  const research = trpc.seo.researchProject.useMutation({ onSuccess: async (result) => { await invalidate(); setMessage(result.status === "completed" ? "Firecrawl page research persisted as project evidence." : result.message ?? "Page research did not complete."); } });
  const recordCost = trpc.seo.recordCost.useMutation({ onSuccess: async () => { await invalidate(); setCostOpen(false); setCostEvent(""); setMessage("Idempotent content cost recorded and included in ROI."); } });
  const recordOutcomes = trpc.seo.recordOutcomes.useMutation({ onSuccess: async (result) => { await invalidate(); setImportOpen(false); setMessage(`${result.rows} warehouse outcome rows imported. Search Console traffic was not inferred from conversions.`); } });

  const selectProject = (projectId: number) => {
    setSelectedId(projectId);
    const item = query.data?.projects.find(({ project }) => project.id === projectId)?.project;
    if (!item) return;
    setTitle(item.title);
    setTargetQuery(item.targetQuery);
    setTargetPage(item.targetPage);
    setAudience(item.audience);
    setIntent(item.searchIntent as Intent);
    setDraft(item.draft ?? "");
  };

  if (query.isLoading) return <LoadingState label="Reconciling search and content returns…" />;
  if (query.error) return <ErrorState error={query.error} />;
  const data = query.data;
  if (!data) return null;
  const filteredOpportunities = data.opportunities.filter((row) => `${row.query} ${row.page}`.toLowerCase().includes(queryFilter.toLowerCase()));
  const activeError = sync.error ?? create.error ?? save.error ?? generate.error ?? review.error ?? recordCost.error ?? recordOutcomes.error;
  const saveProject = (status?: "draft" | "in_review" | "archived") => {
    if (!workspaceId || !selected) return;
    save.mutate({ workspaceId, projectId: selected.project.id, title, targetQuery, targetPage, audience, searchIntent: intent, draft: draft.trim() ? draft : undefined, status });
  };
  const importOutcomes = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    const lines = outcomesCsv.trim().split(/\r?\n/).slice(1).filter(Boolean);
    const rows = lines.map((line) => {
      const [date, page, conversions, revenue] = csvLine(line);
      return { date: date ?? "", page: page ?? "", conversions: Number(conversions), revenue: Number(revenue) };
    });
    recordOutcomes.mutate({ workspaceId, rows });
  };

  return (
    <div className="page-stack">
      <PageTitle
        eyebrow="SEO + AI SEO operations"
        title="Search demand into measured content returns."
        description="Finalized Search Console facts, transparent opportunities, evidence-bound AI drafts, independent publication review, warehouse outcomes and content costs share one tenant ledger."
        actions={<><ActionButton variant="secondary" onClick={() => workspaceId && sync.mutate({ workspaceId, start, end })} loading={sync.isPending} disabled={!canWrite}><RefreshCw className="size-4" />Import from Google Search Console</ActionButton><ActionButton onClick={() => setCreateOpen(true)} disabled={!canWrite}><Plus className="size-4" />New content project</ActionButton></>}
      />
      <div className="analytics-controls seo-range" aria-label="SEO date range">
        <label>Start<input type="date" value={start} max={end} onChange={(event) => setStart(event.target.value)} /></label>
        <label>End<input type="date" value={end} min={start} max={defaultEnd} onChange={(event) => setEnd(event.target.value)} /></label>
      </div>
      {!canWrite ? <Notice title="Read-only measurement">The public demo shows example figures. Sign in to sync your own accounts or change content in your own workspace.</Notice> : null}
      {message ? <Notice tone="success" title="SEO updated">{message}</Notice> : null}
      {activeError ? <Notice tone="error" title="SEO operation did not complete">{activeError.message}</Notice> : null}
      <div className="metric-grid">
        <div className="metric"><span>Impressions</span><strong>{number(data.totals.impressions, true)}</strong><small>Finalized daily facts</small></div>
        <div className="metric"><span>Clicks</span><strong>{number(data.totals.clicks, true)}</strong><small>{percent(data.totals.ctr)} CTR</small></div>
        <div className="metric"><span>Average position</span><strong>{data.totals.averagePosition?.toFixed(1) ?? "—"}</strong><small>Impression weighted</small></div>
        <div className="metric"><span>Warehouse conversions</span><strong>{number(data.totals.conversions, true)}</strong><small>Not supplied by Search Console</small></div>
        <div className="metric"><span>Content cost</span><strong>{money(data.totals.cost, "USD", true)}</strong><small>{money(data.totals.netContribution, "USD", true)} net contribution</small></div>
        <div className="metric metric-emphasis"><span>Content ROI</span><strong>{percent(data.totals.roi)}</strong><small>(Revenue − cost) / cost</small></div>
      </div>
      <div className="tab-list" role="tablist" aria-label="SEO workspace views">{(["opportunities", "content", "returns", "advanced"] as Tab[]).map((value) => <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? "tab-active" : ""} onClick={() => setTab(value)}>{value === "opportunities" ? `Search ideas (${data.opportunities.length})` : value === "content" ? `Content projects (${data.projects.length})` : value === "returns" ? <Localized text="Results & imports" /> : <Localized text="Advanced SEO" />}</button>)}</div>

      {tab === "opportunities" ? <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Transparent prioritization</span><h2>Query and page opportunities</h2></div><Field label="Filter archive"><div className="input-with-icon"><Search className="size-4" /><input value={queryFilter} onChange={(event) => setQueryFilter(event.target.value)} placeholder="Query or page" /></div></Field></div>
        <Notice title="Prioritization, not a forecast">Pages score higher when they are seen often, rank just below the top results and get fewer clicks than usual. Scores do not predict traffic or revenue.</Notice>
        {filteredOpportunities.length ? <div className="table-scroll"><table><thead><tr><th>Query / page</th><th>Score</th><th>Impressions</th><th>Clicks</th><th>CTR</th><th>Position</th><th>Conversions</th><th>Revenue</th></tr></thead><tbody>{filteredOpportunities.map((row) => <tr key={`${row.query}-${row.page}`}><td><strong>{row.query || "Page-level outcome"}</strong><small className="url-cell">{row.page}</small></td><td><strong>{row.opportunityScore.toFixed(1)}</strong><div className="bar-track"><div className="bar-fill" style={{ width: `${row.opportunityScore}%` }} /></div></td><td>{number(row.impressions)}</td><td>{number(row.clicks)}</td><td>{percent(row.ctr)}</td><td>{row.averagePosition?.toFixed(1) ?? "—"}</td><td>{number(row.conversions)}</td><td>{money(row.revenue)}</td></tr>)}</tbody></table></div> : <EmptyState title="No matching search facts" description="Synchronize a verified Search Console property or adjust the filter and date range." />}
      </Panel> : null}

      {tab === "content" ? <div className="seo-content-layout"><Panel>
        <div className="panel-heading"><div><span className="eyebrow">Brief → draft → independent review</span><h2>Content project archive</h2></div></div>
        {data.projects.length ? <div className="archive-list">{data.projects.map(({ project, performance }) => <button key={project.id} className={selectedId === project.id ? "archive-row archive-selected" : "archive-row"} onClick={() => selectProject(project.id)}><span><strong>{project.title}</strong><small>{project.targetQuery}</small></span><StatusBadge value={project.status} /><span className="archive-metric">{percent(performance.roi)} ROI</span></button>)}</div> : <EmptyState title="No content projects" description="Create a project from a target query, page and audience." />}
      </Panel><Panel className="sticky-inspector">
        {selected ? <><div className="panel-heading"><div><span className="eyebrow">Project inspector · #{selected.project.id}</span><h2>{selected.project.title}</h2></div><StatusBadge value={selected.project.status} /></div><div className="inspector-actions"><ActionButton variant="secondary" onClick={() => workspaceId && generate.mutate({ workspaceId, projectId: selected.project.id, idempotencyKey: crypto.randomUUID() })} loading={generate.isPending} disabled={!canWrite}><Sparkles className="size-4" />AI brief + draft</ActionButton><ActionButton variant="ghost" onClick={() => workspaceId && research.mutate({ workspaceId, projectId: selected.project.id })} loading={research.isPending} disabled={!canWrite}>Research page</ActionButton><ActionButton variant="ghost" onClick={() => workspaceId && inspect.mutate({ workspaceId, projectId: selected.project.id })} loading={inspect.isPending} disabled={!canWrite}><FileSearch className="size-4" />Inspect URL</ActionButton></div><form className="form-stack" onSubmit={(event) => { event.preventDefault(); saveProject("in_review"); }}><Field label="Title"><input required minLength={3} value={title} onChange={(event) => setTitle(event.target.value)} disabled={!canWrite} /></Field><Field label="Target query"><input required value={targetQuery} onChange={(event) => setTargetQuery(event.target.value)} disabled={!canWrite} /></Field><Field label="Target page"><input required type="url" value={targetPage} onChange={(event) => setTargetPage(event.target.value)} disabled={!canWrite} /></Field><Field label="Audience"><textarea required rows={3} value={audience} onChange={(event) => setAudience(event.target.value)} disabled={!canWrite} /></Field><Field label="Search intent"><select value={intent} onChange={(event) => setIntent(event.target.value as Intent)} disabled={!canWrite}>{["informational", "commercial", "transactional", "navigational"].map((value) => <option key={value}>{value}</option>)}</select></Field><Field label="Human-editable draft" hint="AI generation moves the project into review but never approves or publishes it."><textarea rows={14} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={!canWrite} placeholder="Generate an evidence-bound draft or write at least 100 characters." /></Field><div className="card-actions"><ActionButton type="button" variant="secondary" onClick={() => saveProject()} loading={save.isPending} disabled={!canWrite}>Save edits</ActionButton><ActionButton type="submit" disabled={!canWrite || !selected.project.brief || draft.trim().length < 100}>Send for approval</ActionButton></div></form>{selected.project.brief ? <details><summary>Structured brief and evidence caveats</summary><pre>{JSON.stringify(selected.project.brief, null, 2)}</pre></details> : null}{selected.project.inspection ? <details><summary>URL Inspection and page research</summary><pre>{JSON.stringify(selected.project.inspection, null, 2)}</pre></details> : null}<div className="review-strip"><span>Second-person publication control</span><div className="inline-actions"><ActionButton variant="secondary" onClick={() => workspaceId && review.mutate({ workspaceId, projectId: selected.project.id, decision: "approved" })} disabled={!isAdmin}>Approve</ActionButton><ActionButton onClick={() => workspaceId && review.mutate({ workspaceId, projectId: selected.project.id, decision: "published" })} disabled={!isAdmin}>Record publication</ActionButton></div><small>A different workspace administrator from the creator must review. Publication records an external editorial action; this module does not claim to update your CMS.</small></div></> : <EmptyState title="Select a content project" description="Inspect its brief, evidence, draft, review and publication state here." />}
      </Panel></div> : null}

      {tab === "returns" ? <><div className="section-action-row"><p>Traffic, warehouse outcomes and content spend remain separately attributable.</p><div className="inline-actions"><ActionButton variant="secondary" onClick={() => setImportOpen(true)} disabled={!canWrite}><Upload className="size-4" />Import outcomes</ActionButton><ActionButton onClick={() => setCostOpen(true)} disabled={!canWrite || data.projects.length === 0}><Plus className="size-4" />Record content cost</ActionButton></div></div><div className="overview-secondary-grid"><Panel><div className="panel-heading"><div><span className="eyebrow">Project unit economics</span><h2>Content returns</h2></div></div><div className="table-scroll"><table><thead><tr><th>Project</th><th>Revenue</th><th>Cost</th><th>Net</th><th>ROI</th></tr></thead><tbody>{data.projects.map(({ project, performance }) => <tr key={project.id}><td><strong>{project.title}</strong><small>{project.status}</small></td><td>{money(performance.revenue)}</td><td>{money(performance.cost)}</td><td className={performance.netContribution >= 0 ? "positive" : "negative"}>{money(performance.netContribution)}</td><td>{percent(performance.roi)}</td></tr>)}</tbody></table></div></Panel><Panel><div className="panel-heading"><div><span className="eyebrow">Daily evidence</span><h2>Search and outcome series</h2></div></div><div className="table-scroll series-table"><table><thead><tr><th>Date</th><th>Impressions</th><th>Clicks</th><th>Conversions</th><th>Revenue</th></tr></thead><tbody>{data.series.map((row) => <tr key={row.date}><td>{row.date}</td><td>{number(row.impressions)}</td><td>{number(row.clicks)}</td><td>{number(row.conversions)}</td><td>{money(row.revenue)}</td></tr>)}</tbody></table></div></Panel></div><Panel><div className="panel-heading"><div><span className="eyebrow">Measurement contract</span><h2>What each number means</h2></div></div><dl className="definition-list"><div><dt>Search traffic</dt><dd>Search Console finalized daily rows, grouped by query, page, country and device.</dd></div><div><dt>Conversions and revenue</dt><dd>Warehouse-supplied outcome rows; never inferred from Search Console.</dd></div><div><dt>Position</dt><dd>Impression-weighted average across the selected rows.</dd></div><div><dt>ROI</dt><dd>(Revenue − content cost) / content cost; zero-cost ROI is unavailable, not infinity.</dd></div></dl></Panel></> : null}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="New SEO content project" description="Start with a real target page, audience and query. Generation and provider research remain separate deliberate operations."><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId) create.mutate({ workspaceId, title, targetQuery, targetPage, audience, searchIntent: intent }); }}><Field label="Project title"><input required minLength={3} value={title} onChange={(event) => setTitle(event.target.value)} /></Field><Field label="Target query"><input required minLength={2} value={targetQuery} onChange={(event) => setTargetQuery(event.target.value)} /></Field><Field label="Target page"><input required type="url" value={targetPage} onChange={(event) => setTargetPage(event.target.value)} /></Field><Field label="Audience"><textarea required minLength={5} rows={3} value={audience} onChange={(event) => setAudience(event.target.value)} /></Field><Field label="Search intent"><select value={intent} onChange={(event) => setIntent(event.target.value as Intent)}>{["informational", "commercial", "transactional", "navigational"].map((value) => <option key={value}>{value}</option>)}</select></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={create.isPending}>Create project</ActionButton></div></form></Modal>

      <Modal open={costOpen} onClose={() => setCostOpen(false)} title="Record content cost" description="An external event ID makes repeated imports idempotent. Cost is included in content ROI."><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId && selectedId) recordCost.mutate({ workspaceId, projectId: selectedId, date: costDate, provider: costProvider, category: costCategory, amount: Number(costAmount), externalEventId: costEvent }); }}><Field label="Project"><select required value={selectedId ?? ""} onChange={(event) => setSelectedId(Number(event.target.value))}><option value="" disabled>Select project</option>{data.projects.map(({ project }) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></Field><div className="form-two"><Field label="Cost date"><input required type="date" value={costDate} onChange={(event) => setCostDate(event.target.value)} /></Field><Field label="Amount (USD)"><input required type="number" min="0" step="0.01" value={costAmount} onChange={(event) => setCostAmount(event.target.value)} /></Field></div><Field label="Provider"><input required value={costProvider} onChange={(event) => setCostProvider(event.target.value)} /></Field><Field label="Category"><select value={costCategory} onChange={(event) => setCostCategory(event.target.value as typeof costCategory)}>{["content", "ai_tool", "research", "distribution", "creator"].map((value) => <option key={value}>{value}</option>)}</select></Field><Field label="External event ID" hint="Use a stable invoice, payroll or provider event identifier."><input required minLength={3} value={costEvent} onChange={(event) => setCostEvent(event.target.value)} placeholder="invoice-2026-001" /></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setCostOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={recordCost.isPending} disabled={!selectedId}>Record cost</ActionButton></div></form></Modal>

      <Modal open={importOpen} onClose={() => setImportOpen(false)} title="Import warehouse SEO outcomes" description="CSV columns: date,page,conversions,revenue. One row per date and landing page; values must be nonnegative." wide><form className="form-stack" onSubmit={importOutcomes}><Field label="Outcome CSV" hint="Up to 5,000 rows. Quote page URLs containing commas. Existing warehouse rows for the same date and page are updated."><textarea required rows={12} value={outcomesCsv} onChange={(event) => setOutcomesCsv(event.target.value)} /></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setImportOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={recordOutcomes.isPending}>Validate and import</ActionButton></div></form></Modal>
      {tab === "advanced" ? <AdvancedSeo /> : null}
    </div>
  );
}
