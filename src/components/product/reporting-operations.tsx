import { useState, type FormEvent } from "react";
import { Download, FileCheck2, Play, Plus } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { ActionButton, EmptyState, Field, Notice, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel } from "@/lib/format";

function bytesLabel(value: number | null) {
  if (value === null) return "No stored object";
  return value < 1024 ? `${value} bytes` : `${(value / 1024).toFixed(1)} KiB`;
}

function PreferenceForm({ workspaceId, canWrite, preference, onSaved }: {
  workspaceId: number;
  canWrite: boolean;
  preference: {
    reportReadyInApp: boolean;
    reportReadyEmail: boolean;
    freshnessInApp: boolean;
    deliveryFailureInApp: boolean;
  } | null;
  onSaved: (message: string) => Promise<void>;
}) {
  const [values, setValues] = useState({
    reportReadyInApp: preference?.reportReadyInApp ?? true,
    reportReadyEmail: preference?.reportReadyEmail ?? false,
    freshnessInApp: preference?.freshnessInApp ?? true,
    deliveryFailureInApp: preference?.deliveryFailureInApp ?? true,
  });
  const save = trpc.reporting.savePreferences.useMutation({
    onSuccess: async result => onSaved(result.message),
  });
  const toggle = (key: keyof typeof values) => setValues(current => ({ ...current, [key]: !current[key] }));
  return <form className="form-stack" onSubmit={event => { event.preventDefault(); save.mutate({ workspaceId, ...values }); }}>
    {([
      ["reportReadyInApp", "Report-ready workspace notification"],
      ["reportReadyEmail", "Email when a report is ready"],
      ["freshnessInApp", "Stale-source workspace alert"],
      ["deliveryFailureInApp", "Email failure workspace alert"],
    ] as const).map(([key, label]) => <label className="check-row" key={key}><input type="checkbox" checked={values[key]} onChange={() => toggle(key)} disabled={!canWrite} /><span>{label}</span></label>)}
    <p className="selection-copy">Preferences are not delivery evidence. Email requires the schedule owner’s account email and a tested Resend connection. Provider acceptance does not prove inbox delivery.</p>
    {save.error ? <Notice tone="error" title="Preferences not saved">{save.error.message}</Notice> : null}
    <ActionButton type="submit" disabled={!canWrite} loading={save.isPending}>Save my preferences</ActionButton>
  </form>;
}

