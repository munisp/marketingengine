import { useState, type FormEvent } from "react";
import { ArrowRight, Check, Download, FilePlus2, FlaskConical, Handshake, RefreshCw, Save, ShieldAlert, ShieldCheck, UserCheck } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "./workspace-provider";
import { ActionButton, EmptyState, Field, Notice, Panel, StatusBadge } from "./ui";
import { defaultCommercialTerms, revenueChannels, type RevenueChannel, type RevenueEnquiryView, type RevenueExperimentView, type RevenueStatementView } from "@contracts/revenue-assurance";
import { revenueMoney, type RevenueData } from "@/lib/revenue-format";
import { titleCase } from "@/lib/format";

function useRevenueRefresh() {
  const utils = trpc.useUtils();
  return async () => { await utils.revenue.list.invalidate(); };
}

export function AgreementWorkspace({ data }: { data: RevenueData }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const draft = data.agreements.find((row) => row.status === "draft");
  const accepted = data.agreements.find((row) => row.status === "accepted");
  const shown = draft ?? accepted ?? null;
  const [feePercent, setFeePercent] = useState(shown ? String(shown.feeBasisPoints / 100) : "10");
  const [windowDays, setWindowDays] = useState(shown?.attributionWindowDays ?? 30);
  const [refundDays, setRefundDays] = useState(shown?.refundWindowDays ?? 14);
  const [effectiveDate, setEffectiveDate] = useState(shown?.effectiveDate ?? new Date().toISOString().slice(0, 10));
  const [channels, setChannels] = useState<RevenueChannel[]>(shown?.eligibleChannels ?? ["google", "whatsapp", "website"]);
  const [repeat, setRepeat] = useState(shown?.repeatPurchasesEligible ?? false);
  const [feesReduce, setFeesReduce] = useState(shown?.processingFeesReduceBase ?? false);
  const [newCustomer, setNewCustomer] = useState(shown?.newCustomerDefinition ?? defaultCommercialTerms.newCustomerDefinition);
  const [eligibleRevenue, setEligibleRevenue] = useState(shown?.eligibleRevenueDefinition ?? defaultCommercialTerms.eligibleRevenueDefinition);
  const [exclusions, setExclusions] = useState(shown?.exclusions ?? defaultCommercialTerms.exclusions);
  const [invoiceTerms, setInvoiceTerms] = useState(shown?.invoiceTerms ?? defaultCommercialTerms.invoiceTerms);
  const [disputeTerms, setDisputeTerms] = useState(shown?.disputeProcedure ?? defaultCommercialTerms.disputeProcedure);
  const [contribution, setContribution] = useState(data.readiness ? String(data.readiness.contributionPerSaleMinor / 100) : "");
  const [capacity, setCapacity] = useState(data.readiness?.monthlyCapacitySales ?? 20);
  const [owner, setOwner] = useState(data.readiness?.responseOwner ?? "");
  const [hours, setHours] = useState(data.readiness?.responseHours ?? "Weekdays 09:00-17:00 in our local time zone");
  const [expectedRevenue, setExpectedRevenue] = useState(data.readiness ? String(data.readiness.expectedMonthlyEligibleRevenueMinor / 100) : "");
  const [operatingCost, setOperatingCost] = useState(data.readiness ? String(data.readiness.monthlyOperatingCostMinor / 100) : "0");
  const [lawful, setLawful] = useState(data.readiness?.lawfulFulfilmentConfirmed ?? false);
  const [accurate, setAccurate] = useState(data.readiness?.accurateRecordsConfirmed ?? false);
  const [separateMedia, setSeparateMedia] = useState(data.readiness?.mediaSpendSeparateConfirmed ?? false);
  const [notice, setNotice] = useState("");
  const [terminationReason, setTerminationReason] = useState("");
  const save = trpc.revenue.saveAgreement.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(`Agreement v${result.agreement.version} saved as a draft. No billing or external campaign was created.`); } });
  const accept = trpc.revenue.acceptAgreement.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(`Agreement v${result.agreement.version} accepted. It is now the rule version for new enquiries.`); } });
  const saveReadiness = trpc.revenue.saveReadiness.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(result.readiness.ready ? "Readiness gates passed using the entered assumptions." : "Readiness saved. Resolve every listed requirement before acceptance."); } });
  const terminate = trpc.revenue.terminateAgreement.useMutation({ onSuccess: async () => { await refresh(); setNotice("Agreement terminated. Existing assessments remain explainable; no new attributable enquiries can be recorded."); } });
  const submitAgreement = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    const feeBasisPoints = Math.round(Number(feePercent) * 100);
    if (!Number.isFinite(feeBasisPoints) || feeBasisPoints < 1 || feeBasisPoints > 5000) return;
    save.mutate({ workspaceId, profileId: profile.id, feeBasisPoints, attributionWindowDays: windowDays, refundWindowDays: refundDays, effectiveDate, eligibleChannels: channels, repeatPurchasesEligible: repeat, processingFeesReduceBase: feesReduce, newCustomerDefinition: newCustomer, eligibleRevenueDefinition: eligibleRevenue, exclusions, invoiceTerms, disputeProcedure: disputeTerms });
  };
  const submitReadiness = (event: FormEvent) => {
    event.preventDefault();
    if (workspaceId) saveReadiness.mutate({ workspaceId, profileId: profile.id, contributionPerSale: contribution, monthlyCapacitySales: capacity, responseOwner: owner, responseHours: hours, expectedMonthlyEligibleRevenue: expectedRevenue, monthlyOperatingCost: operatingCost, lawfulFulfilmentConfirmed: lawful, accurateRecordsConfirmed: accurate, mediaSpendSeparateConfirmed: separateMedia });
  };
  const error = save.error ?? accept.error ?? saveReadiness.error ?? terminate.error;
  return (
    <div className="revenue-stack">
      <Notice title="Commercial terms come before acquisition claims">No upfront platform fee does not mean free advertising or guaranteed results. Accepting an agreement creates a local rule version; it does not connect a provider or create customers.</Notice>
      <div className="launch-tool-grid revenue-agreement-grid">
        <Panel>
          <div className="launch-section-heading"><div><span className="eyebrow">Versioned success-fee agreement</span><h2>{draft ? `Edit draft v${draft.version}` : accepted ? `Create a replacement for v${accepted.version}` : "Define the first agreement"}</h2></div><Handshake className="size-5" /></div>
          <form className="form-stack" onSubmit={submitAgreement}>
            <div className="form-three"><Field label="Success fee (%)" hint="Example: 10 means 10%."><input required inputMode="decimal" min="0.01" max="50" step="0.01" type="number" value={feePercent} onChange={(event) => setFeePercent(event.target.value)} /></Field><Field label="Attribution window (days)"><input required type="number" min="1" max="365" value={windowDays} onChange={(event) => setWindowDays(Number(event.target.value))} /></Field><Field label="Refund waiting period (days)"><input required type="number" min="0" max="365" value={refundDays} onChange={(event) => setRefundDays(Number(event.target.value))} /></Field></div>
            <Field label="Effective date"><input required type="date" value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} /></Field>
            <fieldset className="revenue-channel-field"><legend>Eligible enquiry channels</legend><div>{revenueChannels.map((channel) => <label key={channel}><input type="checkbox" checked={channels.includes(channel)} onChange={(event) => setChannels(event.target.checked ? [...channels, channel] : channels.filter((item) => item !== channel))} />{titleCase(channel)}</label>)}</div></fieldset>
            <label className="permission-check"><input type="checkbox" checked={repeat} onChange={(event) => setRepeat(event.target.checked)} /><span>Repeat purchases after the attributed first enquiry can be eligible within the window. Existing customers before that enquiry remain excluded.</span></label>
            <label className="permission-check"><input type="checkbox" checked={feesReduce} onChange={(event) => setFeesReduce(event.target.checked)} /><span>Provider processing fees reduce the success-fee base. The fee is always calculated from gross, not silently inferred.</span></label>
            <Field label="New-customer definition"><textarea required rows={3} minLength={20} value={newCustomer} onChange={(event) => setNewCustomer(event.target.value)} /></Field>
            <Field label="Eligible collected revenue"><textarea required rows={3} minLength={20} value={eligibleRevenue} onChange={(event) => setEligibleRevenue(event.target.value)} /></Field>
            <Field label="Exclusions"><textarea required rows={3} minLength={20} value={exclusions} onChange={(event) => setExclusions(event.target.value)} /></Field>
            <Field label="Statement and media-spend terms"><textarea required rows={3} minLength={20} value={invoiceTerms} onChange={(event) => setInvoiceTerms(event.target.value)} /></Field>
            <Field label="Dispute procedure"><textarea required rows={3} minLength={20} value={disputeTerms} onChange={(event) => setDisputeTerms(event.target.value)} /></Field>
            <ActionButton type="submit" loading={save.isPending} disabled={!canWrite || channels.length === 0}><Save className="size-4" />{draft ? "Save draft terms" : "Save new draft version"}</ActionButton>
          </form>
          {draft ? <div className="revenue-accept-box"><div><strong>Ready to use draft v{draft.version}?</strong><p>Acceptance is blocked until every readiness gate below passes. Accepted terms become immutable; later changes require another version.</p></div><ActionButton disabled={!canWrite || !data.readiness?.ready} loading={accept.isPending} onClick={() => workspaceId && accept.mutate({ workspaceId, profileId: profile.id, agreementId: draft.id, termsConfirmed: true })}>Accept draft v{draft.version}<Check className="size-4" /></ActionButton></div> : null}
        </Panel>
        <Panel>
          <div className="launch-section-heading"><div><span className="eyebrow">Customer and platform sustainability</span><h2>Prove the operating gates</h2></div><UserCheck className="size-5" /></div>
          <form className="form-stack" onSubmit={submitReadiness}>
            <div className="form-two"><Field label={`Customer contribution per sale (${profile.currency})`} hint="Your assumption: revenue less variable fulfilment cost, not guaranteed profit."><input required inputMode="decimal" value={contribution} onChange={(event) => setContribution(event.target.value)} placeholder="100.00" /></Field><Field label="Maximum sales capacity per month"><input required type="number" min="1" value={capacity} onChange={(event) => setCapacity(Number(event.target.value))} /></Field></div>
            <Field label="Named enquiry response owner"><input required minLength={2} value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="Person responsible for answering" /></Field>
            <Field label="Staffed response hours"><input required value={hours} onChange={(event) => setHours(event.target.value)} /></Field>
            <div className="form-two"><Field label={`Expected monthly eligible revenue (${profile.currency})`} hint="Tenant-approved planning assumption, not a forecast."><input required inputMode="decimal" value={expectedRevenue} onChange={(event) => setExpectedRevenue(event.target.value)} placeholder="100000.00" /></Field><Field label={`Platform monthly service cost (${profile.currency})`} hint="Onboarding, support, provider and operating cost assumption."><input required inputMode="decimal" value={operatingCost} onChange={(event) => setOperatingCost(event.target.value)} /></Field></div>
            <label className="permission-check"><input type="checkbox" checked={lawful} onChange={(event) => setLawful(event.target.checked)} /><span>Operations are lawful and the business can fulfil the stated capacity.</span></label>
            <label className="permission-check"><input type="checkbox" checked={accurate} onChange={(event) => setAccurate(event.target.checked)} /><span>The business will record sales, customer references, refunds and chargebacks accurately.</span></label>
            <label className="permission-check"><input type="checkbox" checked={separateMedia} onChange={(event) => setSeparateMedia(event.target.checked)} /><span>Advertising spend is separate from success fees and paid directly to providers.</span></label>
            <ActionButton type="submit" loading={saveReadiness.isPending} disabled={!canWrite}>Save readiness assumptions</ActionButton>
          </form>
          {data.readiness ? <div className="revenue-readiness-result"><StatusBadge value={data.readiness.ready ? "ready" : "pending"} /><dl><div><dt>Projected success fees</dt><dd>{data.readiness.projectedSuccessFeeMinor === null ? "Save an agreement first" : revenueMoney(data.readiness.projectedSuccessFeeMinor, profile.currency)}</dd></div><div><dt>Projected platform contribution</dt><dd>{data.readiness.projectedPlatformContributionMinor === null ? "Not calculated" : revenueMoney(data.readiness.projectedPlatformContributionMinor, profile.currency)}</dd></div></dl>{data.readiness.missingRequirements.length ? <ul>{data.readiness.missingRequirements.map((item) => <li key={item}>{item}</li>)}</ul> : <p>All current gates pass. These are planning arithmetic and confirmations, not a revenue or profit guarantee.</p>}</div> : null}
        </Panel>
      </div>
      {error ? <Notice tone="error" title="Commercial workflow failed">{error.message}</Notice> : null}{notice ? <Notice tone="success" title="Commercial record updated">{notice}</Notice> : null}
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Immutable history</span><h2>Agreement versions</h2></div><span>{data.agreements.length} versions</span></div>{data.agreements.length ? <div className="market-ledger-list">{data.agreements.map((agreement) => <article key={agreement.id}><div><strong>Version {agreement.version} · {agreement.feeBasisPoints / 100}%</strong><small>Effective {agreement.effectiveDate} · {agreement.attributionWindowDays}-day window · {agreement.refundWindowDays}-day refund wait</small><p>{agreement.eligibleChannels.map(titleCase).join(", ")} · processing fees {agreement.processingFeesReduceBase ? "deducted" : "not deducted"} · repeats {agreement.repeatPurchasesEligible ? "eligible" : "excluded"}</p></div><div><StatusBadge value={agreement.status} /><small>{agreement.acceptedAt ? `Accepted ${new Date(agreement.acceptedAt).toLocaleString()}` : "Not accepted"}</small></div></article>)}</div> : <EmptyState title="No agreement saved" description="Define commercial credit rules before recording attributable enquiries." />}</section>
      {accepted ? <Panel className="revenue-danger-zone"><div><strong>Terminate accepted agreement v{accepted.version}</strong><p>This stops new attributable enquiries. It does not delete evidence, issued statements or audit history.</p></div><Field label="Termination reason"><input minLength={10} value={terminationReason} onChange={(event) => setTerminationReason(event.target.value)} placeholder="Reason for ending new acquisition under this version" /></Field><ActionButton variant="secondary" disabled={!canWrite || terminationReason.length < 10} loading={terminate.isPending} onClick={() => workspaceId && terminate.mutate({ workspaceId, profileId: profile.id, agreementId: accepted.id, reason: terminationReason })}>Terminate agreement</ActionButton></Panel> : null}
    </div>
  );
}

