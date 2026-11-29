import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, BadgeDollarSign, ClipboardCheck, FileText, FlaskConical, Handshake, ReceiptText, ShieldCheck, UsersRound } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { EmptyState, ErrorState, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { getDomainBlueprint, getMarketBlueprint, marketCatalog } from "@contracts/market-catalog";
import { revenuePracticeGuide } from "@contracts/revenue-assurance";
import { AgreementWorkspace, AssessmentWorkspace, EnquiryWorkspace, ExperimentFeedbackWorkspace, StatementWorkspace } from "@/components/product/revenue-workspaces";
import { revenueMoney, type RevenueData } from "@/lib/revenue-format";

type Tab = "overview" | "agreement" | "enquiries" | "assessments" | "statements" | "experiments";
const tabs: Array<{ id: Tab; label: string; icon: typeof Handshake }> = [
  { id: "overview", label: "Overview", icon: Handshake },
  { id: "agreement", label: "1. Terms & readiness", icon: ClipboardCheck },
  { id: "enquiries", label: "2. Enquiries", icon: UsersRound },
  { id: "assessments", label: "3. Assess sales", icon: ReceiptText },
  { id: "statements", label: "4. Statements", icon: FileText },
  { id: "experiments", label: "5. Tests & feedback", icon: FlaskConical },
];

function Overview({ data, setTab }: { data: RevenueData; setTab: (tab: Tab) => void }) {
  const accepted = data.agreements.find((row) => row.status === "accepted");
  const next = !accepted
    ? { tab: "agreement" as const, title: "Agree the revenue rules before acquisition", detail: "Set the success fee, new-customer rule, eligible channels, attribution window and adjustment terms." }
    : !data.readiness?.ready
      ? { tab: "agreement" as const, title: "Complete response, fulfilment and economics checks", detail: "Name a response owner, enter capacity and contribution assumptions, and confirm accurate recordkeeping." }
      : data.enquiries.length === 0
        ? { tab: "enquiries" as const, title: "Record the first permissioned customer enquiry", detail: "Use a stable internal customer reference and the actual source channel. Prepared links alone are not enquiries." }
        : data.assessments.length === 0
          ? { tab: "assessments" as const, title: "Assess a completed sale against the evidence chain", detail: "Record the sale and settlement in Market launchpad first, then link the won enquiry here." }
          : { tab: "statements" as const, title: "Review eligible fees and issue deliberately", detail: "Only verified eligible revenue after the refund window enters a statement. Corrections become explicit credit lines." };
  return (
    <div className="revenue-stack">
      <section className="revenue-promise">
        <div><span className="eyebrow">No upfront platform fee</span><h2>A percentage of eligible, platform-attributed revenue actually collected.</h2><p>Marketing Engine helps suitable small businesses organize measurable customer acquisition. Results vary. Customers, revenue, profit and uplift are never guaranteed.</p></div>
        <BadgeDollarSign className="size-9" aria-hidden="true" />
      </section>
      <button className="revenue-next" onClick={() => setTab(next.tab)}><span><small>Your next useful action</small><strong>{next.title}</strong><span>{next.detail}</span></span><ArrowRight className="size-5" /></button>
      <div className="metric-grid launchpad-metrics revenue-metrics">
        <div className="metric metric-emphasis"><span>Eligible collected revenue</span><strong>{revenueMoney(data.summary.eligibleRevenueMinor, data.summary.currency)}</strong><small>Current eligible assessments, after adjustments</small></div>
        <div className="metric"><span>Current success fees</span><strong>{revenueMoney(data.summary.currentSuccessFeesMinor, data.summary.currency)}</strong><small>Before statement history and disputes</small></div>
        <div className="metric"><span>Net issued fees</span><strong>{revenueMoney(data.summary.issuedFeesMinor, data.summary.currency)}</strong><small>Charges less issued credit lines</small></div>
      </div>
      <div className="revenue-flow" aria-label="Revenue evidence chain">
        {["Accepted agreement", "Permissioned enquiry", "Won opportunity", "Completed sale", "Collected payment", "Adjustments", "Statement"].map((step, index) => <div key={step}><span>{index + 1}</span><strong>{step}</strong></div>)}
      </div>
      <section className="revenue-practices"><div className="launch-section-heading"><div><span className="eyebrow">Industry practices encoded into the workflow</span><h2>Generate business without losing the evidence</h2></div><ShieldCheck className="size-5" /></div><div className="revenue-practice-grid">{revenuePracticeGuide.map((practice) => <article key={practice.title}><h3>{practice.title}</h3><p>{practice.detail}</p></article>)}</div></section>
      <div className="launch-two-column">
        <Panel><span className="eyebrow">Attribution</span><h2>Contractual credit</h2><p>Which sales meet the accepted agreement? This determines fees. It does not claim the sale would not otherwise have happened.</p><dl className="definition-list"><div><dt>Won enquiries</dt><dd>{data.summary.wonEnquiries}</dd></div><div><dt>Pending evidence</dt><dd>{data.summary.pendingAssessmentCount}</dd></div><div><dt>Ineligible sales</dt><dd>{data.summary.ineligibleCount}</dd></div><div><dt>Disputed items</dt><dd>{data.summary.disputedCount}</dd></div></dl></Panel>
        <Panel><span className="eyebrow">Incrementality</span><h2>A separate causal question</h2><p>Use a declared baseline, comparison and stopping rule. Low-volume tests return insufficient data rather than a confident uplift claim. Provider-modelled conversions are not collected revenue.</p><button className="text-action" onClick={() => setTab("experiments")}>Open experiments & feedback<ArrowRight className="size-4" /></button></Panel>
      </div>
      <Notice title="Media spend is not a platform success fee">The business pays advertising providers directly unless a separate agreement says otherwise. Saving a plan, preparing feedback or recording an enquiry creates no external campaign, provider delivery or customer.</Notice>
    </div>
  );
}

export default function Revenue() {
  const { workspaceId, canWrite, start, end } = useWorkspace();
  const [countryCode, setCountryCode] = useState("NG");
  const [domainId, setDomainId] = useState("plumbing");
  const [tab, setTab] = useState<Tab>("overview");
  const market = getMarketBlueprint(countryCode)!;
  const blueprint = getDomainBlueprint(countryCode, domainId)!;
  const query = trpc.revenue.list.useQuery({ workspaceId: workspaceId ?? 0, countryCode, domainId }, { enabled: workspaceId !== null, staleTime: 30_000, refetchOnWindowFocus: false, retry: false });
  const data = query.data;
  return (
    <div className="launchpad-page revenue-page">
      <PageTitle eyebrow="Evidence-based success fees" title="Revenue assurance" description="Turn enquiries, completed sales and collected payments into explainable success-fee statements—without confusing attribution, provider delivery and incrementality." actions={<Link className="button button-secondary" to="/launchpad">Open sales ledger<ArrowRight className="size-4" /></Link>} />
      <div className="launchpad-selector" aria-label="Revenue market selector">
        <label>Country<select value={countryCode} onChange={(event) => { const code = event.target.value; setCountryCode(code); setDomainId(getMarketBlueprint(code)!.domains[0]!.id); }}>{marketCatalog.map((item) => <option key={item.code} value={item.code}>{item.name} · {item.currency}</option>)}</select></label>
        <label>Business category<select value={domainId} onChange={(event) => setDomainId(event.target.value)}>{market.domains.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <div><span>Reporting ledger</span><strong>{blueprint.label}</strong><small>{market.currency} only · no FX conversion</small></div>
      </div>
      {query.isLoading ? <LoadingState label="Loading agreements and revenue evidence…" /> : query.error ? <ErrorState error={query.error} /> : data ? (
        <>
          {!data.profile ? <Panel><EmptyState title={`Activate ${blueprint.label} before revenue assurance`} description="The launchpad creates the market-specific sales and settlement ledger used here. No revenue or customer records exist until you add real evidence." action={<Link className="button button-primary" to="/launchpad">Activate in Market launchpad<ArrowRight className="size-4" /></Link>} /></Panel> : (
            <>
              <div className="revenue-status-line"><span><strong>{data.profile.businessName}</strong> · {data.profile.location}</span>{data.agreements.find((row) => row.status === "accepted") ? <StatusBadge value="accepted" /> : <StatusBadge value="draft" />}<span className={data.readiness?.ready ? "revenue-ready" : "revenue-not-ready"}>{data.readiness?.ready ? "Readiness passed" : "Readiness incomplete"}</span></div>
              <nav className="launch-stage-tabs revenue-tabs" aria-label="Revenue assurance workflow">{tabs.map(({ id, label, icon: Icon }) => <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)} aria-pressed={tab === id}><Icon className="size-4" />{label}</button>)}</nav>
              {!canWrite ? <Notice title="Read-only revenue view">Sign in with a workspace write role to change agreements, evidence, statements or experiments. The public demo contains no real tenant billing records.</Notice> : null}
              {tab === "overview" ? <Overview data={data} setTab={setTab} /> : null}
              {tab === "agreement" ? <AgreementWorkspace key={`agreement-${data.profile.id}`} data={data} /> : null}
              {tab === "enquiries" ? <EnquiryWorkspace key={`enquiries-${data.profile.id}`} data={data} today={end} /> : null}
              {tab === "assessments" ? <AssessmentWorkspace key={`assessments-${data.profile.id}`} data={data} today={end} /> : null}
              {tab === "statements" ? <StatementWorkspace key={`statements-${data.profile.id}`} data={data} start={start} end={end} /> : null}
              {tab === "experiments" ? <ExperimentFeedbackWorkspace key={`experiments-${data.profile.id}`} data={data} start={start} end={end} /> : null}
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