export function ReportingOperations({ workspaceId, canWrite, readOnlyDemo }: {
  workspaceId: number;
  canWrite: boolean;
  readOnlyDemo: boolean;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState("Weekly performance and revenue evidence");
  const [frequency, setFrequency] = useState<"hourly" | "daily" | "weekly">("weekly");
  const [lookbackDays, setLookbackDays] = useState(30);
  const [freshnessHours, setFreshnessHours] = useState(48);
  const [message, setMessage] = useState("");
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const overview = trpc.reporting.overview.useQuery({ workspaceId }, { retry: false });
  const refresh = async () => {
    await Promise.all([utils.reporting.overview.invalidate(), utils.connectivity.overview.invalidate()]);
  };
  const onSaved = async (text: string) => { setMessage(text); await refresh(); };
  const create = trpc.connectivity.createJob.useMutation({
    onSuccess: async () => onSaved("Report schedule saved. It will be claimed by the authenticated general-automation dispatcher when due, or you can run it once now."),
    onError: error => setMessage(error.message),
  });
  const run = trpc.connectivity.runJob.useMutation({
    onSuccess: async result => onSaved(result?.message ?? `Report run ${result?.status ?? "recorded"}.`),
    onError: error => setMessage(error.message),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate({ workspaceId, name, kind: "performance_report", frequency, lookbackDays, freshnessHours });
  };
  const download = async (reportRunId: number) => {
    setDownloadingId(reportRunId);
    setMessage("");
    try {
      const result = await utils.reporting.download.fetch({ workspaceId, reportRunId });
      const anchor = document.createElement("a");
      anchor.href = result.url;
      anchor.target = "_blank";
      anchor.rel = "noreferrer";
      anchor.download = result.fileName ?? "performance-report.md";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setMessage(`Short-lived download opened for ${result.fileName}. The URL was not persisted.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The report download could not be opened");
    } finally {
      setDownloadingId(null);
    }
  };
  const jobs = trpc.connectivity.overview.useQuery({ workspaceId }, { retry: false });
  const reportJobs = jobs.data?.jobs.filter(job => job.kind === "performance_report") ?? [];
  const busy = create.isPending || run.isPending;
  return <section className="page-stack" aria-label="Scheduled evidence reports">
    <div className="seo-two-column">
      <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Object-backed evidence</span><h2>Schedule a performance report</h2></div><Plus className="size-5 text-[var(--cyan)]" /></div>
        <form className="form-stack" onSubmit={submit}>
          <Field label="Report name"><input value={name} onChange={event => setName(event.target.value)} minLength={2} maxLength={180} required disabled={!canWrite} /></Field>
          <div className="form-two">
            <Field label="Frequency"><select value={frequency} onChange={event => setFrequency(event.target.value as typeof frequency)} disabled={!canWrite}><option value="hourly">Hourly</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field>
            <Field label="Observation window" hint="1–90 days"><input type="number" min={1} max={90} value={lookbackDays} onChange={event => setLookbackDays(Number(event.target.value))} required disabled={!canWrite} /></Field>
          </div>
          <Field label="Freshness threshold" hint="Source updates older than this many hours produce a stale alert; they are not silently replaced."><input type="number" min={1} max={720} value={freshnessHours} onChange={event => setFreshnessHours(Number(event.target.value))} required disabled={!canWrite} /></Field>
          <ActionButton type="submit" disabled={!canWrite || busy} loading={create.isPending}>Save report schedule</ActionButton>
        </form>
        <p className="selection-copy">Reports aggregate persisted campaign, CRM, offline-sale, and revenue-assurance evidence. They do not invent missing outcomes or prove incrementality. Generated objects consume storage and runtime quota.</p>
      </Panel>
      <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Your delivery choices</span><h2>Notification preferences</h2></div><FileCheck2 className="size-5 text-[var(--cyan)]" /></div>
        <PreferenceForm key={overview.data?.preference?.updatedAt?.toString() ?? "defaults"} workspaceId={workspaceId} canWrite={canWrite} preference={overview.data?.preference ?? null} onSaved={onSaved} />
      </Panel>
    </div>
    {message ? <Notice title="Reporting result">{message}</Notice> : null}
    {overview.error ? <Notice tone="error" title="Reporting evidence unavailable">{overview.error.message}</Notice> : null}
    <Panel>
      <div className="panel-heading"><div><span className="eyebrow">Durable schedules</span><h2>Report jobs</h2></div></div>
      {!reportJobs.length ? <EmptyState title="No report schedules" description="Create a report schedule above. Saving the definition does not claim that a file has been generated." /> : <div className="table-scroll"><table><thead><tr><th>Schedule</th><th>Next run</th><th>Last run</th><th>Action</th></tr></thead><tbody>{reportJobs.map(job => <tr key={job.id}><td><strong>{job.name}</strong><small>{String(job.config?.lookbackDays ?? 30)}-day window · {String(job.config?.freshnessHours ?? 48)}-hour freshness threshold</small></td><td>{dateLabel(job.nextRunAt)}</td><td>{dateLabel(job.lastRunAt)}</td><td><ActionButton variant="secondary" disabled={!canWrite || busy} loading={run.isPending && run.variables?.jobId === job.id} onClick={() => run.mutate({ workspaceId, jobId: job.id, idempotencyKey: crypto.randomUUID() })}><Play className="size-4" />Generate once</ActionButton></td></tr>)}</tbody></table></div>}
    </Panel>
    <Panel>
      <div className="panel-heading"><div><span className="eyebrow">Generation and read-back</span><h2>Report evidence</h2></div></div>
      {!overview.data?.runs.length ? <EmptyState title="No generated reports" description="Run a report schedule. A ready row requires matching storage metadata and content checksum." /> : <div className="table-scroll"><table><thead><tr><th>Report</th><th>Status</th><th>Freshness</th><th>Object evidence</th><th>Download</th></tr></thead><tbody>{overview.data.runs.map(report => <tr key={report.id}><td><strong>{report.fileName ?? `Report run #${report.id}`}</strong><small>{dateLabel(report.periodStart)} – {dateLabel(report.periodEnd)}</small>{report.errorMessage ? <small>{report.errorMessage}</small> : null}</td><td><StatusBadge value={report.status} /><small>Automation #{report.automationRunId ?? "not linked"}</small></td><td><StatusBadge value={report.freshnessStatus} /><small>Cutoff {dateLabel(report.freshnessCutoffAt)}</small></td><td>{report.status === "ready" ? <span>Read-back verified<small>{bytesLabel(report.sizeBytes)} · SHA-256 {report.sha256?.slice(0, 12)}…</small></span> : <span>Not downloadable<small>Storage request: {report.storageCallMade ? "recorded" : "not made"}</small></span>}</td><td><ActionButton variant="ghost" disabled={readOnlyDemo || report.status !== "ready" || !report.storageVerified || downloadingId !== null} loading={downloadingId === report.id} onClick={() => void download(report.id)}><Download className="size-4" />Open</ActionButton></td></tr>)}</tbody></table></div>}
    </Panel>
    <Panel>
      <div className="panel-heading"><div><span className="eyebrow">One attempt per channel</span><h2>Notification delivery evidence</h2></div></div>
      {!overview.data?.deliveries.length ? <EmptyState title="No report notifications" description="Ready reports create only the channels selected by the schedule owner. No preference is treated as provider acceptance." /> : <div className="table-scroll"><table><thead><tr><th>Report / recipient</th><th>Channel</th><th>Evidence</th><th>Detail</th></tr></thead><tbody>{overview.data.deliveries.slice(0, 30).map(delivery => <tr key={delivery.id}><td>Report #{delivery.reportRunId}<small>User #{delivery.recipientUserId} · {dateLabel(delivery.createdAt)}</small></td><td>{delivery.channel}<small>{delivery.provider}</small></td><td><StatusBadge value={delivery.status} /><small>External request: {delivery.externalCallMade ? "yes" : "no"}</small></td><td>{delivery.detail}</td></tr>)}</tbody></table></div>}
    </Panel>
  </section>;
}