function EnquiryRow({ enquiry, profileId }: { enquiry: RevenueEnquiryView; profileId: number }) {
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [stage, setStage] = useState(enquiry.stage);
  const [customerClass, setCustomerClass] = useState(enquiry.customerClass);
  const [note, setNote] = useState(enquiry.qualificationNote);
  const [lostReason, setLostReason] = useState(enquiry.lostReason);
  const [responded, setResponded] = useState(Boolean(enquiry.respondedAt));
  const update = trpc.revenue.updateEnquiry.useMutation({ onSuccess: refresh });
  return (
    <article className="revenue-enquiry-card">
      <div className="revenue-card-heading"><div><strong>{enquiry.enquiryReference}</strong><small>{enquiry.enquiryDate} · {titleCase(enquiry.sourceChannel)} · {enquiry.customerReference}</small></div><StatusBadge value={enquiry.stage} /></div>
      <p>{enquiry.permissionBasis.replaceAll("_", " ")} · owner {enquiry.responseOwner}{enquiry.campaignId ? ` · campaign #${enquiry.campaignId}` : " · no campaign ID"}</p>
      <div className="form-three"><Field label="Stage"><select value={stage} onChange={(event) => setStage(event.target.value as typeof stage)}>{["new", "qualified", "opportunity", "won", "lost", "disqualified"].map((value) => <option key={value}>{value}</option>)}</select></Field><Field label="Customer class"><select value={customerClass} onChange={(event) => setCustomerClass(event.target.value as typeof customerClass)}><option value="new">New</option><option value="existing">Existing</option><option value="unknown">Unknown</option></select></Field><Field label="Lost reason"><input value={lostReason} onChange={(event) => setLostReason(event.target.value)} placeholder="Required when lost" /></Field></div>
      <Field label="Qualification and response evidence"><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Need, location, budget, timing and actual response evidence" /></Field>
      <label className="permission-check"><input type="checkbox" checked={responded} onChange={(event) => setResponded(event.target.checked)} /><span>A real response was recorded. This is a local workflow record, not provider delivery evidence.</span></label>
      <ActionButton variant="secondary" loading={update.isPending} disabled={!canWrite} onClick={() => workspaceId && update.mutate({ workspaceId, profileId, enquiryId: enquiry.id, stage, customerClass, qualificationNote: note, lostReason, responded })}>Save enquiry stage</ActionButton>
      {update.error ? <Notice tone="error" title="Enquiry update failed">{update.error.message}</Notice> : null}
    </article>
  );
}

