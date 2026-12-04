import { Link } from "react-router";
import { ArrowRight, BookOpenCheck, DatabaseZap, ShieldCheck } from "lucide-react";
import { percentChange } from "@contracts/analytics";
import { useWorkspace } from "@/components/product/workspace-provider";
import { useOverview } from "@/hooks/use-overview";
import { AnalyticsControls } from "@/components/product/analytics-controls";
import { ChannelChart, PerformanceChart } from "@/components/product/charts";
import { Bar, DotField, EmptyState, ErrorState, LoadingState, Notice, PageTitle, Panel, StatusBadge, Localized } from "@/components/product/ui";
import { change, dateLabel, money, multiple, number, percent, titleCase } from "@/lib/format";

function Metric({ label, value, detail, emphasis = false }: { label: string; value: string; detail: string; emphasis?: boolean }) {
  return <div className={emphasis ? "metric metric-emphasis" : "metric"}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

export default function Overview() {
  const { workspace, workspaceId, start, end, days, setDays } = useWorkspace();
  const analytics = useOverview();
  const currency = workspace?.currency ?? "USD";
  const data = analytics.data;
  const exportCsv = () => {
    if (!data) return;
    const rows = [
      ["date", "spend", "warehouse_revenue", "ltv_revenue", "operating_cost", "net_contribution", "all_in_roi"],
      ...data.series.map((row) => [row.date, row.spend, row.revenue, row.ltvRevenue, row.operatingCost, row.netContribution, row.trueRoi ?? ""]),
    ];
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `marketing-engine-${start}-${end}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  if (analytics.isLoading) return <LoadingState />;
  if (analytics.error) return <ErrorState error={analytics.error} />;
  if (!data) return null;
  const totals = data.totals;
  const previous = data.previousTotals;
  const maxOwnerRevenue = Math.max(...data.owners.map((row) => row.revenue), 0);
  return (
    <div className="page-stack overview-page">
      <div className="overview-hero">
        <DotField />
        <PageTitle
          eyebrow="Executive growth ledger"
          title="Growth, reconciled."
          description={`${workspace?.name ?? "Workspace"} · ${dateLabel(start)} to ${dateLabel(end)} · Media, warehouse revenue and operating cost in one measurement contract.`}
          actions={<AnalyticsControls onExport={exportCsv} />}
        />
      </div>
      {data.hasSampleData ? <Notice title="Synthetic demonstration facts">Metrics below are seeded product examples, not live ad-platform results. Connect a source or import validated facts to measure your own returns.</Notice> : null}
      <section className="metric-grid" aria-label="Headline measurement">
        <Metric label="Sales" value={money(totals.revenue, currency, true)} detail={change(percentChange(totals.revenue, previous.revenue))} emphasis />
        <Metric label="Ad spend" value={money(totals.spend, currency, true)} detail={change(percentChange(totals.spend, previous.spend))} />
        <Metric label="Left after all costs" value={money(totals.netContribution, currency, true)} detail={`after ${money(totals.operatingCost, currency, true)} running costs`} />
        <Metric label="Return on all costs" value={percent(totals.trueRoi)} detail={`${multiple(totals.roas)} back for each 1 spent on ads`} />
        <Metric label="Lifetime sales per ad spend" value={multiple(totals.ltvRoas)} detail={`${number(totals.newCustomers)} new customers`} />
        <Metric label="Cost per new customer" value={totals.cpa === null ? "—" : money(totals.cpa, currency)} detail={`${percent(totals.cvr)} of clicks became customers`} />
      </section>
      <div className="overview-primary-grid">
        <Panel className="performance-panel">
          <div className="panel-heading"><div><span className="eyebrow">Daily fact pattern</span><h2>Revenue against total input</h2></div><div className="chart-legend"><span className="legend-cyan">Revenue</span><span className="legend-orange">Spend</span><span className="legend-violet">Operating</span></div></div>
          {data.series.length ? <PerformanceChart data={data.series} currency={currency} /> : <EmptyState title="No facts in this period" description="Choose a wider period or import daily performance and revenue." />}
          <div className="panel-footnote"><DatabaseZap className="size-4" />Only dates with measured facts appear. Missing days are not fabricated as zero.</div>
        </Panel>
        <Panel className="channel-panel">
          <div className="panel-heading"><div><span className="eyebrow">Channel mix</span><h2>Attributed revenue</h2></div></div>
          {data.channels.length ? <><ChannelChart data={data.channels} currency={currency} /><div className="channel-list">{data.channels.map((row) => <div key={row.channel}><span>{titleCase(row.channel)}</span><strong>{money(row.revenue, currency, true)}</strong><small>{multiple(row.roas)} ROAS</small></div>)}</div></> : <EmptyState title="No channel facts" description="Revenue by channel appears after ingestion." />}
        </Panel>
      </div>
      <div className="overview-secondary-grid">
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Accountability</span><h2>Returns by campaign owner</h2></div><Link to="/owners" className="text-link">All owners<ArrowRight className="size-4" /></Link></div>
          <div className="table-scroll"><table><thead><tr><th>Owner</th><th>Revenue</th><th>Net contribution</th><th>All-in ROI</th></tr></thead><tbody>{data.owners.slice(0, 5).map((row) => <tr key={row.owner.id}><td><div className="person-cell"><span className="avatar">{(row.owner.name ?? "U").slice(0, 1)}</span><div><strong>{row.owner.name}</strong><small>{titleCase(row.owner.role)}</small></div></div><Bar value={row.revenue} max={maxOwnerRevenue} /></td><td>{money(row.revenue, currency)}</td><td className={row.netContribution < 0 ? "negative" : "positive"}>{money(row.netContribution, currency)}</td><td>{percent(row.trueRoi)}</td></tr>)}</tbody></table></div>
        </Panel>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Aggregate geography</span><h2>Regional contribution</h2></div><Link to="/geography" className="text-link">Explore<ArrowRight className="size-4" /></Link></div>
          <div className="geo-list">{data.geography.slice(0, 5).map((row) => <div key={`${row.countryCode}-${row.regionCode}`}><div><strong>{row.countryCode} · {row.regionCode}</strong><span>{money(row.netContribution, currency)}</span></div><Bar value={row.netContribution} max={Math.max(...data.geography.map((item) => Math.abs(item.netContribution)), 1)} tone={row.netContribution >= 0 ? "green" : "muted"} /><small>{money(row.revenue, currency)} revenue · {multiple(row.roas)} ROAS</small></div>)}</div>
          {data.geography.length === 0 ? <EmptyState title="No regional facts" description="Sedona-ready coarse geography appears here after spatial aggregation." /> : null}
        </Panel>
      </div>
      <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Campaigns</span><h2>Where return is created</h2></div><Link to="/campaigns" className="text-link">Manage campaigns<ArrowRight className="size-4" /></Link></div>
        <div className="table-scroll"><table><thead><tr><th>Campaign</th><th>Status</th><th>Spend</th><th>Revenue</th><th>ROAS</th><th>Net contribution</th><th>All-in ROI</th></tr></thead><tbody>{data.campaigns.map((row) => <tr key={row.campaign.id}><td><strong>{row.campaign.name}</strong><small>{titleCase(row.campaign.channel)}</small></td><td><StatusBadge value={row.campaign.status} /></td><td>{money(row.spend, currency)}</td><td>{money(row.revenue, currency)}</td><td>{multiple(row.roas)}</td><td className={row.netContribution < 0 ? "negative" : "positive"}>{money(row.netContribution, currency)}</td><td>{percent(row.trueRoi)}</td></tr>)}</tbody></table></div>
      </Panel>
      <section className="measurement-contract">
        <div><BookOpenCheck className="size-5" /><span className="eyebrow">Measurement contract</span><h2>Returns without the ROAS illusion.</h2></div>
        <dl><div><dt>Media ROI</dt><dd>(revenue − spend) ÷ spend</dd></div><div><dt>Net contribution</dt><dd>revenue − spend − operating cost</dd></div><div><dt>All-in ROI</dt><dd>net contribution ÷ (spend + operating cost)</dd></div></dl>
        <div className="freshness"><ShieldCheck className="size-5" /><strong>Latest fact: {dateLabel(data.latestDataDate)}</strong><span>{number(data.performanceRows)} delivery rows · {number(data.revenueRows)} revenue rows · {number(data.costRows)} cost rows</span><button className="text-link" onClick={() => setDays(days === 90 ? 30 : 90)}><Localized text={days === 90 ? "Use 30-day view" : "See last 90 days"} /><ArrowRight className="size-4" /></button></div>
      </section>
      <span className="sr-only">Workspace identifier {workspaceId}</span>
    </div>
  );
}
