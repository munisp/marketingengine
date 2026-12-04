import { useState, type FormEvent } from "react";
import { Check, FileLock2, Play, Plus, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel, money, titleCase } from "@/lib/format";

export default function Approvals() {
  const { workspaceId, workspace, canWrite, isAdmin, user } = useWorkspace();
  const utils = trpc.useUtils();
  const query = trpc.approval.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const campaigns = trpc.workspace.campaigns.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const [open, setOpen] = useState(false);
  const [campaignId, setCampaignId] = useState("");
  const [actionType, setActionType] = useState<"budget_change" | "campaign_pause" | "campaign_resume" | "keyword_add" | "negative_keyword" | "publish_creative">("budget_change");
  const [budget, setBudget] = useState("500");
  const [rationale, setRationale] = useState("");
  const [riskLevel, setRiskLevel] = useState<"low" | "medium" | "high">("medium");
  const [validateOnly, setValidateOnly] = useState(true);
  const [message, setMessage] = useState("");
  const invalidate = async () => { await Promise.all([utils.approval.list.invalidate(), utils.workspace.audit.invalidate()]); };
  const create = trpc.approval.create.useMutation({ onSuccess: async (result) => { await invalidate(); setOpen(false); setRationale(""); setMessage(result.validateOnly ? "Validate-only proposal created. No ad-platform call was made." : "Execution-capable proposal created. No ad-platform call was made; independent review and deliberate execution are still required."); } });
  const review = trpc.approval.review.useMutation({ onSuccess: async (result) => { await invalidate(); setMessage(result.executionLog); } });
  const execute = trpc.approval.execute.useMutation({ onSuccess: async (result) => { await invalidate(); setMessage(result.message); } });
  const selectedCampaign = campaigns.data?.find(({ campaign }) => String(campaign.id) === campaignId)?.campaign;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !selectedCampaign) return;
    const payload = actionType === "budget_change" ? { dailyBudget: Number(budget) } : actionType === "campaign_pause" || actionType === "campaign_resume" ? { status: actionType === "campaign_pause" ? "paused" : "active" } : { validated: true };
    const proposedValue = actionType === "budget_change" ? `${workspace?.currency ?? "USD"} ${Number(budget).toFixed(2)}/day` : titleCase(actionType);
    const impact = actionType === "budget_change" ? Number(budget) - Number(selectedCampaign.dailyBudget) : 0;
    create.mutate({
      workspaceId,
      campaignId: selectedCampaign.id,
      title: `${titleCase(actionType)} · ${selectedCampaign.name}`,
      actionType,
      rationale,
      payload,
      riskLevel,
      currentValue: actionType === "budget_change" ? `${workspace?.currency ?? "USD"} ${Number(selectedCampaign.dailyBudget).toFixed(2)}/day` : selectedCampaign.status,
      proposedValue,
      spendImpact: impact,
      validateOnly,
    });
  };
  if (query.isLoading) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} />;
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Controlled platform writes" title="No silent spend changes." description="Every proposal receives second-person review. Brand campaigns stay read-only, spend caps are rechecked, and execution succeeds only after a real configured provider response." actions={<ActionButton onClick={() => setOpen(true)} disabled={!canWrite}><Plus className="size-4" />New proposal</ActionButton>} />
      {message ? <Notice tone="success" title="Approvals updated">{message}</Notice> : null}
      {create.error || review.error || execute.error ? <Notice tone="error" title="Approval operation failed">{(create.error ?? review.error ?? execute.error)?.message}</Notice> : null}
      <section className="governance-flow"><div><span>01</span><strong>Propose</strong><small>Evidence and payload</small></div><div><span>02</span><strong>Second-person review</strong><small>Owner or admin</small></div><div><span>03</span><strong>Validate</strong><small>Caps and brand rules</small></div><div><span>04</span><strong>Execute</strong><small>Configured adapter only</small></div></section>
      {query.data?.length ? <div className="approval-list">{query.data.map(({ approval, campaignName, isBrand, requesterName, reviewerName }) => <Panel as="article" key={approval.id} className="approval-card"><div className="approval-main"><div className="approval-title-row"><StatusBadge value={approval.status} /><span className={`risk risk-${approval.riskLevel}`}>{approval.riskLevel} risk</span><span className="format-label">{titleCase(approval.actionType)}</span></div><h2>{approval.title}</h2><p>{approval.rationale}</p><dl><div><dt>Campaign</dt><dd>{campaignName ?? "Unknown"}{isBrand ? " · Brand" : ""}</dd></div><div><dt>Current</dt><dd>{approval.currentValue ?? "Not recorded"}</dd></div><div><dt>Proposed</dt><dd>{approval.proposedValue ?? "Validated payload"}</dd></div><div><dt>Daily impact</dt><dd>{money(Number(approval.spendImpact), workspace?.currency ?? "USD")}</dd></div></dl><small className="approval-provenance">Requested by {requesterName} · {dateLabel(approval.createdAt)}{reviewerName ? ` · Reviewed by ${reviewerName}` : ""}</small>{approval.executionLog ? <div className="execution-log"><FileLock2 className="size-4" />{approval.executionLog}</div> : null}</div><div className="approval-actions">{approval.status === "pending" ? <><ActionButton variant="secondary" onClick={() => workspaceId && review.mutate({ workspaceId, approvalId: approval.id, decision: "approved" })} disabled={!isAdmin || (approval.requestedBy === user?.id && user?.role !== "admin")} loading={review.isPending}><Check className="size-4" />Approve</ActionButton><ActionButton variant="ghost" onClick={() => workspaceId && review.mutate({ workspaceId, approvalId: approval.id, decision: "rejected" })} disabled={!isAdmin || (approval.requestedBy === user?.id && user?.role !== "admin")}><X className="size-4" />Reject</ActionButton>{(approval.requestedBy === user?.id && user?.role !== "admin") ? <small>A second person must review your proposal.</small> : !isAdmin ? <small>Owner or admin review required.</small> : null}</> : null}{approval.status === "approved" ? <ActionButton onClick={() => workspaceId && execute.mutate({ workspaceId, approvalId: approval.id })} disabled={!isAdmin} loading={execute.isPending}><Play className="size-4" />{approval.validateOnly ? "Test run (changes nothing)" : "Execute provider mutation"}</ActionButton> : null}</div></Panel>)}</div> : <EmptyState title="No action proposals" description="Create a validate-only or execution-capable proposal to test separation of duties and platform-write guardrails." />}
      <Modal open={open} onClose={() => setOpen(false)} title="Propose a controlled action" description="Creation never calls an ad platform. Execution is a separate post-review action."><form className="form-stack" onSubmit={submit}><Field label="Campaign" hint="Brand campaigns are intentionally excluded."><select required value={campaignId} onChange={(event) => setCampaignId(event.target.value)}><option value="">Select campaign</option>{campaigns.data?.filter(({ campaign }) => !campaign.isBrand).map(({ campaign }) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></Field><div className="form-two"><Field label="Action"><select value={actionType} onChange={(event) => setActionType(event.target.value as typeof actionType)}>{["budget_change", "campaign_pause", "campaign_resume", "keyword_add", "negative_keyword", "publish_creative"].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></Field><Field label="Risk"><select value={riskLevel} onChange={(event) => setRiskLevel(event.target.value as typeof riskLevel)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field></div>{actionType === "budget_change" ? <Field label="Proposed daily budget" hint={selectedCampaign ? `Current: ${Number(selectedCampaign.dailyBudget).toFixed(2)} ${workspace?.currency ?? "USD"}/day` : "Select a campaign first"}><input type="number" required min="0.01" step="0.01" value={budget} onChange={(event) => setBudget(event.target.value)} /></Field> : null}<Field label="Evidence and rationale"><textarea required minLength={10} rows={5} value={rationale} onChange={(event) => setRationale(event.target.value)} placeholder="Reference the measured period, warehouse evidence and reason for this change…" /></Field><Field label="Provider execution boundary"><div className="checkbox-stack"><label><input type="checkbox" checked={validateOnly} onChange={(event) => setValidateOnly(event.target.checked)} />Validate only — never call the provider during execution</label></div><small>{validateOnly ? "The approved proposal ends as validated without an external request." : "After independent approval, an administrator can deliberately execute through a configured Meta or Google Ads writer with explicit write access."}</small></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={create.isPending} disabled={!selectedCampaign}>Create proposal</ActionButton></div></form></Modal>
    </div>
  );
}