export function EnquiryWorkspace({ data, today }: { data: RevenueData; today: string }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const accepted = data.agreements.find((row) => row.status === "accepted");
  const [reference, setReference] = useState(() => `ENQ-${Date.now()}`);
  const [customer, setCustomer] = useState("");
  const [source, setSource] = useState<RevenueChannel>(accepted?.eligibleChannels[0] ?? "google");
  const [date, setDate] = useState(today);
  const [customerClass, setCustomerClass] = useState<"new" | "existing" | "unknown">("new");
  const [permission, setPermission] = useState<"consent" | "customer_request" | "event_signup" | "referral_permission" | "legitimate_interest">("customer_request");
  const [campaignId, setCampaignId] = useState("");
  const [owner, setOwner] = useState(data.readiness?.responseOwner ?? "");
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");
  const create = trpc.revenue.createEnquiry.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(result.reused ? "The identical enquiry reference was reused." : "Permissioned enquiry recorded. No message was sent and no sale was created."); setReference(`ENQ-${Date.now()}`); setCustomer(""); setNote(""); } });
  const submit = (event: FormEvent) => { event.preventDefault(); if (workspaceId) create.mutate({ workspaceId, profileId: profile.id, enquiryReference: reference, customerReference: customer, sourceChannel: source, enquiryDate: date, customerClass, permissionBasis: permission, campaignId: campaignId ? Number(campaignId) : null, responseOwner: owner, qualificationNote: note }); };
  return (
    <div className="revenue-stack">
      <Notice title="Record a real enquiry, not a click or prepared link">Use a stable internal customer reference without sensitive identity data. Keep the permission basis, source, owner and actual qualification evidence. Existing and unknown customers will not become billable by relabelling a sale.</Notice>
      <Panel><div className="launch-section-heading"><div><span className="eyebrow">Attribution starts here</span><h2>Record a permissioned enquiry</h2></div><UserCheck className="size-5" /></div>
        {accepted ? <form className="form-stack" onSubmit={submit}><div className="form-three"><Field label="Enquiry reference"><input required value={reference} onChange={(event) => setReference(event.target.value)} /></Field><Field label="Customer reference"><input required value={customer} onChange={(event) => setCustomer(event.target.value)} placeholder="CUSTOMER-001" /></Field><Field label="Enquiry date"><input required type="date" max={today} value={date} onChange={(event) => setDate(event.target.value)} /></Field></div><div className="form-three"><Field label="Actual source channel"><select value={source} onChange={(event) => setSource(event.target.value as RevenueChannel)}>{accepted.eligibleChannels.map((channel) => <option key={channel} value={channel}>{titleCase(channel)}</option>)}</select></Field><Field label="Customer class"><select value={customerClass} onChange={(event) => setCustomerClass(event.target.value as typeof customerClass)}><option value="new">New customer</option><option value="existing">Existing customer</option><option value="unknown">Unknown / needs review</option></select></Field><Field label="Permission basis"><select value={permission} onChange={(event) => setPermission(event.target.value as typeof permission)}><option value="customer_request">Customer requested contact</option><option value="consent">Explicit consent</option><option value="event_signup">Event sign-up</option><option value="referral_permission">Permissioned referral</option><option value="legitimate_interest">Documented legitimate interest</option></select></Field></div><div className="form-two"><Field label="Originating campaign"><select value={campaignId} onChange={(event) => setCampaignId(event.target.value)}><option value="">No campaign ID / offline source</option>{data.campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name} · {campaign.channel}</option>)}</select></Field><Field label="Response owner"><input required value={owner} onChange={(event) => setOwner(event.target.value)} /></Field></div><Field label="Qualification note"><textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Customer need, service fit, location, timing and other non-sensitive evidence" /></Field><ActionButton type="submit" loading={create.isPending} disabled={!canWrite || !customer || !owner}>Record enquiry<ArrowRight className="size-4" /></ActionButton></form> : <EmptyState title="Accept an agreement first" description="The enquiry must reference an accepted rule version and an eligible source channel." />}
        {create.error ? <Notice tone="error" title="Enquiry could not be recorded">{create.error.message}</Notice> : null}{notice ? <Notice tone="success" title="Enquiry ledger">{notice}</Notice> : null}
      </Panel>
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Response and qualification ownership</span><h2>Enquiry pipeline</h2></div><span>{data.summary.wonEnquiries} won · {data.summary.newCustomerEnquiries} marked new</span></div>{data.enquiries.length ? <div className="revenue-card-list">{data.enquiries.map((enquiry) => <EnquiryRow key={enquiry.id} enquiry={enquiry} profileId={profile.id} />)}</div> : <EmptyState title="No enquiries recorded" description="A handoff click, page visit or provider-reported modelled conversion is not inserted here automatically." />}</section>
    </div>
  );
}

