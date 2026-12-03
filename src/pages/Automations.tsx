import { useState, type FormEvent } from "react";
import { Bot, Clock3, ExternalLink, Play, Plus, RefreshCw, Wrench } from "lucide-react";
import { Link } from "react-router";
import { workflowCatalog } from "@contracts/catalog";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, Field, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel, titleCase } from "@/lib/format";

type Tab = "kimi" | "workflows" | "jobs" | "tools";

const workflowPaths: Record<string, string> = {
  "analytics-dashboard": "/dashboards",
  "performance-analyst": "/automations",
  "google-ads-guardrails": "/approvals",
  "static-ads": "/creative",
  "creative-director": "/creative",
  "swipe-warehouse": "/creative",
  "ugc-video": "/video",
  "human-creators": "/video",
  "post-to-video": "/video",
  "ai-video-editor": "/video",
  "tesseract-motion": "/video",
  seo: "/seo",
  "ai-seo-tool": "/seo",
  "ad-spy": "/creative",
  "enrichment-tables": "/growth",
  "linkedin-engagers": "/growth",
};

function isoDateDaysAgo(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

export default function Automations() {
  const { workspaceId, canWrite, isAuthenticated } = useWorkspace();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("kimi");
  const [kind, setKind] = useState<"performance_analysis" | "static_concepts" | "creative_director">("performance_analysis");
  const [brief, setBrief] = useState("Which campaigns and owners created the strongest net contribution, and what should we validate next?");
  const [message, setMessage] = useState("");
  const [jobName, setJobName] = useState("Daily measurement snapshot");
  const [jobKind, setJobKind] = useState<"performance_snapshot" | "warehouse_sync" | "creative_review">("performance_snapshot");
  const [frequency, setFrequency] = useState<"hourly" | "daily" | "weekly">("daily");
  const [toolName, setToolName] = useState("warehouse.explore_schema");
  const [connectionId, setConnectionId] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [readStart, setReadStart] = useState(() => isoDateDaysAgo(30));
  const [readEnd, setReadEnd] = useState(() => isoDateDaysAgo(1));
  const models = trpc.agent.models.useQuery(undefined, { enabled: false, retry: false });
  const agent = trpc.agent.run.useMutation({ onSuccess: async () => { await utils.creative.list.invalidate(); setMessage("Kimi run completed and persisted with its model, evidence boundary and usage metadata."); } });
  const jobs = trpc.data.jobs.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const createJob = trpc.data.createJob.useMutation({ onSuccess: async () => { await utils.data.jobs.invalidate(); setMessage("Scheduled job metadata created. Production Temporal workers execute the durable schedule."); } });
  const toggleJob = trpc.data.toggleJob.useMutation({ onSuccess: async () => { await utils.data.jobs.invalidate(); } });
  const tools = trpc.tool.catalog.useQuery();
  const runs = trpc.tool.runs.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const connections = trpc.workspace.connections.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const campaigns = trpc.workspace.campaigns.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const executeTool = trpc.tool.execute.useMutation({ onSuccess: async (result) => { await utils.tool.runs.invalidate(); setMessage(String(result.output.message ?? (result.status === "completed" ? "Tool completed and recorded." : "Tool run recorded."))); } });
  const selectedTool = tools.data?.tools.find((tool) => tool.name === toolName);
  const providerRead = toolName === "meta.get_insights" || toolName === "google_ads.search_terms";
  const provider = toolName === "meta.get_insights" ? "meta" : toolName === "google_ads.search_terms" ? "google_ads" : null;
  const providerConnections = connections.data?.filter((connection) => connection.provider === provider) ?? [];
  const providerCampaigns = campaigns.data?.filter(({ campaign }) => String(campaign.connectionId ?? "") === connectionId) ?? [];
  const submitAgent = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    agent.reset();
    agent.mutate({ workspaceId, kind, brief, idempotencyKey: crypto.randomUUID() });
  };
  const submitTool = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    executeTool.reset();
    const toolInput = providerRead
      ? { connectionId: Number(connectionId), campaignId: campaignId ? Number(campaignId) : undefined, start: readStart, end: readEnd }
      : toolName === "warehouse.publish_query" ? { title: "Saved warehouse analysis" } : {};
    executeTool.mutate({ workspaceId, toolName, input: toolInput });
  };
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Kimi agents + durable runtime" title="Reasoning with a provenance trail." description="Grounded analysis, five-concept generation and creative-direction review use runtime-discovered Kimi models. Tool calls and schedules remain explicit and inspectable." actions={<ActionButton variant="secondary" onClick={() => models.refetch()} disabled={!isAuthenticated} loading={models.isFetching}><RefreshCw className="size-4" />Check AI connection</ActionButton>} />
      {models.data ? <Notice tone="success" title="Runtime model discovery succeeded">Default model: {models.data.defaultModelId} · {models.data.models.length} available. No model ID is hardcoded in the application.</Notice> : null}
      {models.error ? <Notice tone="warning" title="Model discovery unavailable">{models.error.message}</Notice> : null}
      {message ? <Notice tone="success" title="Runtime update">{message}</Notice> : null}
      <div className="tab-list" role="tablist" aria-label="Automation views">{(["kimi", "workflows", "jobs", "tools"] as Tab[]).map((value) => <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? "tab-active" : ""} onClick={() => setTab(value)}>{value === "kimi" ? "AI assistants" : titleCase(value)}</button>)}</div>
      {tab === "kimi" ? <div className="agent-grid"><Panel><div className="panel-heading"><div><span className="eyebrow">Server-side AI SDK</span><h2>Run a grounded agent</h2></div><Bot className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={submitAgent}><Field label="Agent workflow"><select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}><option value="performance_analysis">Warehouse performance analysis</option><option value="static_concepts">Five static-ad concepts</option><option value="creative_director">Creative-director review</option></select></Field><Field label={kind === "performance_analysis" ? "Question" : "Brief and supplied evidence"} hint={kind === "performance_analysis" ? "The server supplies the current 30-day tenant-scoped metric evidence." : "Kimi receives only the brief you provide; no unprovided media is inspected."}><textarea required minLength={10} rows={8} value={brief} onChange={(event) => setBrief(event.target.value)} /></Field><ActionButton type="submit" loading={agent.isPending} disabled={!canWrite}><Play className="size-4" />Run with AI</ActionButton></form>{!canWrite ? <Notice title="AI calls require a writable workspace">Public-demo visitors cannot spend the site owner's AI quota. Sign in and use your own workspace.</Notice> : null}{agent.error ? <Notice tone="warning" title="Kimi run did not complete">{agent.error.message}</Notice> : null}</Panel><Panel className="agent-output"><div className="panel-heading"><div><span className="eyebrow">Run output</span><h2>{agent.data ? "Completed with evidence boundaries" : "No run selected"}</h2></div>{agent.data ? <StatusBadge value={agent.data.status} /> : null}</div>{agent.data ? <><dl className="run-meta"><div><dt>Run ID</dt><dd>{agent.data.id}</dd></div><div><dt>Model</dt><dd>{agent.data.modelId ?? "Not recorded"}</dd></div><div><dt>Reused idempotent result</dt><dd>{agent.data.reused ? "Yes" : "No"}</dd></div></dl><pre>{JSON.stringify(agent.data.output, null, 2)}</pre></> : <EmptyState title="Ready for a deliberate run" description="Results appear here with the actual runtime model ID and stored structured output. No fallback model or fabricated result is used." />}</Panel></div> : null}
      {tab === "workflows" ? <div className="workflow-grid">{workflowCatalog.map((workflow) => <Panel as="article" key={workflow.slug} className="workflow-card"><span className="eyebrow">{workflow.stage}</span><h2>{workflow.name}</h2><p>{workflow.description}</p><span className="workflow-slug">{workflow.slug}</span><Link className="text-link" to={workflowPaths[workflow.slug] ?? "/automations"}>Open working module <ExternalLink className="size-3.5" /></Link></Panel>)}</div> : null}
      {tab === "jobs" ? <><div className="data-two-column"><Panel><div className="panel-heading"><div><span className="eyebrow">Durable schedules</span><h2>Create runtime job</h2></div><Clock3 className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId) createJob.mutate({ workspaceId, name: jobName, kind: jobKind, frequency }); }}><Field label="Name"><input required minLength={2} value={jobName} onChange={(event) => setJobName(event.target.value)} /></Field><div className="form-two"><Field label="Kind"><select value={jobKind} onChange={(event) => setJobKind(event.target.value as typeof jobKind)}>{["performance_snapshot", "warehouse_sync", "creative_review"].map((value) => <option key={value}>{titleCase(value)}</option>)}</select></Field><Field label="Frequency"><select value={frequency} onChange={(event) => setFrequency(event.target.value as typeof frequency)}><option value="hourly">Hourly</option><option value="daily">Daily · 09:00 UTC</option><option value="weekly">Monday · 09:00 UTC</option></select></Field></div><ActionButton type="submit" disabled={!canWrite} loading={createJob.isPending}><Plus className="size-4" />Create job</ActionButton></form>{createJob.error ? <Notice tone="error" title="Job not created">{createJob.error.message}</Notice> : null}</Panel><Panel className="definition-panel"><span className="eyebrow">Temporal boundary</span><h2>Schedules are not pretend executions.</h2><p>This control plane stores the job definition and next run. The production Python worker maps these definitions to durable Temporal workflows with retries, heartbeats and idempotency keys.</p><p>Kafka carries normalized facts; Temporal coordinates work. Fluvio remains limited to lightweight edge ingestion.</p></Panel></div><Panel><div className="panel-heading"><div><span className="eyebrow">Workspace schedules</span><h2>Job registry</h2></div></div>{jobs.data?.length ? <div className="table-scroll"><table><thead><tr><th>Job</th><th>Frequency</th><th>Status</th><th>Next run</th><th>Last run</th><th>Action</th></tr></thead><tbody>{jobs.data.map((job) => <tr key={job.id}><td><strong>{job.name}</strong><small>{titleCase(job.kind)}</small></td><td>{titleCase(job.frequency)}</td><td><StatusBadge value={job.enabled ? "active" : "paused"} /></td><td>{dateLabel(job.nextRunAt)}</td><td>{dateLabel(job.lastRunAt)}</td><td><ActionButton variant="ghost" disabled={!canWrite} onClick={() => workspaceId && toggleJob.mutate({ workspaceId, jobId: job.id, enabled: !job.enabled })}>{job.enabled ? "Pause" : "Enable"}</ActionButton></td></tr>)}</tbody></table></div> : <EmptyState title="No jobs scheduled" description="Create a snapshot, sync or creative-review schedule." />}</Panel></> : null}
      {tab === "tools" ? <><div className="data-two-column"><Panel><div className="panel-heading"><div><span className="eyebrow">Explicit tool runner</span><h2>Validate a tool call</h2></div><Wrench className="size-5 text-[var(--cyan)]" /></div><form className="form-stack" onSubmit={submitTool}><Field label="Tool"><select value={toolName} onChange={(event) => setToolName(event.target.value)}>{tools.data?.tools.map((tool) => <option key={tool.name} value={tool.name}>{tool.name}</option>)}</select></Field>{selectedTool ? <div className="tool-definition"><StatusBadge value={selectedTool.availability} /><p>{selectedTool.description}</p><small>{selectedTool.provider} · {selectedTool.writes ? "Write-capable / governed" : "Read-only"}</small></div> : null}{providerRead ? <><Field label="Provider connection" hint="Only workspace connections matching the selected provider are shown."><select required value={connectionId} onChange={(event) => { setConnectionId(event.target.value); setCampaignId(""); }}><option value="">Select connection</option>{providerConnections.map((connection) => <option key={connection.id} value={connection.id}>{connection.accountName} · {connection.externalAccountId ?? "No account ID"}</option>)}</select></Field><Field label="Campaign filter (optional)"><select value={campaignId} onChange={(event) => setCampaignId(event.target.value)}><option value="">All campaigns on the connection</option>{providerCampaigns.map(({ campaign }) => <option key={campaign.id} value={campaign.id}>{campaign.name}{campaign.externalId ? "" : " · No external ID"}</option>)}</select></Field><div className="form-two"><Field label="Start date"><input required type="date" value={readStart} max={readEnd} onChange={(event) => setReadStart(event.target.value)} /></Field><Field label="End date"><input required type="date" value={readEnd} min={readStart} max={isoDateDaysAgo(0)} onChange={(event) => setReadEnd(event.target.value)} /></Field></div><Notice title="Direct provider read">One deliberate request is made. Results are recorded in the tool ledger; local performance facts are not overwritten.</Notice></> : null}<ActionButton type="submit" loading={executeTool.isPending} disabled={!isAuthenticated || (providerRead && !connectionId)}><Play className="size-4" />Run tool</ActionButton></form>{executeTool.error ? <Notice tone="error" title="Tool failed">{executeTool.error.message}</Notice> : null}{executeTool.data ? <pre className="tool-output">{JSON.stringify(executeTool.data.output, null, 2)}</pre> : null}</Panel><Panel className="definition-panel"><span className="eyebrow">Honest adapter boundary</span><h2>Blocked is a valid result.</h2><p>A catalog entry is not evidence of a live account. Meta insights and Google Ads search terms now make real configured reads; missing credentials stay blocked and failed responses are never reported as success.</p><p>Media, enrichment, outbound and platform writes route to their governed modules. Kimi, warehouse, ingestion, storage and runtime tools retain their dedicated working paths.</p></Panel></div><Panel><div className="panel-heading"><div><span className="eyebrow">Tool-run ledger</span><h2>Recent executions</h2></div></div>{runs.data?.length ? <div className="table-scroll"><table><thead><tr><th>Tool</th><th>Provider</th><th>Status</th><th>Created</th><th>Output</th></tr></thead><tbody>{runs.data.map((run) => <tr key={run.id}><td><strong>{run.toolName}</strong><small>#{run.id}</small></td><td>{run.provider}</td><td><StatusBadge value={run.status} /></td><td>{dateLabel(run.createdAt)}</td><td><details><summary>Inspect</summary><pre>{JSON.stringify(run.output, null, 2)}</pre></details></td></tr>)}</tbody></table></div> : <EmptyState title="No tool runs" description="Run a built-in or credential-bound tool to create an auditable result." />}</Panel></> : null}
    </div>
  );
}
