from decimal import Decimal

from marketing_analytics.ray_roi import accumulate, metric_rows
from marketing_analytics.roi import summarize, workspace_daily


def test_all_in_roi_includes_operating_cost_and_zero_denominators():
    metrics = summarize([{
        "spend": "100", "revenue": "300", "ltv_revenue": "360",
        "operating_cost": "50", "impressions": 1000, "clicks": 100,
        "conversions": 10, "new_customers": 4,
    }])
    assert metrics["roas"] == Decimal(3)
    assert metrics["net_contribution"] == Decimal(150)
    assert metrics["all_in_roi"] == Decimal(1)
    assert summarize([])["roas"] is None
    assert summarize([])["all_in_roi"] is None


def test_summarize_accepts_a_single_use_iterable():
    rows = ({"spend": amount, "revenue": "10"} for amount in ("1", "2"))
    assert summarize(rows)["spend"] == Decimal(3)


def test_workspace_costs_do_not_require_campaign_allocation():
    rows = workspace_daily(
        [{"date": "2026-11-10", "spend": 100, "revenue": 300, "operating_cost": 20}],
        [{"date": "2026-11-10", "campaign_id": None, "amount": 30}],
    )
    assert rows[0]["operating_cost"] == Decimal(50)
    assert rows[0]["all_in_roi"] == Decimal(1)


def test_ray_counts_assigned_and_shared_cost_once_and_preserves_zero_weight():
    facts = [
        {"fact_type": "performance", "workspace_id": 7, "fact_date": "2026-11-10", "spend": 100},
        {"fact_type": "revenue", "workspace_id": 7, "fact_date": "2026-11-10", "revenue": 300, "attribution_weight": 1},
        {"fact_type": "revenue", "workspace_id": 7, "fact_date": "2026-11-10", "revenue": 900, "attribution_weight": 0},
        {"fact_type": "cost", "workspace_id": 7, "fact_date": "2026-11-10", "campaign_id": 1, "amount": 20},
        {"fact_type": "cost", "workspace_id": 7, "fact_date": "2026-11-10", "campaign_id": None, "amount": 30},
    ]
    partition = accumulate(facts)
    result = metric_rows([partition])[0]
    assert result["revenue"] == "300"
    assert result["operating_cost"] == "50"
    assert result["net_contribution"] == "150"
    assert result["all_in_roi"] == "1"