function AssessmentCard({ assessment, profileId }: { assessment: RevenueData["assessments"][number]; profileId: number }) {
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [reason, setReason] = useState("");
  const dispute = trpc.revenue.disputeAssessment.useMutation({ onSuccess: async () => { await refresh(); setReason(""); } });
  const resolve = trpc.revenue.resolveAssessment.useMutation({ onSuccess: refresh });
  return (
    <article className="revenue-assessment-card">
      <div className="revenue-card-heading"><div><strong>{assessment.saleReference}</strong><small>Agreement v{assessment.agreementVersion} · {assessment.enquiryReference ?? "no linked enquiry"} · {assessment.customerClass} customer</small></div><div><StatusBadge value={assessment.state} /><StatusBadge value={assessment.evidenceTier} /></div></div>
      <dl className="revenue-money-breakdown"><div><dt>Gross</dt><dd>{revenueMoney(assessment.grossMinor, assessment.currency)}</dd></div><div><dt>Processing fee evidence</dt><dd>{revenueMoney(assessment.processingFeeMinor, assessment.currency)}</dd></div><div><dt>Adjustments</dt><dd>{revenueMoney(assessment.adjustmentMinor, assessment.currency)}</dd></div><div><dt>Eligible</dt><dd>{revenueMoney(assessment.eligibleMinor, assessment.currency)}</dd></div><div><dt>Current success fee</dt><dd>{revenueMoney(assessment.feeMinor, assessment.currency)}</dd></div><div><dt>Outstanding delta</dt><dd>{revenueMoney(assessment.outstandingFeeDeltaMinor, assessment.currency)}</dd></div></dl>
      <p className="revenue-explanation">{assessment.explanation}</p>
      {assessment.reasonCodes.length ? <div className="revenue-reasons">{assessment.reasonCodes.map((reasonCode) => <span key={reasonCode}>{reasonCode.replaceAll("_", " ")}</span>)}</div> : null}
      <div className="revenue-history-line">Charged {revenueMoney(assessment.chargedFeeMinor, assessment.currency)} · credited {revenueMoney(assessment.creditedFeeMinor, assessment.currency)} · assessed {new Date(assessment.assessedAt).toLocaleString()}</div>
      {assessment.adjustments.length ? <div className="revenue-adjustments">{assessment.adjustments.map((adjustment) => <div key={adjustment.id}><strong>{titleCase(adjustment.type.replaceAll("_", " "))} · {revenueMoney(adjustment.amountMinor, assessment.currency)}</strong><small>{adjustment.externalReference} · {adjustment.occurredDate}</small><p>{adjustment.note || "No note supplied"}</p></div>)}</div> : null}
      {assessment.state === "disputed" ? <div className="revenue-dispute"><p><strong>Dispute:</strong> {assessment.disputeReason}</p><ActionButton variant="secondary" loading={resolve.isPending} disabled={!canWrite} onClick={() => workspaceId && resolve.mutate({ workspaceId, profileId, assessmentId: assessment.id })}>Resolve & recalculate</ActionButton></div> : <div className="revenue-dispute"><Field label="Dispute reason"><input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Evidence or rule concern (at least 10 characters)" /></Field><ActionButton variant="secondary" loading={dispute.isPending} disabled={!canWrite || reason.length < 10} onClick={() => workspaceId && dispute.mutate({ workspaceId, profileId, assessmentId: assessment.id, reason })}>Mark disputed</ActionButton></div>}
      {dispute.error ?? resolve.error ? <Notice tone="error" title="Dispute workflow failed">{(dispute.error ?? resolve.error)?.message}</Notice> : null}
    </article>
  );
}

export function AssessmentWorkspace({ data, today }: { data: RevenueData; today: string }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [saleId, setSaleId] = useState(String(data.sales[0]?.id ?? ""));
  const [enquiryId, setEnquiryId] = useState("");
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const [assessmentId, setAssessmentId] = useState(String(data.assessments[0]?.id ?? ""));
  const [type, setType] = useState<"refund" | "chargeback" | "tax" | "pass_through">("refund");
  const [amount, setAmount] = useState("");
  const [externalReference, setExternalReference] = useState("");
  const [occurredDate, setOccurredDate] = useState(today);
  const [note, setNote] = useState("");
  const assess = trpc.revenue.assessSale.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(`Assessment ${result.assessment.state}: ${result.assessment.explanation}`); } });
  const recalculate = trpc.revenue.recalculate.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(`Recalculated ${result.sales} sales against their immutable agreement versions. No statement was issued.`); } });
  const adjust = trpc.revenue.recordAdjustment.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(`${result.reused ? "Identical adjustment reused" : "Adjustment recorded"}. Current fee: ${revenueMoney(result.assessment.feeMinor, result.assessment.currency)}. Existing statement lines were not changed.`); setAmount(""); setExternalReference(""); setNote(""); } });
  const selectedSale = data.sales.find((sale) => sale.id === Number(saleId));
  const submitAssessment = (event: FormEvent) => { event.preventDefault(); if (workspaceId && saleId) assess.mutate({ workspaceId, profileId: profile.id, saleId: Number(saleId), enquiryId: enquiryId ? Number(enquiryId) : null, cashCollectionConfirmed: cashConfirmed }); };
  const submitAdjustment = (event: FormEvent) => { event.preventDefault(); if (workspaceId && assessmentId) adjust.mutate({ workspaceId, profileId: profile.id, assessmentId: Number(assessmentId), type, amount, externalReference, occurredDate, note }); };
  const error = assess.error ?? recalculate.error ?? adjust.error;
  return (
    <div className="revenue-stack">
      <Notice title="Assessment is deliberate; statement issuance is separate">Link a won enquiry whose customer reference matches the sale. Non-cash sales need a deterministic matched settlement. Cash requires an explicit collection confirmation. Pending, mismatched, existing-customer and out-of-window sales produce zero fee.</Notice>
      <div className="launch-tool-grid">
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Reuse the existing launchpad ledger</span><h2>Assess a completed sale</h2></div><ShieldCheck className="size-5" /></div>
          <form className="form-stack" onSubmit={submitAssessment}><Field label="Completed sale"><select required value={saleId} onChange={(event) => setSaleId(event.target.value)}><option value="">Choose a sale</option>{data.sales.map((sale) => <option key={sale.id} value={sale.id}>{sale.saleReference} · {revenueMoney(sale.amountMinor, sale.currency)} · {sale.settlementStatus}</option>)}</select></Field><Field label="Won enquiry"><select value={enquiryId} onChange={(event) => setEnquiryId(event.target.value)}><option value="">No link / mark ineligible</option>{data.enquiries.map((enquiry) => <option key={enquiry.id} value={enquiry.id}>{enquiry.enquiryReference} · {enquiry.customerReference} · {enquiry.stage}</option>)}</select></Field>{selectedSale?.paymentMethod === "cash" ? <label className="permission-check"><input type="checkbox" checked={cashConfirmed} onChange={(event) => setCashConfirmed(event.target.checked)} /><span>I confirm this cash amount was actually collected in full. This confirmation is stored with the assessment audit.</span></label> : null}<ActionButton type="submit" loading={assess.isPending} disabled={!canWrite || !saleId}>Assess sale against signed rules</ActionButton></form>
          <button className="text-action" disabled={!canWrite || recalculate.isPending} onClick={() => workspaceId && recalculate.mutate({ workspaceId, profileId: profile.id })}><RefreshCw className="size-4" />Recalculate every sale without issuing a statement</button>
        </Panel>
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Positive amounts, explicit audit</span><h2>Record an adjustment</h2></div><ShieldAlert className="size-5" /></div>
          <form className="form-stack" onSubmit={submitAdjustment}><Field label="Assessment"><select required value={assessmentId} onChange={(event) => setAssessmentId(event.target.value)}><option value="">Choose an assessed sale</option>{data.assessments.map((assessment) => <option key={assessment.id} value={assessment.id}>{assessment.saleReference} · {assessment.state}</option>)}</select></Field><div className="form-two"><Field label="Adjustment type"><select value={type} onChange={(event) => setType(event.target.value as typeof type)}><option value="refund">Refund</option><option value="chargeback">Chargeback</option><option value="tax">Tax</option><option value="pass_through">Pass-through exclusion</option></select></Field><Field label={`Amount (${profile.currency})`}><input required inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="100.00" /></Field></div><div className="form-two"><Field label="External evidence reference"><input required value={externalReference} onChange={(event) => setExternalReference(event.target.value)} placeholder="REFUND-001" /></Field><Field label="Occurred date"><input required type="date" max={today} value={occurredDate} onChange={(event) => setOccurredDate(event.target.value)} /></Field></div><Field label="Evidence note"><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></Field><ActionButton type="submit" loading={adjust.isPending} disabled={!canWrite || !assessmentId || !amount}>Record & recalculate</ActionButton></form>
        </Panel>
      </div>
      {error ? <Notice tone="error" title="Assessment operation failed">{error.message}</Notice> : null}{notice ? <Notice tone="success" title="Revenue evidence updated">{notice}</Notice> : null}
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Every amount is explainable</span><h2>Assessment ledger</h2></div><span>{data.assessments.length} assessed sales</span></div>{data.assessments.length ? <div className="revenue-card-list">{data.assessments.map((assessment) => <AssessmentCard key={assessment.id} assessment={assessment} profileId={profile.id} />)}</div> : <EmptyState title="No sales assessed" description="Choose a completed sale above. Recording or importing a sale does not silently create an invoice." />}</section>
    </div>
  );
}

