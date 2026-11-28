import { Link, useParams } from "react-router";
import { ArrowLeft } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { PerformanceChart } from "@/components/product/charts";
import { EmptyState, ErrorState, LoadingState, Notice } from "@/components/product/ui";
import { dateLabel, money, multiple, percent } from "@/lib/format";

export default function Embed() {
  const { token = "" } = useParams();
  const query = trpc.data.embed.useQuery({ token }, { enabled: token.length === 32, retry: false });
  if (query.isLoading) return <div className="embed-page"><LoadingState label="Loading published dashboard…" /></div>;
  if (query.error) return <div className="embed-page"><ErrorState error={query.error} /><Link to="/" className="text-link"><ArrowLeft className="size-4" />Marketing Engine</Link></div>;
  if (!query.data) return null;
  const { dashboard, workspace, analytics } = query.data;
  const totals = analytics.totals;
  return (
    <div className="embed-page">
      <header className="embed-header"><div><Link to="/" className="brand"><span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span><span>MARKETING ENGINE</span></Link><span className="eyebrow">Published read-only dashboard</span><h1>{dashboard.title}</h1><p>{dashboard.description}</p></div><div className="embed-meta"><strong>{workspace.name}</strong><span>{dateLabel(analytics.range.start)} — {dateLabel(analytics.range.end)}</span><span>Latest fact: {dateLabel(analytics.latestDataDate)}</span></div></header>
      {analytics.hasSampleData ? <Notice title="Synthetic demonstration facts">This published board contains seeded examples, not live customer performance.</Notice> : null}
      <section className="metric-grid embed-metrics"><div className="metric metric-emphasis"><span>Warehouse revenue</span><strong>{money(totals.revenue, workspace.currency, true)}</strong><small>{multiple(totals.roas)} ROAS</small></div><div className="metric"><span>Media spend</span><strong>{money(totals.spend, workspace.currency, true)}</strong><small>{totals.conversions.toFixed(1)} conversions</small></div><div className="metric"><span>Net contribution</span><strong>{money(totals.netContribution, workspace.currency, true)}</strong><small>{money(totals.operatingCost, workspace.currency, true)} operating cost</small></div><div className="metric"><span>All-in ROI</span><strong>{percent(totals.trueRoi)}</strong><small>After media and operating cost</small></div></section>
      <section className="panel"><div className="panel-heading"><div><span className="eyebrow">Measured daily facts</span><h2>Revenue against total input</h2></div></div>{analytics.series.length ? <PerformanceChart data={analytics.series} currency={workspace.currency} /> : <EmptyState title="No facts in this period" description="The configured dashboard period contains no measured rows." />}</section>
      <section className="panel"><div className="panel-heading"><div><span className="eyebrow">Campaign ledger</span><h2>Return by campaign</h2></div></div><div className="table-scroll"><table><thead><tr><th>Campaign</th><th>Spend</th><th>Revenue</th><th>ROAS</th><th>Net contribution</th><th>All-in ROI</th></tr></thead><tbody>{analytics.campaigns.map((row) => <tr key={row.campaign.id}><td><strong>{row.campaign.name}</strong><small>{row.campaign.channel}</small></td><td>{money(row.spend, workspace.currency)}</td><td>{money(row.revenue, workspace.currency)}</td><td>{multiple(row.roas)}</td><td>{money(row.netContribution, workspace.currency)}</td><td>{percent(row.trueRoi)}</td></tr>)}</tbody></table></div></section>
      <footer className="app-footer"><span>Structured query · no arbitrary SQL · read-only token</span><Link to="/">Marketing Engine</Link></footer>
    </div>
  );
}
