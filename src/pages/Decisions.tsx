import { useState, type FormEvent } from "react";
import { ArrowRight, BarChart3, Check, ChevronRight, CircleGauge, FileSearch, GitBranch, Play, Settings2, ShieldCheck, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { money, titleCase } from "@/lib/format";
import { EvaluationWorkspace } from "@/components/product/evaluation-workspace";
import { decisionRoutes, decisionUseCaseDescriptions, decisionUseCaseLabels, decisionUseCases, type DecisionListView, type DecisionRunView, type DecisionSubjectView, type DecisionUseCase } from "@contracts/decisions";

type DecisionData = DecisionListView;
type DecisionRun = DecisionRunView;
type Subject = DecisionSubjectView;

const textLabels: Record<DecisionUseCase, { label: string; hint: string; placeholder: string }> = {
  engager_triage: { label: "Inbound message or engagement evidence", hint: "Suppression is checked before TypeSafe. This run cannot send outreach.", placeholder: "Paste the bounded inbound message or describe the engagement…" },
  seo_workflow: { label: "Content excerpt for routing", hint: "Metrics, costs and ROI remain code-calculated; publication does not change.", placeholder: "Paste the existing copy or bounded draft excerpt…" },
  video_moments: { label: "Candidate moments or transcript", hint: "Supply timestamps or candidate copy. Rights and production remain unchanged.", placeholder: "00:01 First candidate…\n00:12 Second candidate…" },
  creative_qa: { label: "Creative copy or QA context", hint: "Jev classifies risk; it cannot grant legal or rights clearance.", placeholder: "Paste the headline, offer, CTA and relevant substantiation…" },
  approval_triage: { label: "Additional reviewer context (optional)", hint: "Only the existing approval rationale and values are routed. Approval state never changes.", placeholder: "Optional bounded reviewer context…" },
  kimi_routing: { label: "Task to route", hint: "This selects a route only. It does not start generation or a retry loop.", placeholder: "Describe the writing, synthesis or analysis task…" },
  local_service: { label: "Service request", hint: "Jev classifies the service. Eligibility and price are calculated from deterministic rate cards.", placeholder: "Describe the problem and required service…" },
};

function answerValue(answer: unknown): string {
  if (!answer || typeof answer !== "object") return "—";
  if ("choice" in answer) return String(answer.choice);
  if ("score" in answer) return String(answer.score);
  if ("noul" in answer) return Number(answer.noul).toFixed(2);
  return "—";
}

function answerConfidence(answer: unknown): number | null {
  return answer && typeof answer === "object" && "confidence" in answer && typeof answer.confidence === "number" ? answer.confidence : null;
}

function RunComposer({ data, useCase, onCompleted }: { data: DecisionData; useCase: DecisionUseCase; onCompleted: (id: number) => void }) {
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const subjects = data.subjects[useCase] as Subject[];
  const [subjectId, setSubjectId] = useState("");
  const [text, setText] = useState("");
  const [zone, setZone] = useState<"central" | "suburban" | "remote">("central");
  const [hours, setHours] = useState("1");
  const [urgent, setUrgent] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState("");
  const mutation = trpc.decision.run.useMutation({
    onSuccess: async ({ run, reused }) => {
      await utils.decision.list.invalidate();
      onCompleted(run.id);
      setNotice(reused ? "Existing run returned. No second provider request was made." : run.status === "completed" ? "Decision recorded. Review the recommendation; no downstream action was executed." : run.error || "Run recorded without a provider decision.");
      if (!reused) setIdempotencyKey(crypto.randomUUID());
    },
  });
  const requiresSubject = !["kimi_routing", "local_service"].includes(useCase);
  const requiresText = ["kimi_routing", "local_service"].includes(useCase);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    mutation.mutate({ workspaceId, useCase, idempotencyKey, subjectId: subjectId ? Number(subjectId) : undefined, text: text || undefined, zone, hours: Number(hours), urgent, evaluationOptionOrder: reversed ? "reversed" : "original" });
  };
  const copy = textLabels[useCase];
  return (
    <Panel className="decision-composer">
      <div className="decision-section-head"><div><span className="eyebrow">New decision run</span><h2>{decisionUseCaseLabels[useCase]}</h2></div><StatusBadge value={data.policies.find((item) => item.useCase === useCase)?.mode || "shadow"} /></div>
      <p className="decision-use-case-copy">{decisionUseCaseDescriptions[useCase]}</p>
      <form className="form-stack" onSubmit={submit}>
        {requiresSubject ? <Field label="Workspace subject" hint="Only records from the active tenant are available."><select required value={subjectId} onChange={(event) => setSubjectId(event.target.value)}><option value="">Select a record</option>{subjects.map((subject) => <option value={subject.id} key={subject.id}>{subject.title} · {subject.status}{subject.detail ? ` · ${subject.detail}` : ""}</option>)}</select></Field> : null}
        <Field label={copy.label} hint={copy.hint}><textarea required={requiresText} rows={5} maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} placeholder={copy.placeholder} /></Field>
        {useCase === "local_service" ? <div className="service-parameters"><Field label="Zone"><select value={zone} onChange={(event) => setZone(event.target.value as typeof zone)}><option value="central">Central</option><option value="suburban">Suburban</option><option value="remote">Remote</option></select></Field><Field label="Requested hours" hint="Rounded up to half-hours in code."><input type="number" min="0.5" max="12" step="0.5" required value={hours} onChange={(event) => setHours(event.target.value)} /></Field><Field label="Urgency"><label className="decision-checkbox"><input type="checkbox" checked={urgent} onChange={(event) => setUrgent(event.target.checked)} />Urgent rate card</label></Field></div> : null}
        <label className="decision-checkbox"><input type="checkbox" checked={reversed} onChange={(event) => setReversed(event.target.checked)} />Reverse every choice-option list for a regression run</label>
        {reversed ? <p className="selection-copy">Use the same subject, text, model, threshold, and question set as an original run. This deliberate run still makes one provider request and executes no downstream action.</p> : null}
        <div className="decision-submit-row"><div><span>Idempotency key</span><code>{idempotencyKey.slice(0, 18)}…</code></div><ActionButton type="submit" loading={mutation.isPending} disabled={!canWrite || (requiresSubject && !subjectId)}><Play className="size-4" />{reversed ? "Re-run in reverse order (bias check)" : "Get AI suggestion"}</ActionButton></div>
      </form>
      {mutation.error ? <Notice tone="error" title="Decision run failed">{mutation.error.message}</Notice> : null}
      {notice ? <Notice tone="success" title="Decision ledger">{notice}</Notice> : null}
    </Panel>
  );
}