function downloadStatement(statement: RevenueStatementView) {
  const escape = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
  const rows = [["sale_reference", "agreement_version", "direction", "gross_minor", "adjustment_minor", "eligible_minor", "fee_minor", "currency", "explanation"], ...statement.lines.map((line) => [line.saleReference, line.agreementVersion, line.direction, line.grossMinor, line.adjustmentMinor, line.eligibleMinor, line.feeMinor, statement.currency, line.explanation])];
  const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(escape).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = `${statement.statementReference}.csv`; anchor.click(); URL.revokeObjectURL(url);
}

function StatementCard({ statement, profileId }: { statement: RevenueStatementView; profileId: number }) {
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [reason, setReason] = useState("");
  const update = trpc.revenue.setStatementStatus.useMutation({ onSuccess: async () => { await refresh(); setReason(""); } });
  const setStatus = (status: "issued" | "disputed" | "paid" | "void") => { if (workspaceId) update.mutate({ workspaceId, profileId, statementId: statement.id, status, reason }); };
  return (
    <article className="revenue-statement-card">
      <div className="revenue-card-heading"><div><strong>{statement.statementReference}</strong><small>{statement.periodStart} to {statement.periodEnd} · issued {new Date(statement.issuedAt).toLocaleString()}</small></div><StatusBadge value={statement.status} /></div>
      <div className="revenue-statement-total"><span>Net success fee{statement.feeMinor < 0 ? " · credit note" : ""}</span><strong>{revenueMoney(statement.feeMinor, statement.currency)}</strong><small>Net eligible base {revenueMoney(statement.eligibleMinor, statement.currency)} · {statement.lines.length} lines</small></div>
      <p>{statement.notes || "No additional statement notes."}</p>
      <details><summary>Review invoice-line explanations</summary><div className="revenue-statement-lines">{statement.lines.map((line) => <div key={line.id}><div><strong>{line.saleReference} · {line.direction}</strong><span>{revenueMoney(line.feeMinor, statement.currency)}</span></div><small>Agreement v{line.agreementVersion} · gross {revenueMoney(line.grossMinor, statement.currency)} · adjustments {revenueMoney(line.adjustmentMinor, statement.currency)} · eligible {revenueMoney(line.eligibleMinor, statement.currency)}</small><p>{line.explanation}</p></div>)}</div></details>
      <div className="revenue-statement-actions"><ActionButton variant="ghost" onClick={() => downloadStatement(statement)}><Download className="size-4" />Export line CSV</ActionButton>{statement.status !== "paid" && statement.status !== "void" ? <ActionButton variant="secondary" loading={update.isPending} disabled={!canWrite} onClick={() => setStatus("paid")}>Mark paid</ActionButton> : null}{statement.status === "disputed" ? <ActionButton variant="secondary" loading={update.isPending} disabled={!canWrite || reason.length < 10} onClick={() => setStatus("issued")}>Resolve dispute</ActionButton> : statement.status !== "void" ? <ActionButton variant="secondary" loading={update.isPending} disabled={!canWrite || reason.length < 10} onClick={() => setStatus("disputed")}>Dispute statement</ActionButton> : null}{statement.status !== "void" && statement.status !== "paid" ? <ActionButton variant="secondary" loading={update.isPending} disabled={!canWrite || reason.length < 10} onClick={() => setStatus("void")}>Void statement</ActionButton> : null}</div>
      {statement.status !== "void" && statement.status !== "paid" ? <Field label="Dispute, resolution or void reason"><input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Required for dispute, resolution or void" /></Field> : null}
      {update.error ? <Notice tone="error" title="Statement update failed">{update.error.message}</Notice> : null}
    </article>
  );
}

export function StatementWorkspace({ data, start, end }: { data: RevenueData; start: string; end: string }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [reference, setReference] = useState(() => `STATEMENT-${Date.now()}`);
  const [periodStart, setPeriodStart] = useState(start);
  const [periodEnd, setPeriodEnd] = useState(end);
  const [notes, setNotes] = useState("");
  const [notice, setNotice] = useState("");
  const issue = trpc.revenue.issueStatement.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(`${result.statement.statementReference} issued with net fee ${revenueMoney(result.statement.feeMinor, result.statement.currency)}. Its lines are now immutable.`); setReference(`STATEMENT-${Date.now()}`); } });
  const submit = (event: FormEvent) => { event.preventDefault(); if (workspaceId) issue.mutate({ workspaceId, profileId: profile.id, statementReference: reference, periodStart, periodEnd, notes }); };
  return (
    <div className="revenue-stack">
      <Notice title="A statement is not created during sale import or reconciliation">Issue deliberately only after reviewing the assessment ledger. The agreement’s refund window must have elapsed. A later refund does not rewrite history: the next statement carries a positive-amount credit line and a signed net total.</Notice>
      <Panel><div className="launch-section-heading"><div><span className="eyebrow">Tenant statement or credit note</span><h2>Issue unbilled fees and corrections</h2></div><FilePlus2 className="size-5" /></div><form className="form-stack" onSubmit={submit}><div className="form-three"><Field label="Statement reference"><input required value={reference} onChange={(event) => setReference(event.target.value)} /></Field><Field label="Sale period start"><input required type="date" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} /></Field><Field label="Sale period end"><input required type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} /></Field></div><Field label="Statement notes"><textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Payment instructions or review context, without sensitive customer data" /></Field><ActionButton type="submit" loading={issue.isPending} disabled={!canWrite}>Review-ready issue statement<ArrowRight className="size-4" /></ActionButton></form>{issue.error ? <Notice tone="error" title="Statement not issued">{issue.error.message}</Notice> : null}{notice ? <Notice tone="success" title="Statement issued">{notice}</Notice> : null}</Panel>
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Immutable lines with later corrections</span><h2>Statements and credit notes</h2></div><span>{data.statements.length} documents</span></div>{data.statements.length ? <div className="revenue-card-list">{data.statements.map((statement) => <StatementCard key={statement.id} statement={statement} profileId={profile.id} />)}</div> : <EmptyState title="No statements issued" description="Verified eligibility alone does not create an invoice. Use the deliberate issuance action above." />}</section>
    </div>
  );
}

