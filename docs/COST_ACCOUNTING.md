# ROI and cost accounting

## Objective

Measure return for each workspace and accountable owner without hiding operating cost or inventing allocation. Media ROAS alone is not platform ROI.

## Fact separation

- **Spend** comes from daily advertising performance.
- **Revenue** comes from attributed revenue events, not assumed to equal platform-reported revenue.
- **LTV revenue** is stored separately from same-day revenue.
- **Operating cost** includes AI tooling, generated media, creators, payments, and allocated infrastructure.
- **Shared infrastructure** has `campaign_id = NULL` and `owner_id = NULL` in production PostgreSQL.

A shared cost cannot have an owner without a campaign. This is enforced by a database check constraint as well as application logic.

## Metrics

For a selected inclusive UTC period:

- `ROAS = revenue / spend`
- `LTV ROAS = ltvRevenue / spend`
- `Media ROI = (revenue - spend) / spend`
- `Contribution = revenue - spend`
- `Net contribution = revenue - spend - operatingCost`
- `All-in ROI = (revenue - spend - operatingCost) / (spend + operatingCost)`
- `CPA = spend / conversions`
- `CTR = clicks / impressions`
- `CVR = conversions / clicks`

Ratios return `null` when their denominator is zero. They must not return infinity, NaN, or a misleading zero.

Example: revenue 3,000, spend 1,000, and operating cost 400 produce ROAS 3.0, media ROI 2.0, contribution 2,000, net contribution 1,600, and all-in ROI approximately 1.142857.

## Workspace, campaign, owner, channel, and region

Campaign-assigned costs enter campaign facts and can roll up to owners and channels. Null-campaign/shared costs enter workspace/date totals only.

Therefore:

- Workspace net contribution includes shared costs.
- Campaign, owner, channel, and regional operating costs include assigned costs only.
- Shared costs are not divided equally, proportional to revenue, or allocated by guesswork.
- Workspace rows are still produced for cost-only workspaces and cost-only dates.
- Campaign/owner/channel filters exclude shared workspace costs rather than leaking them into a filtered total.

Regional `revenueShare` uses total geographic revenue for the selected tenant scope. Precise user location is not an ROI input.

## Kubecost

The Temporal worker reads one-day UTC allocation windows. Accepted workspace labels are `workspace_id` and `marketingengine.io/workspace-id`. A numeric final aggregation-name segment is supported for legacy aggregation names.

Unknown labels and `__unallocated__` buckets are quarantined in `unallocated_cost_events`. Only the allocator context can write or read that table through RLS. Operators can resolve a quarantined row deliberately; the system never silently assigns it.

Amounts use Decimal arithmetic and round half up to two decimal places at persistence boundaries. External event IDs are deterministic so retries do not duplicate costs.

## Time windows

Selected start and end dates are inclusive UTC dates. The previous period has the same number of days and immediately precedes the selected start. Strict ISO parsing rejects rollover dates such as `2026-02-30`.

Current and previous periods independently receive only their matching shared-cost dates. Time series include dates with measured facts; the system does not fabricate zero-filled performance for unmeasured dates.

## Attribution

Last-click, first-click, and linear models are supported. Attribution weights remain in the range 0–1. A zero weight is meaningful and is not replaced with one. LTV remains a campaign revenue-fact property; it is not read from a nonexistent geographic LTV field.
