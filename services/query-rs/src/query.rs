use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

pub const MAX_ROWS: usize = 10_000;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Table {
    PerformanceDaily,
    RevenueEvents,
    CostEvents,
    GeoMetrics,
}

impl Table {
    pub fn name(self) -> &'static str {
        match self {
            Self::PerformanceDaily => "performance_daily",
            Self::RevenueEvents => "revenue_events",
            Self::CostEvents => "cost_events",
            Self::GeoMetrics => "geo_metrics",
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Dimension {
    Date,
    CampaignId,
    OwnerId,
    Channel,
    CountryCode,
    RegionCode,
    Source,
}

impl Dimension {
    fn column(self) -> &'static str {
        match self {
            Self::Date => "date",
            Self::CampaignId => "campaign_id",
            Self::OwnerId => "owner_id",
            Self::Channel => "channel",
            Self::CountryCode => "country_code",
            Self::RegionCode => "region_code",
            Self::Source => "source",
        }
    }

    fn allowed_in(self, table: Table) -> bool {
        match self {
            Self::Channel => matches!(
                table,
                Table::PerformanceDaily | Table::RevenueEvents | Table::CostEvents
            ),
            Self::CountryCode | Self::RegionCode => table == Table::GeoMetrics,
            _ => true,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Measure {
    Spend,
    Revenue,
    LtvRevenue,
    OperatingCost,
    Impressions,
    Clicks,
    Conversions,
    NewCustomers,
}

impl Measure {
    fn column(self) -> &'static str {
        match self {
            Self::Spend => "spend",
            Self::Revenue => "revenue",
            Self::LtvRevenue => "ltv_revenue",
            Self::OperatingCost => "operating_cost",
            Self::Impressions => "impressions",
            Self::Clicks => "clicks",
            Self::Conversions => "conversions",
            Self::NewCustomers => "new_customers",
        }
    }

    fn allowed_in(self, table: Table) -> bool {
        match table {
            Table::PerformanceDaily => matches!(
                self,
                Self::Spend | Self::Impressions | Self::Clicks | Self::Conversions
            ),
            Table::RevenueEvents => {
                matches!(self, Self::Revenue | Self::LtvRevenue | Self::NewCustomers)
            }
            Table::CostEvents => self == Self::OperatingCost,
            Table::GeoMetrics => matches!(
                self,
                Self::Spend | Self::Revenue | Self::Clicks | Self::Conversions
            ),
        }
    }

    fn physical_column(self, table: Table) -> &'static str {
        if table == Table::CostEvents && self == Self::OperatingCost {
            "amount"
        } else {
            self.column()
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct QueryRequest {
    pub workspace_id: String,
    pub table: Table,
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub dimensions: Vec<Dimension>,
    pub measures: Vec<Measure>,
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_limit() -> usize {
    1_000
}

fn validate_workspace(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 80
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(
            "workspace_id must contain only letters, numbers, hyphens and underscores".into(),
        );
    }
    Ok(())
}

fn validate_date(value: &str) -> Result<(), String> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map(|_| ())
        .map_err(|_| format!("invalid calendar date: {value}"))
}

/// Builds SQL exclusively from allowlisted enums and validated values. Callers
/// cannot supply SQL, expressions, table names or raw column names.
pub fn build_query(request: &QueryRequest) -> Result<String, String> {
    validate_workspace(&request.workspace_id)?;
    validate_date(&request.start)?;
    validate_date(&request.end)?;
    if request.start > request.end {
        return Err("start must be on or before end".into());
    }
    if request.measures.is_empty() || request.measures.len() > 8 {
        return Err("between one and eight measures are required".into());
    }
    if request.dimensions.len() > 7 || request.limit == 0 || request.limit > MAX_ROWS {
        return Err(format!("limit must be between 1 and {MAX_ROWS}"));
    }
    if let Some(dimension) = request
        .dimensions
        .iter()
        .find(|item| !item.allowed_in(request.table))
    {
        return Err(format!(
            "dimension {dimension:?} is not available for {}",
            request.table.name()
        ));
    }
    if let Some(measure) = request
        .measures
        .iter()
        .find(|item| !item.allowed_in(request.table))
    {
        return Err(format!(
            "measure {measure:?} is not available for {}",
            request.table.name()
        ));
    }

    let mut selected = request
        .dimensions
        .iter()
        .map(|item| item.column().to_string())
        .collect::<Vec<_>>();
    selected.extend(request.measures.iter().map(|item| {
        format!(
            "SUM({}) AS {}",
            item.physical_column(request.table),
            item.column()
        )
    }));
    let group_by = if request.dimensions.is_empty() {
        String::new()
    } else {
        format!(
            " GROUP BY {}",
            request
                .dimensions
                .iter()
                .map(|item| item.column())
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    Ok(format!(
        "SELECT {} FROM {} WHERE workspace_id = '{}' AND date >= '{}' AND date <= '{}'{} ORDER BY 1 DESC LIMIT {}",
        selected.join(", "),
        request.table.name(),
        request.workspace_id,
        request.start,
        request.end,
        group_by,
        request.limit
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> QueryRequest {
        QueryRequest {
            workspace_id: "tenant-a".into(),
            table: Table::PerformanceDaily,
            start: "2026-11-01".into(),
            end: "2026-11-30".into(),
            dimensions: vec![Dimension::Date, Dimension::CampaignId],
            measures: vec![Measure::Spend, Measure::Conversions],
            limit: 500,
        }
    }

    #[test]
    fn generates_grouped_tenant_scoped_query() {
        let sql = build_query(&request()).unwrap();
        assert!(sql.contains("FROM performance_daily"));
        assert!(sql.contains("workspace_id = 'tenant-a'"));
        assert!(sql.contains("GROUP BY date, campaign_id"));
        assert!(sql.contains("SUM(spend) AS spend"));
        assert!(sql.ends_with("LIMIT 500"));
    }

    #[test]
    fn rejects_tenant_injection_and_rollover_dates() {
        let mut input = request();
        input.workspace_id = "tenant-a' OR '1'='1".into();
        assert!(build_query(&input).is_err());
        let mut input = request();
        input.start = "2026-02-29".into();
        assert!(build_query(&input).is_err());
    }

    #[test]
    fn rejects_cross_table_columns_and_unbounded_results() {
        let mut input = request();
        input.dimensions.push(Dimension::CountryCode);
        assert!(build_query(&input).is_err());
        let mut input = request();
        input.limit = MAX_ROWS + 1;
        assert!(build_query(&input).is_err());
    }

    #[test]
    fn maps_operating_cost_to_physical_amount() {
        let mut input = request();
        input.table = Table::CostEvents;
        input.dimensions.clear();
        input.measures = vec![Measure::OperatingCost];
        let sql = build_query(&input).unwrap();
        assert!(sql.contains("SUM(amount) AS operating_cost"));
    }
}