function ExperimentCard({ experiment, profileId }: { experiment: RevenueExperimentView; profileId: number }) {
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [baselineEnquiries, setBaselineEnquiries] = useState(experiment.baselineEnquiries);
  const [comparisonEnquiries, setComparisonEnquiries] = useState(experiment.comparisonEnquiries);
  const [baselineSales, setBaselineSales] = useState(experiment.baselineSales);
  const [comparisonSales, setComparisonSales] = useState(experiment.comparisonSales);
  const [controlled, setControlled] = useState(experiment.controlledDesignConfirmed);
  const [conclusion, setConclusion] = useState<"inconclusive" | "supports_hypothesis" | "does_not_support_hypothesis">(experiment.conclusion === "supports_hypothesis" || experiment.conclusion === "does_not_support_hypothesis" ? experiment.conclusion : "inconclusive");
  const [note, setNote] = useState(experiment.resultNote || "Recorded using the declared allocation and stopping rule.");
  const evaluate = trpc.revenue.evaluateExperiment.useMutation({ onSuccess: refresh });
  return (
    <article className="revenue-experiment-card"><div className="revenue-card-heading"><div><strong>{experiment.name}</strong><small>{experiment.startDate} to {experiment.endDate} · minimum {experiment.minimumEnquiriesPerGroup} enquiries per group</small></div><StatusBadge value={experiment.status} /></div><p><strong>Hypothesis:</strong> {experiment.hypothesis}</p><dl className="definition-list"><div><dt>Baseline</dt><dd>{experiment.baselineDescription}</dd></div><div><dt>Comparison</dt><dd>{experiment.comparisonDescription}</dd></div><div><dt>Stopping rule</dt><dd>{experiment.stoppingRule}</dd></div><div><dt>Conclusion</dt><dd>{experiment.conclusion.replaceAll("_", " ")}</dd></div></dl><div className="form-two"><Field label="Baseline enquiries"><input type="number" min="0" value={baselineEnquiries} onChange={(event) => setBaselineEnquiries(Number(event.target.value))} /></Field><Field label="Comparison enquiries"><input type="number" min="0" value={comparisonEnquiries} onChange={(event) => setComparisonEnquiries(Number(event.target.value))} /></Field></div><div className="form-two"><Field label="Baseline completed sales"><input type="number" min="0" value={baselineSales} onChange={(event) => setBaselineSales(Number(event.target.value))} /></Field><Field label="Comparison completed sales"><input type="number" min="0" value={comparisonSales} onChange={(event) => setComparisonSales(Number(event.target.value))} /></Field></div><label className="permission-check"><input type="checkbox" checked={controlled} onChange={(event) => setControlled(event.target.checked)} /><span>The recorded comparison used the declared controlled allocation, equivalent measurement and stopping rule.</span></label><div className="form-two"><Field label="Proposed conclusion"><select value={conclusion} onChange={(event) => setConclusion(event.target.value as typeof conclusion)}><option value="inconclusive">Inconclusive</option><option value="supports_hypothesis">Supports this test’s hypothesis</option><option value="does_not_support_hypothesis">Does not support this test’s hypothesis</option></select></Field><Field label="Evidence note"><input required minLength={10} value={note} onChange={(event) => setNote(event.target.value)} /></Field></div><ActionButton variant="secondary" loading={evaluate.isPending} disabled={!canWrite} onClick={() => workspaceId && evaluate.mutate({ workspaceId, profileId, experimentId: experiment.id, baselineEnquiries, comparisonEnquiries, baselineSales, comparisonSales, controlledDesignConfirmed: controlled, proposedConclusion: conclusion, resultNote: note })}>Evaluate against stopping rule</ActionButton>{experiment.resultNote ? <p className="revenue-explanation">{experiment.resultNote}</p> : null}{evaluate.error ? <Notice tone="error" title="Experiment evaluation failed">{evaluate.error.message}</Notice> : null}</article>
  );
}