function PolicyEditor({ data, useCase }: { data: DecisionData; useCase: DecisionUseCase }) {
  const { workspaceId, isAdmin } = useWorkspace();
  const utils = trpc.useUtils();
  const policy = data.policies.find((item) => item.useCase === useCase)!;
  const [mode, setMode] = useState<"shadow" | "advisory">(policy.mode as "shadow" | "advisory");
  const [model, setModel] = useState(policy.model);
  const [threshold, setThreshold] = useState(String(Number(policy.minConfidence)));
  const [enabled, setEnabled] = useState(policy.enabled);
  const mutation = trpc.decision.updatePolicy.useMutation({ onSuccess: async () => { await utils.decision.list.invalidate(); } });
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (workspaceId) mutation.mutate({ workspaceId, useCase, mode, model, minConfidence: Number(threshold), enabled });
  };
  return (
    <Panel className="policy-editor">
      <div className="decision-section-head"><div><span className="eyebrow">Tenant policy</span><h2>Decision boundary</h2></div><Settings2 className="size-5 text-[var(--text-muted)]" /></div>
      <form className="form-stack" onSubmit={save}>
        <div className="form-two"><Field label="Operating mode" hint="Neither mode executes downstream actions."><select value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}><option value="shadow">Shadow — observe only</option><option value="advisory">Advisory — recommend route</option></select></Field><Field label="Minimum route confidence"><input type="number" min="0" max="1" step="0.01" required value={threshold} onChange={(event) => setThreshold(event.target.value)} /></Field></div>
        <Field label="Requested TypeSafe model" hint="Pin a versioned model after calibration; aliases can move between releases."><input required maxLength={160} value={model} onChange={(event) => setModel(event.target.value)} /></Field>
        <label className="decision-checkbox"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />Policy enabled for deliberate runs</label>
        <ActionButton type="submit" variant="secondary" loading={mutation.isPending} disabled={!isAdmin}>Save rules</ActionButton>
      </form>
      {mutation.error ? <Notice tone="error" title="Policy update failed">{mutation.error.message}</Notice> : null}
      {mutation.isSuccess ? <Notice tone="success" title="Policy saved">Future runs use this snapshot. Existing runs retain their original mode, model and threshold.</Notice> : null}
    </Panel>
  );
}

