CREATE DATABASE IF NOT EXISTS marketing;

CREATE TABLE IF NOT EXISTS marketing.campaign_daily (
  workspace_id UInt64,
  campaign_id UInt64,
  owner_id UInt64,
  fact_date Date,
  spend Decimal(18, 2),
  platform_revenue Decimal(18, 2),
  revenue Decimal(18, 2),
  ltv_revenue Decimal(18, 2),
  operating_cost Decimal(18, 2),
  impressions UInt64,
  clicks UInt64,
  conversions Decimal(18, 4),
  new_customers UInt64,
  roas Nullable(Float64),
  ltv_roas Nullable(Float64),
  media_roi Nullable(Float64),
  net_contribution Decimal(18, 2),
  all_in_roi Nullable(Float64),
  updated_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
PARTITION BY (workspace_id, toYYYYMM(fact_date))
ORDER BY (workspace_id, campaign_id, owner_id, fact_date);

CREATE TABLE IF NOT EXISTS marketing.workspace_daily (
  workspace_id UInt64,
  fact_date Date,
  spend Decimal(18, 2),
  platform_revenue Decimal(18, 2),
  revenue Decimal(18, 2),
  ltv_revenue Decimal(18, 2),
  operating_cost Decimal(18, 2),
  impressions UInt64,
  clicks UInt64,
  conversions Decimal(18, 4),
  new_customers UInt64,
  roas Nullable(Float64),
  ltv_roas Nullable(Float64),
  media_roi Nullable(Float64),
  net_contribution Decimal(18, 2),
  all_in_roi Nullable(Float64),
  updated_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
PARTITION BY (workspace_id, toYYYYMM(fact_date))
ORDER BY (workspace_id, fact_date);