export function ExperimentFeedbackWorkspace({ data, start, end }: { data: RevenueData; start: string; end: string }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const refresh = useRevenueRefresh();
  const [name, setName] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [baseline, setBaseline] = useState("");
  const [comparison, setComparison] = useState("");
  const [startDate, setStartDate] = useState(start);
  const [endDate, setEndDate] = useState(end);
  const [stoppingRule, setStoppingRule] = useState("Stop after the declared minimum enquiries in each group without changing the rule after seeing results.");
  const [minimum, setMinimum] = useState(20);
  const [assessmentId, setAssessmentId] = useState("");
  const [provider, setProvider] = useState<"google_ads" | "meta_ads" | "tiktok_ads" | "linkedin_ads">("google_ads");
  const [conversionName, setConversionName] = useState("eligible_collected_sale");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [privacy, setPrivacy] = useState(false);
  const [notice, setNotice] = useState("");
  const create = trpc.revenue.createExperiment.useMutation({ onSuccess: async () => { await refresh(); setNotice("Experiment record created. No causal claim or external campaign was created."); setName(""); setHypothesis(""); setBaseline(""); setComparison(""); } });
  const prepare = trpc.revenue.prepareFeedback.useMutation({ onSuccess: async (result) => { await refresh(); setNotice(result.reused ? "The deduplicated feedback record was reused. No provider request was made." : "Privacy-reviewed payload prepared and blocked locally. No provider request or acceptance is claimed."); if (!result.reused) setIdempotencyKey(crypto.randomUUID()); } });
  const submitExperiment = (event: FormEvent) => { event.preventDefault(); if (workspaceId) create.mutate({ workspaceId, profileId: profile.id, name, hypothesis, baselineDescription: baseline, comparisonDescription: comparison, startDate, endDate, stoppingRule, minimumEnquiriesPerGroup: minimum }); };
  const submitFeedback = (event: FormEvent) => { event.preventDefault(); if (workspaceId && privacy) prepare.mutate({ workspaceId, profileId: profile.id, assessmentId: Number(assessmentId), provider, conversionName, idempotencyKey, privacyReviewConfirmed: true }); };
  const eligible = data.assessments.filter((assessment) => assessment.state === "eligible" && assessment.evidenceTier === "verified");
  const error = create.error ?? prepare.error;
  return (
    <div className="revenue-stack">
      <Notice title="Attribution is not incrementality">Experiments record a baseline, comparison and stopping rule. Inadequate volume or an uncontrolled design returns insufficient data. A completed test describes its own period and design; it never guarantees future uplift.</Notice>
      <div className="launch-tool-grid">
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Declare the design before the result</span><h2>Create an experiment record</h2></div><FlaskConical className="size-5" /></div><form className="form-stack" onSubmit={submitExperiment}><Field label="Experiment name"><input required value={name} onChange={(event) => setName(event.target.value)} placeholder="Service-specific landing page comparison" /></Field><Field label="Hypothesis"><textarea required minLength={10} rows={2} value={hypothesis} onChange={(event) => setHypothesis(event.target.value)} /></Field><div className="form-two"><Field label="Baseline / holdout"><textarea required minLength={5} rows={2} value={baseline} onChange={(event) => setBaseline(event.target.value)} /></Field><Field label="Comparison group"><textarea required minLength={5} rows={2} value={comparison} onChange={(event) => setComparison(event.target.value)} /></Field></div><div className="form-three"><Field label="Start"><input required type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></Field><Field label="End"><input required type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></Field><Field label="Minimum enquiries per group"><input required type="number" min="1" value={minimum} onChange={(event) => setMinimum(Number(event.target.value))} /></Field></div><Field label="Stopping rule"><textarea required minLength={10} rows={2} value={stoppingRule} onChange={(event) => setStoppingRule(event.target.value)} /></Field><ActionButton type="submit" loading={create.isPending} disabled={!canWrite}>Create experiment record</ActionButton></form></Panel>
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Preparation only · deduplicated</span><h2>Prepare provider conversion feedback</h2></div><ShieldCheck className="size-5" /></div><p>This release does not configure a provider conversion-delivery API. It stores a privacy-reviewed payload hash and an honest blocked state. No sent, accepted or modelled-conversion claim is made.</p><form className="form-stack" onSubmit={submitFeedback}><Field label="Verified eligible assessment"><select required value={assessmentId} onChange={(event) => setAssessmentId(event.target.value)}><option value="">Choose an assessment</option>{eligible.map((assessment) => <option key={assessment.id} value={assessment.id}>{assessment.saleReference} · {revenueMoney(assessment.eligibleMinor, assessment.currency)}</option>)}</select></Field><div className="form-two"><Field label="Provider"><select value={provider} onChange={(event) => setProvider(event.target.value as typeof provider)}><option value="google_ads">Google Ads</option><option value="meta_ads">Meta Ads</option><option value="tiktok_ads">TikTok Ads</option><option value="linkedin_ads">LinkedIn Ads</option></select></Field><Field label="Conversion name"><input required value={conversionName} onChange={(event) => setConversionName(event.target.value)} /></Field></div><Field label="Idempotency key"><input required minLength={16} value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} /></Field><label className="permission-check"><input required type="checkbox" checked={privacy} onChange={(event) => setPrivacy(event.target.checked)} /><span>I completed the provider’s privacy and consent review. Only the internal assessment ID, eligible value, currency and conversion name belong in this payload; no customer reference is added.</span></label><ActionButton type="submit" loading={prepare.isPending} disabled={!canWrite || !assessmentId || !privacy}>Prepare blocked feedback record</ActionButton></form></Panel>
      </div>
      {error ? <Notice tone="error" title="Test or feedback workflow failed">{error.message}</Notice> : null}{notice ? <Notice tone="success" title="Local record updated">{notice}</Notice> : null}
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">No raw customer identifiers in feedback</span><h2>Prepared conversion records</h2></div><span>{data.feedback.length} records · zero sent</span></div>{data.feedback.length ? <div className="market-ledger-list">{data.feedback.map((feedback) => <article key={feedback.id}><div><strong>{feedback.provider} · {feedback.conversionName}</strong><small>Assessment #{feedback.assessmentId} · SHA-256 {feedback.payloadHash.slice(0, 12)}…</small><p>{feedback.blockedReason}</p></div><div><StatusBadge value={feedback.status} /><small>No external call · no provider acceptance</small></div></article>)}</div> : <EmptyState title="No feedback prepared" description="Only a verified eligible assessment can prepare a deduplicated privacy-reviewed payload." />}</section>
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Small samples must remain uncertain</span><h2>Experiment and incrementality records</h2></div><span>{data.experiments.length} records</span></div>{data.experiments.length ? <div className="revenue-card-list">{data.experiments.map((experiment) => <ExperimentCard key={experiment.id} experiment={experiment} profileId={profile.id} />)}</div> : <EmptyState title="No experiments recorded" description="Define the baseline, comparison and stopping rule before interpreting a difference as incremental impact." />}</section>
    </div>
  );
}