function RunDetail({ run, useCase, onReviewed }: { run: DecisionRun; useCase: DecisionUseCase; onReviewed: () => Promise<void> }) {
  const { workspaceId, canWrite } = useWorkspace();
  const [disposition, setDisposition] = useState<"accepted" | "overridden">("accepted");
  const [finalRoute, setFinalRoute] = useState(run.recommendedRoute || decisionRoutes[useCase][0]);
  const [notes, setNotes] = useState("");
  const review = trpc.decision.review.useMutation({ onSuccess: async () => { await onReviewed(); setNotes(""); } });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (workspaceId) review.mutate({ workspaceId, runId: run.id, disposition, finalRoute, notes });
  };
  const quote = run.deterministicResult?.quote;
  return (
    <Panel className="run-detail">
      <div className="decision-section-head"><div><span className="eyebrow">Run #{run.id} · {run.subjectType}</span><h2>Decision evidence</h2></div><StatusBadge value={run.status} /></div>
      {run.error ? <Notice tone={run.status === "blocked" ? "warning" : "error"} title={run.status === "blocked" ? "Provider not called or policy blocked" : "Decision failed"}>{run.error}</Notice> : null}
      <div className="run-provenance"><div><span>Mode snapshot</span><strong>{run.mode}</strong></div><div><span>Requested model</span><strong>{run.requestedModel}</strong></div><div><span>Resolved model</span><strong>{run.resolvedModel || "—"}</strong></div><div><span>External call</span><strong>{run.externalCallMade ? "Yes · TypeSafe" : "No"}</strong></div><div><span>Input / output tokens</span><strong>{run.inputTokens} / {run.outputTokens}</strong></div><div><span>Latency</span><strong>{run.latencyMs === null ? "—" : `${run.latencyMs} ms`}</strong></div><div><span>Decision cost</span><strong>${Number(run.costUsd).toFixed(8)}</strong></div><div><span>Confidence threshold</span><strong>{Number(run.minConfidence).toFixed(2)}</strong></div></div>
      {run.status === "completed" ? <>
        <div className="route-verdict"><div><span>Recommended route</span><strong>{titleCase(run.recommendedRoute || "unclear")}</strong><small>{run.confidence === null ? "No confidence returned" : `${(Number(run.confidence) * 100).toFixed(1)}% route confidence`}</small></div><GitBranch className="size-7" /></div>
        <div className="answer-grid">{Object.entries(run.answers || {}).map(([name, answer]) => { const confidence = answerConfidence(answer); return <div className="answer-row" key={name}><div><code>{name}</code><strong>{titleCase(answerValue(answer))}</strong></div>{confidence !== null ? <div className="confidence-track" aria-label={`${name} confidence ${(confidence * 100).toFixed(0)} percent`}><span style={{ width: `${confidence * 100}%` }} /></div> : <span />}<small>{confidence === null ? "bounded answer" : `${(confidence * 100).toFixed(0)}%`}</small></div>; })}</div>
        {quote && typeof quote === "object" && "amount" in quote ? <div className="quote-result"><span>Deterministic quote · not generated by Jev</span><strong>{money(Number(quote.amount), "USD")}</strong><code>{"formula" in quote ? String(quote.formula || "") : ""}</code></div> : null}
        <div className="deterministic-flags"><span><ShieldCheck className="size-4" />No downstream action executed</span><span>State hash <code>{run.stateHash.slice(0, 12)}…</code></span><span>Question set v{run.questionSetVersion}</span></div>
        {run.reviewDisposition === "pending" ? <form className="review-form" onSubmit={submit}><div className="decision-section-head"><div><span className="eyebrow">Human disposition</span><h3>Accept or override the route</h3></div></div><div className="form-two"><Field label="Disposition"><select value={disposition} onChange={(event) => { const value = event.target.value as typeof disposition; setDisposition(value); setFinalRoute(value === "accepted" ? run.recommendedRoute || "" : decisionRoutes[useCase][0]); }}><option value="accepted">Accept recommendation</option><option value="overridden">Override route</option></select></Field><Field label="Final route"><select value={finalRoute} onChange={(event) => setFinalRoute(event.target.value)} disabled={disposition === "accepted"}>{decisionRoutes[useCase].map((route) => <option key={route} value={route}>{titleCase(route)}</option>)}</select></Field></div><Field label="Reviewer rationale" hint="Recorded for calibration and override analysis; this does not execute the route."><textarea required minLength={4} rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Explain the evidence behind this disposition…" /></Field><ActionButton type="submit" loading={review.isPending} disabled={!canWrite}>{disposition === "accepted" ? <Check className="size-4" /> : <X className="size-4" />}Record {disposition}</ActionButton></form> : <Notice tone="info" title={`Human ${run.reviewDisposition}`}>Final route: <strong>{titleCase(run.finalRoute || "—")}</strong>{run.reviewNotes ? ` · ${run.reviewNotes}` : ""}</Notice>}
        {review.error ? <Notice tone="error" title="Review failed">{review.error.message}</Notice> : null}
      </> : null}
    </Panel>
  );
}

