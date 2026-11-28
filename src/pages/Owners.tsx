import { ContributionChart } from "@/components/product/charts";
import { AnalyticsControls } from "@/components/product/analytics-controls";
import { EmptyState, ErrorState, LoadingState, Notice, PageTitle, Panel } from "@/components/product/ui";
import { useWorkspace } from "@/components/product/workspace-provider";
import { useOverview } from "@/hooks/use-overview";
import { money, multiple, number, percent, titleCase } from "@/lib/format";

export default function Owners() {
  const { workspace } = useWorkspace();
  const query = useOverview();
  const currency = workspace?.currency ?? "USD";
  if (query.isLoading) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} />;
  const data = query.data;
  if (!data) return null;
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Per-user return measurement" title="Every owner has a ledger." description="Campaign ownership connects media delivery, attributed customer revenue and allocated operating costs to accountable workspace members." actions={<AnalyticsControls showFilters={false} />} />
      {data.hasSampleData ? <Notice title="Demonstration ownership data">Names and returns on this page are synthetic. They illustrate the per-owner model and are not employee performance assessments.</Notice> : null}
      <div className="owner-summary-grid">
        <Panel><div className="panel-heading"><div><span className="eyebrow">Net contribution</span><h2>Owner comparison</h2></div></div>{data.owners.length ? <ContributionChart data={data.owners.map((row) => ({ name: row.owner.name ?? "Unassigned", netContribution: row.netContribution }))} currency={currency} /> : <EmptyState title="No owner facts" description="Assign campaign owners and import facts to begin." />}</Panel>
        <Panel className="definition-panel"><span className="eyebrow">Attribution discipline</span><h2>One owner, shared definitions.</h2><p>Owner-level return uses the campaign owner stored on each normalized fact. Changing an owner does not silently rewrite historical accountability.</p><dl><div><dt>Revenue</dt><dd>Warehouse-attributed revenue × attribution weight</dd></div><div><dt>Operating cost</dt><dd>AI, media, creator, payment and allocated infrastructure</dd></div><div><dt>Zero denominators</dt><dd>Ratios remain undefined, never misleading zeros</dd></div></dl></Panel>
      </div>
      <Panel><div className="panel-heading"><div><span className="eyebrow">Owner ledger</span><h2>Full-funnel accountability</h2></div></div><div className="table-scroll"><table><thead><tr><th>Owner</th><th>Role</th><th>Spend</th><th>Revenue</th><th>LTV revenue</th><th>Operating cost</th><th>Net contribution</th><th>ROAS</th><th>All-in ROI</th><th>Customers</th></tr></thead><tbody>{data.owners.map((row) => <tr key={row.owner.id}><td><strong>{row.owner.name}</strong><small>{row.owner.email ?? "No email"}</small></td><td>{titleCase(row.owner.role)}</td><td>{money(row.spend, currency)}</td><td>{money(row.revenue, currency)}</td><td>{money(row.ltvRevenue, currency)}</td><td>{money(row.operatingCost, currency)}</td><td className={row.netContribution >= 0 ? "positive" : "negative"}>{money(row.netContribution, currency)}</td><td>{multiple(row.roas)}</td><td>{percent(row.trueRoi)}</td><td>{number(row.newCustomers)}</td></tr>)}</tbody></table></div>{data.owners.length === 0 ? <EmptyState title="No returns in this period" description="Choose another period or add campaign owner facts." /> : null}</Panel>
    </div>
  );
}
