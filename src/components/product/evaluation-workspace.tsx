import { useState, type FormEvent } from "react";
import { Archive, BarChart3, Link2, Play, Plus } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "./workspace-provider";
import { ActionButton, EmptyState, Field, LoadingState, Notice, Panel, StatusBadge } from "./ui";
import { titleCase } from "@/lib/format";
import { decisionUseCaseLabels, decisionUseCases, type DecisionRunView, type DecisionUseCase } from "@contracts/decisions";

const percent = (value: string | number | null) => value === null ? "—" : `${(Number(value) * 100).toFixed(1)}%`;
const signedPercent = (value: string | null) => value === null ? "—" : `${Number(value) >= 0 ? "+" : ""}${(Number(value) * 100).toFixed(1)} pp`;

export function EvaluationWorkspace({ initialUseCase, availableRuns }: {
  initialUseCase: DecisionUseCase;
  availableRuns: DecisionRunView[];
}) {
  const { workspaceId, canWrite, isAdmin } = useWorkspace();
  const utils = trpc.useUtils();
  const [datasetId, setDatasetId] = useState<number | null>(null);
  const [evaluationRunId, setEvaluationRunId] = useState<number | undefined>();
  const [name, setName] = useState("Reviewed routing benchmark");
  const [useCase, setUseCase] = useState<DecisionUseCase>(initialUseCase);
  const [description, setDescription] = useState("Human-reviewed routes used for calibration and regression evidence.");
  const [caseKey, setCaseKey] = useState("case-001");
  const [decisionRunId, setDecisionRunId] = useState("");
  const [comparisonDecisionRunId, setComparisonDecisionRunId] = useState("");
  const [comparisonType, setComparisonType] = useState<"" | "model" | "option_order">("");
  const [message, setMessage] = useState("");
  const [resultId, setResultId] = useState("");
  const [enquiryId, setEnquiryId] = useState("");
  const [assessmentId, setAssessmentId] = useState("");
  const [linkageNote, setLinkageNote] = useState("Manual operational link; this does not establish causality or incrementality.");
  const query = trpc.evaluation.overview.useQuery({ workspaceId: workspaceId ?? 0, evaluationRunId }, { enabled: workspaceId !== null, retry: false });
  const refresh = async (text: string) => {
    setMessage(text);
    await Promise.all([utils.evaluation.overview.invalidate(), utils.decision.list.invalidate()]);
  };
  const create = trpc.evaluation.createDataset.useMutation({
    onSuccess: async dataset => { setDatasetId(dataset.id); await refresh("Dataset created. Add reviewed decisions; no provider request was made."); },
    onError: error => setMessage(error.message),
  });
  const add = trpc.evaluation.addCase.useMutation({
    onSuccess: async () => { setCaseKey(""); setDecisionRunId(""); setComparisonDecisionRunId(""); setComparisonType(""); await refresh("Immutable reviewed case added. Generate the new dataset version when ready."); },
    onError: error => setMessage(error.message),
  });
  const generate = trpc.evaluation.generate.useMutation({
    onSuccess: async result => { setEvaluationRunId(result.run.id); await refresh(result.reused ? "Existing dataset-version evaluation returned." : "Evaluation snapshot generated locally. No provider call or downstream action occurred."); },
    onError: error => setMessage(error.message),
  });
  const archive = trpc.evaluation.archiveDataset.useMutation({
    onSuccess: async () => refresh("Dataset archived. Existing scored evidence remains available."),
    onError: error => setMessage(error.message),
  });
  const link = trpc.evaluation.linkOutcome.useMutation({
    onSuccess: async () => { setResultId(""); setEnquiryId(""); setAssessmentId(""); await refresh("Outcome snapshot linked. This is observational evidence, not proof of incrementality."); },
    onError: error => setMessage(error.message),
  });
  if (!workspaceId || query.isLoading) return <LoadingState label="Loading evaluation evidence…" />;
  if (query.error) return <Notice tone="error" title="Evaluation evidence unavailable">{query.error.message}</Notice>;
  if (!query.data) return null;
  const data = query.data;
  const selectedDataset = data.datasets.find(dataset => dataset.id === datasetId) || data.datasets.find(dataset => dataset.useCase === initialUseCase) || data.datasets[0] || null;
  const selectedRun = data.selectedRun;
  const caseById = new Map(data.cases.map(item => [item.id, item]));
  const outcomeByResult = new Map(data.outcomes.map(item => [item.evaluationResultId, item]));
  const reviewed = availableRuns.filter(run => run.status === "completed" && run.externalCallMade && run.reviewDisposition !== "pending" && run.useCase === selectedDataset?.useCase);
  const comparable = availableRuns.filter(run => run.status === "completed" && run.externalCallMade && run.useCase === selectedDataset?.useCase);
  const outcomeTotals = data.outcomes.reduce<Record<string, number>>((totals, outcome) => {
    if (outcome.currency && outcome.eligibleMinor !== null) totals[outcome.currency] = (totals[outcome.currency] || 0) + outcome.eligibleMinor;
    return totals;
  }, {});
  const submitDataset = (event: FormEvent) => {
    event.preventDefault();
    create.mutate({ workspaceId, name, useCase, description });
  };
  const submitCase = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedDataset) return;
    add.mutate({ workspaceId, datasetId: selectedDataset.id, caseKey, decisionRunId: Number(decisionRunId), comparisonDecisionRunId: comparisonDecisionRunId ? Number(comparisonDecisionRunId) : undefined, comparisonType: comparisonType || undefined });
  };
  const submitOutcome = (event: FormEvent) => {
    event.preventDefault();
    link.mutate({ workspaceId, evaluationResultId: Number(resultId), enquiryId: enquiryId ? Number(enquiryId) : undefined, revenueAssessmentId: assessmentId ? Number(assessmentId) : undefined, linkageNote });
  };
  return <section className="page-stack evaluation-workspace" aria-label="Jev evaluation workbench">
    <Notice tone="info" title="Evaluation is observation, not execution">Scores use completed provider decisions and human review dispositions already in the tenant ledger. Generating a snapshot makes no TypeSafe request. Accuracy, calibration, drift, and linked revenue do not prove incrementality or guarantee future performance.</Notice>
    {message ? <Notice tone={create.error || add.error || generate.error || archive.error || link.error ? "error" : "success"} title="Evaluation workbench">{message}</Notice> : null}
    <div className="decision-workbench">
      <Panel>
        <div className="decision-section-head"><div><span className="eyebrow">Versioned dataset</span><h2>Create a benchmark</h2></div><Plus className="size-5" /></div>
        <form className="form-stack" onSubmit={submitDataset}>
          <Field label="Dataset name"><input required minLength={3} maxLength={160} value={name} onChange={event => setName(event.target.value)} /></Field>
          <Field label="Decision use case"><select value={useCase} onChange={event => setUseCase(event.target.value as DecisionUseCase)}>{decisionUseCases.map(item => <option key={item} value={item}>{decisionUseCaseLabels[item]}</option>)}</select></Field>
          <Field label="Purpose and labeling boundary"><textarea rows={3} maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} /></Field>
          <ActionButton type="submit" loading={create.isPending} disabled={!canWrite}>Create dataset</ActionButton>
        </form>
      </Panel>
      <Panel>
        <div className="decision-section-head"><div><span className="eyebrow">Tenant benchmarks</span><h2>Datasets</h2></div><BarChart3 className="size-5" /></div>
        {data.datasets.length ? <div className="decision-run-list">{data.datasets.map(dataset => <button key={dataset.id} className={selectedDataset?.id === dataset.id ? "selected" : ""} onClick={() => { setDatasetId(dataset.id); setEvaluationRunId(undefined); }}><span className="run-list-id">v{dataset.version}</span><div><strong>{dataset.name}</strong><small>{decisionUseCaseLabels[dataset.useCase]} · {new Date(dataset.updatedAt).toLocaleDateString()}</small></div><StatusBadge value={dataset.status} /></button>)}</div> : <EmptyState title="No evaluation datasets" description="Create a dataset, then add completed decisions that have accepted or overridden human reviews." />}
        {selectedDataset ? <div className="form-stack mt-4"><p className="selection-copy">{selectedDataset.description || "No dataset description."}</p><div className="flex flex-wrap gap-2"><ActionButton variant="secondary" loading={generate.isPending} disabled={!canWrite || selectedDataset.status !== "active"} onClick={() => generate.mutate({ workspaceId, datasetId: selectedDataset.id })}><Play className="size-4" />Score version {selectedDataset.version}</ActionButton><ActionButton variant="ghost" loading={archive.isPending} disabled={!isAdmin || selectedDataset.status === "archived"} onClick={() => archive.mutate({ workspaceId, datasetId: selectedDataset.id })}><Archive className="size-4" />Archive</ActionButton></div></div> : null}
      </Panel>
    </div>

    {selectedDataset ? <Panel>
      <div className="decision-section-head"><div><span className="eyebrow">Immutable case labels</span><h2>Add a reviewed decision to {selectedDataset.name}</h2></div><StatusBadge value={`version ${selectedDataset.version}`} /></div>
      <form className="form-stack" onSubmit={submitCase}>
        <div className="form-two"><Field label="Case key" hint="Letters, numbers, dots, underscores, and hyphens only."><input required pattern="[a-zA-Z0-9._\-]+" maxLength={120} value={caseKey} onChange={event => setCaseKey(event.target.value)} /></Field><Field label="Human-reviewed baseline"><select required value={decisionRunId} onChange={event => setDecisionRunId(event.target.value)}><option value="">Select accepted or overridden run</option>{reviewed.map(run => <option key={run.id} value={run.id}>#{run.id} · {titleCase(run.finalRoute || run.recommendedRoute || "")} · {run.resolvedModel}</option>)}</select></Field></div>
        <div className="form-two"><Field label="Regression type"><select value={comparisonType} onChange={event => { setComparisonType(event.target.value as typeof comparisonType); if (!event.target.value) setComparisonDecisionRunId(""); }}><option value="">No paired comparison</option><option value="option_order">Exact reversed option order</option><option value="model">Different resolved model</option></select></Field><Field label="Comparison decision" hint="Same state, threshold, and question set; model and option-order rules are enforced server-side."><select required={Boolean(comparisonType)} disabled={!comparisonType} value={comparisonDecisionRunId} onChange={event => setComparisonDecisionRunId(event.target.value)}><option value="">Select a completed run</option>{comparable.filter(run => String(run.id) !== decisionRunId).map(run => <option key={run.id} value={run.id}>#{run.id} · {titleCase(run.recommendedRoute || "")} · {run.resolvedModel} · {run.deterministicResult?.evaluationOptionOrder === "reversed" ? "reversed" : "original"}</option>)}</select></Field></div>
        <p className="selection-copy">Model pairs require identical recorded option order. Option-order pairs require the same model and exact reversal. Historical runs without order evidence cannot be paired.</p>
        <ActionButton type="submit" loading={add.isPending} disabled={!canWrite || selectedDataset.status !== "active" || !decisionRunId}>Add reviewed case</ActionButton>
      </form>
    </Panel> : null}

    {data.runs.length ? <Panel>
      <div className="decision-section-head evaluation-run-head"><div><span className="eyebrow">Scored snapshots</span><h2>Calibration and regression</h2></div><select aria-label="Evaluation run" value={selectedRun?.id || ""} onChange={event => setEvaluationRunId(Number(event.target.value))}>{data.runs.map(run => { const dataset = data.datasets.find(item => item.id === run.datasetId); return <option key={run.id} value={run.id}>#{run.id} · {dataset?.name || "Dataset"} · v{run.datasetVersion}</option>; })}</select></div>
      {selectedRun ? <>
        <div className="metric-grid decision-metrics"><div className="metric"><span>Reviewed route accuracy</span><strong>{percent(selectedRun.accuracy)}</strong><small>{selectedRun.correctCount}/{selectedRun.caseCount} matched final human routes</small></div><div className="metric"><span>Expected calibration error</span><strong>{percent(selectedRun.expectedCalibrationError)}</strong><small>Ten confidence bins · lower is closer</small></div><div className="metric"><span>Brier score</span><strong>{Number(selectedRun.brierScore).toFixed(4)}</strong><small>Binary route-correctness probability</small></div><div className="metric"><span>Log loss</span><strong>{Number(selectedRun.logLoss).toFixed(4)}</strong><small>Probabilities bounded at 10⁻⁶</small></div><div className="metric"><span>Human override rate</span><strong>{percent(selectedRun.overrideRate)}</strong><small>{selectedRun.overrideCount} reviewed overrides</small></div><div className="metric"><span>Paired accuracy change</span><strong>{signedPercent(selectedRun.accuracyDelta)}</strong><small>{selectedRun.comparisonCaseCount} paired cases · paired baseline</small></div><div className="metric"><span>Route flip rate</span><strong>{percent(selectedRun.routeFlipRate)}</strong><small>{selectedRun.routeFlipCount} changed recommendations</small></div><div className="metric"><span>Mean confidence drift</span><strong>{selectedRun.meanConfidenceDrift === null ? "—" : `${Number(selectedRun.meanConfidenceDrift) >= 0 ? "+" : ""}${Number(selectedRun.meanConfidenceDrift).toFixed(4)}`}</strong><small>Comparison minus baseline</small></div></div>
        <div className="seo-two-column mt-6"><div><h3>Calibration bins</h3><div className="form-stack">{data.bins.map(bin => <div key={bin.bin} className="calibration-bin-row"><span>{bin.lower.toFixed(1)}–{bin.upper.toFixed(1)} · {bin.count}</span><div className="h-2 rounded bg-[var(--bg-elevated)]"><div className="h-2 rounded bg-[var(--accent)]" style={{ width: `${(bin.observedAccuracy || 0) * 100}%` }} /></div><span>{bin.observedAccuracy === null ? "No cases" : `${percent(bin.meanConfidence)} conf / ${percent(bin.observedAccuracy)}`}</span></div>)}</div></div><div><h3>Regression evidence</h3><p className="selection-copy">{selectedRun.modelChangedCount} model-changed pairs · {selectedRun.optionOrderChangedCount} option-order-changed pairs. A small benchmark can expose drift but cannot establish a universal model ranking. Repeat with representative reviewed cases before changing policy.</p><code className="evaluation-fingerprint">{selectedRun.datasetFingerprint}</code></div></div>
      </> : null}
    </Panel> : <EmptyState title="No scored snapshots yet" description="Select a dataset with at least one reviewed case and score its current immutable version." />}

    {selectedRun && data.results.length ? <Panel>
      <div className="decision-section-head"><div><span className="eyebrow">Per-case evidence</span><h2>Routes, drift, and outcomes</h2></div><span>{data.results.length} cases</span></div>
      <div className="responsive-table evaluation-results-table"><table className="w-full text-left text-sm"><thead><tr><th>Case</th><th>Expected human route</th><th>Observed</th><th>Confidence / loss</th><th>Comparison</th><th>Outcome snapshot</th></tr></thead><tbody>{data.results.map(result => { const outcome = outcomeByResult.get(result.id); return <tr key={result.id} className="border-t border-[var(--border)]"><td>#{result.id} · {caseById.get(result.caseId)?.caseKey || result.caseId}<br /><StatusBadge value={result.reviewDisposition} /></td><td>{titleCase(result.expectedRoute)}</td><td>{titleCase(result.observedRoute)}<br />{result.correct ? "Matched" : "Mismatch"}</td><td>{percent(result.confidence)}<br />Brier {Number(result.brierScore).toFixed(4)} · log {Number(result.logLoss).toFixed(4)}</td><td>{result.comparisonRoute ? <>{titleCase(result.comparisonRoute)} · {percent(result.comparisonConfidence)}<br />{result.routeFlipped ? "Route flipped" : "Route stable"}</> : "Not paired"}</td><td>{outcome ? <>{outcome.enquiryStage ? `Enquiry: ${titleCase(outcome.enquiryStage)}` : "No enquiry link"}{outcome.assessmentState ? <><br />{titleCase(outcome.assessmentState)} · {outcome.evidenceTier}<br />{outcome.eligibleMinor} minor {outcome.currency}</> : null}</> : "No linked outcome"}</td></tr>; })}</tbody></table></div>
      <div className="mt-4"><strong>Linked eligible-revenue snapshots</strong><p className="selection-copy">{Object.keys(outcomeTotals).length ? Object.entries(outcomeTotals).map(([currency, minor]) => `${minor} minor ${currency}`).join(" · ") : "No revenue assessments linked."} These manually linked observations are not summed across currencies and do not prove that Jev caused the revenue.</p></div>
    </Panel> : null}

    {selectedRun && data.results.length ? <Panel>
      <div className="decision-section-head"><div><span className="eyebrow">Downstream measurement</span><h2>Link actual tenant outcome evidence</h2></div><Link2 className="size-5" /></div>
      <form className="form-stack" onSubmit={submitOutcome}>
        <Field label="Evaluation result"><select required value={resultId} onChange={event => setResultId(event.target.value)}><option value="">Select an unlinked result</option>{data.results.filter(result => !outcomeByResult.has(result.id)).map(result => <option key={result.id} value={result.id}>#{result.id} · {caseById.get(result.caseId)?.caseKey} · {titleCase(result.observedRoute)}</option>)}</select></Field>
        <div className="form-two"><Field label="CRM enquiry (optional)"><select value={enquiryId} onChange={event => setEnquiryId(event.target.value)}><option value="">No enquiry link</option>{data.enquiries.map(item => <option key={item.id} value={item.id}>#{item.id} · {item.reference} · {titleCase(item.stage)}</option>)}</select></Field><Field label="Revenue assessment (optional)"><select value={assessmentId} onChange={event => setAssessmentId(event.target.value)}><option value="">No assessment link</option>{data.assessments.map(item => <option key={item.id} value={item.id}>#{item.id} · {titleCase(item.state)} · {item.eligibleMinor} minor {item.currency}</option>)}</select></Field></div>
        <Field label="Linkage evidence and limitations" hint="Explain why these records belong together. A manual link is not causal attribution."><textarea required minLength={10} maxLength={2000} rows={3} value={linkageNote} onChange={event => setLinkageNote(event.target.value)} /></Field>
        <ActionButton type="submit" loading={link.isPending} disabled={!canWrite || !resultId || (!enquiryId && !assessmentId)}>Link immutable outcome snapshot</ActionButton>
      </form>
    </Panel> : null}
  </section>;
}