export default function Decisions() {
  const { workspaceId, canWrite } = useWorkspace();
  const query = trpc.decision.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const [useCase, setUseCase] = useState<DecisionUseCase>("engager_triage");
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [view, setView] = useState<"operate" | "policies" | "evaluate">("operate");
  if (query.isLoading) return <LoadingState label="Loading tenant decision ledger…" />;
  if (query.error) return <ErrorState error={query.error} />;
  if (!query.data) return null;
  const data = query.data;
  const selectedRun = data.runs.find((run) => run.id === selectedRunId) || data.runs.find((run) => run.useCase === useCase) || null;
  const refresh = async () => { await query.refetch(); };
  return (
    <div className="page-stack decisions-page">
      <PageTitle eyebrow="Jev decision gateway · System One routing" title="Fast judgment. Accountable action." description="TypeSafe classifies compact tenant evidence into bounded routes. Code owns suppression, arithmetic and permissions; humans own consequential action. Shadow and advisory modes never publish, send, approve or execute." actions={<div className="decision-view-switch"><button className={view === "operate" ? "active" : ""} onClick={() => setView("operate")}><CircleGauge className="size-4" />Run</button><button className={view === "policies" ? "active" : ""} onClick={() => setView("policies")}><Settings2 className="size-4" />Rules</button><button className={view === "evaluate" ? "active" : ""} onClick={() => setView("evaluate")}><BarChart3 className="size-4" />Test accuracy</button></div>} />
      <Notice tone={data.provider.configured ? "info" : "warning"} title={data.provider.configured ? "Server-side TypeSafe credential detected" : "TypeSafe is not configured"}>{data.provider.configured ? "A run makes one deliberate request with no automatic retry. Resolved model and actual usage are persisted after the response." : "Runs will be recorded as blocked with zero external calls. Configure TYPESAFE_API_KEY on the server; never place it in browser code."} Current default: <code>{data.provider.defaultModel}</code> · input price setting ${data.provider.inputUsdPerMillion}/M tokens.</Notice>
      <div className="metric-grid decision-metrics"><div className="metric"><span>Ledger runs</span><strong>{data.summary.runs}</strong><small>Latest 150 tenant runs</small></div><div className="metric"><span>Completed</span><strong>{data.summary.completed}</strong><small>Validated provider contracts</small></div><div className="metric metric-emphasis"><span>Pending human review</span><strong>{data.summary.pendingReview}</strong><small>No autonomous execution</small></div><div className="metric"><span>Override rate</span><strong>{(data.summary.overrideRate * 100).toFixed(1)}%</strong><small>Reviewed decisions only</small></div><div className="metric"><span>Decision cost</span><strong>${data.summary.costUsd.toFixed(6)}</strong><small>{data.summary.inputTokens.toLocaleString()} input tokens</small></div><div className="metric"><span>Average latency</span><strong>{data.summary.averageLatencyMs === null ? "—" : `${data.summary.averageLatencyMs}ms`}</strong><small>Observed provider responses</small></div></div>
      <div className="decision-usecase-strip" role="tablist" aria-label="Decision use cases">{decisionUseCases.map((item) => { const policy = data.policies.find((entry) => entry.useCase === item); return <button role="tab" aria-selected={useCase === item} className={useCase === item ? "active" : ""} key={item} onClick={() => { setUseCase(item); setSelectedRunId(null); }}><span>{decisionUseCaseLabels[item]}</span><small>{policy?.enabled === false ? "disabled" : policy?.mode || "shadow"}</small></button>; })}</div>
      {view === "evaluate" ? <EvaluationWorkspace key={useCase} initialUseCase={useCase} availableRuns={data.runs} /> : view === "operate" ? <div className="decision-workbench"><RunComposer key={useCase} data={data} useCase={useCase} onCompleted={setSelectedRunId} /><div className="decision-guardrails"><span className="eyebrow">Execution contract</span>{["Compact state · bounded excerpts", "Untrusted text · no embedded authority", "Low confidence · clarify or human route", "One request · no automatic billed retry", "Human disposition · action remains separate"].map((item, index) => <div key={item}><span>{String(index + 1).padStart(2, "0")}</span><strong>{item}</strong></div>)}</div></div> : <div className="decision-workbench"><PolicyEditor key={`${useCase}-${data.policies.find((item) => item.useCase === useCase)?.updatedAt}`} data={data} useCase={useCase} /><div className="decision-guardrails"><span className="eyebrow">Calibration sequence</span>{["Start in shadow with tenant-labeled outcomes", "Measure route accuracy and false suppression", "Test reordered choice options before calibration", "Pin a versioned model after acceptance", "Move to advisory only with a human owner"].map((item, index) => <div key={item}><span>{String(index + 1).padStart(2, "0")}</span><strong>{item}</strong></div>)}</div></div>}
      <section className="decision-ledger"><div className="decision-section-head"><div><span className="eyebrow">Decision and review ledger</span><h2>Recent tenant runs</h2></div><span className="decision-ledger-count">{data.runs.length} records</span></div>{data.runs.length ? <div className="decision-ledger-layout"><div className="decision-run-list">{data.runs.map((run) => <button key={run.id} className={selectedRun?.id === run.id ? "selected" : ""} onClick={() => setSelectedRunId(run.id)}><span className="run-list-id">#{run.id}</span><div><strong>{decisionUseCaseLabels[run.useCase as DecisionUseCase]}</strong><small>{run.subjectType} · {new Date(run.createdAt).toLocaleString()}</small></div><StatusBadge value={run.reviewDisposition === "pending" ? run.status : run.reviewDisposition} /><span className="run-list-route">{run.recommendedRoute ? titleCase(run.recommendedRoute) : "No route"}</span><ChevronRight className="size-4" /></button>)}</div>{selectedRun ? <RunDetail key={`${selectedRun.id}-${selectedRun.reviewDisposition}`} run={selectedRun} useCase={selectedRun.useCase as DecisionUseCase} onReviewed={refresh} /> : <EmptyState title="Select a run" description="Inspect bounded answers, route confidence, model provenance and review disposition." />}</div> : <EmptyState title="No decision runs yet" description={canWrite ? "Select a use case above and make a deliberate run. Missing credentials produce an honest blocked record, not a simulated completion." : "This read-only demo has no decision runs. Sign in to a writable workspace to make a deliberate provider request."} action={<FileSearch className="size-5" />} />}</section>
      <div className="decision-boundary-footer"><span>Jev classifies</span><ArrowRight className="size-4" /><span>Code verifies</span><ArrowRight className="size-4" /><span>Humans decide</span><ArrowRight className="size-4" /><strong>Separate workflows act</strong></div>
    </div>
  );
}
