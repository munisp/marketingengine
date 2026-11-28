import { AnalyticsControls } from "@/components/product/analytics-controls";
import { ContributionChart } from "@/components/product/charts";
import { Bar, EmptyState, ErrorState, LoadingState, Notice, PageTitle, Panel } from "@/components/product/ui";
import { useWorkspace } from "@/components/product/workspace-provider";
import { useOverview } from "@/hooks/use-overview";
import { money, multiple, percent } from "@/lib/format";

export default function Geography() {
  const { workspace } = useWorkspace();
  const query = useOverview();
  const currency = workspace?.currency ?? "USD";
  if (query.isLoading) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} />;
  const data = query.data;
  if (!data) return null;
  const maxRevenue = Math.max(...data.geography.map((row) => row.revenue), 1);
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Sedona-ready spatial intelligence" title="Geography, without surveillance." description="Coarse campaign and revenue regions reveal where contribution is created. The model does not require precise individual location tracking." actions={<AnalyticsControls showFilters={false} />} />
      <Notice title="Privacy boundary">Country and region aggregates are the default. Optional coarse H3 identifiers belong to campaign clusters—not people, devices or exact customer locations.</Notice>
      <div className="geo-page-grid">
        <Panel><div className="panel-heading"><div><span className="eyebrow">Spatial contribution</span><h2>Net return by region</h2></div></div>{data.geography.length ? <ContributionChart data={data.geography.map((row) => ({ name: `${row.countryCode} · ${row.regionCode}`, netContribution: row.netContribution }))} currency={currency} /> : <EmptyState title="No spatial facts" description="Run an aggregate spatial join or import regional campaign facts." />}</Panel>
        <Panel><div className="panel-heading"><div><span className="eyebrow">Revenue distribution</span><h2>Regional weight</h2></div></div><div className="geo-list geo-list-large">{data.geography.map((row) => <div key={`${row.countryCode}-${row.regionCode}`}><div><strong>{row.countryCode} · {row.regionCode}</strong><span>{percent(row.revenueShare)}</span></div><Bar value={row.revenue} max={maxRevenue} /><small>{money(row.revenue, currency)} warehouse revenue</small></div>)}</div></Panel>
      </div>
      <Panel><div className="panel-heading"><div><span className="eyebrow">Regional fact table</span><h2>Delivery and revenue geography</h2></div></div><div className="table-scroll"><table><thead><tr><th>Country</th><th>Region</th><th>Spend</th><th>Revenue</th><th>Clicks</th><th>Conversions</th><th>ROAS</th><th>Net contribution</th><th>All-in ROI</th></tr></thead><tbody>{data.geography.map((row) => <tr key={`${row.countryCode}-${row.regionCode}`}><td><strong>{row.countryCode}</strong></td><td>{row.regionCode}</td><td>{money(row.spend, currency)}</td><td>{money(row.revenue, currency)}</td><td>{row.clicks.toLocaleString()}</td><td>{row.conversions.toFixed(1)}</td><td>{multiple(row.roas)}</td><td className={row.netContribution >= 0 ? "positive" : "negative"}>{money(row.netContribution, currency)}</td><td>{percent(row.trueRoi)}</td></tr>)}</tbody></table></div></Panel>
      <section className="architecture-strip"><div><strong>Aggregate campaign events</strong><span>Kafka-normalized facts</span></div><div><strong>Apache Sedona</strong><span>Spatial joins and H3 clusters</span></div><div><strong>Delta + Parquet</strong><span>Durable regional fact tables</span></div><div><strong>ClickHouse</strong><span>Fast tenant-scoped serving</span></div></section>
    </div>
  );
}
