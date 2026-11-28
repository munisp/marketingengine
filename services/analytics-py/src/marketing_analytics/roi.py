"""Deterministic, Decimal-based return calculations shared by Ray and tests."""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal
from typing import Iterable, Mapping

ZERO = Decimal("0")
MetricRow = Mapping[str, object]


def decimal_value(value: object) -> Decimal:
    if value is None or value == "":
        return ZERO
    result = Decimal(str(value))
    if not result.is_finite() or result < 0:
        raise ValueError("Facts must contain finite, non-negative numbers")
    return result


def ratio(numerator: Decimal, denominator: Decimal) -> Decimal | None:
    return numerator / denominator if denominator > 0 else None


def summarize(rows: Iterable[MetricRow]) -> dict[str, Decimal | None]:
    rows = list(rows)
    totals = {
        key: sum((decimal_value(row.get(key, ZERO)) for row in rows), ZERO)
        for key in (
            "spend",
            "revenue",
            "ltv_revenue",
            "operating_cost",
            "impressions",
            "clicks",
            "conversions",
            "new_customers",
        )
    }
    spend = totals["spend"]
    revenue = totals["revenue"]
    operating_cost = totals["operating_cost"]
    net_contribution = revenue - spend - operating_cost
    return {
        **totals,
        "roas": ratio(revenue, spend),
        "ltv_roas": ratio(totals["ltv_revenue"], spend),
        "media_roi": ratio(revenue - spend, spend),
        "contribution": revenue - spend,
        "net_contribution": net_contribution,
        "all_in_roi": ratio(net_contribution, spend + operating_cost),
        "cpa": ratio(spend, totals["conversions"]),
        "ctr": ratio(totals["clicks"], totals["impressions"]),
        "cvr": ratio(totals["conversions"], totals["clicks"]),
    }


def workspace_daily(
    campaign_rows: Iterable[MetricRow],
    workspace_cost_rows: Iterable[MetricRow],
) -> list[dict[str, object]]:
    """Combine facts by date while keeping shared costs out of campaign slices."""

    by_date: dict[str, list[MetricRow]] = defaultdict(list)
    for row in campaign_rows:
        by_date[str(row["date"])].append(row)
    for row in workspace_cost_rows:
        if row.get("campaign_id") is not None:
            raise ValueError("Workspace cost input cannot have a campaign allocation")
        by_date[str(row["date"])].append({"operating_cost": row.get("amount", ZERO)})
    return [
        {"date": date, **summarize(rows)}
        for date, rows in sorted(by_date.items())
    ]


def serialize_metrics(row: Mapping[str, object]) -> dict[str, object]:
    """Convert Decimal values to JSON-safe strings without binary float rounding."""

    return {
        key: str(value) if isinstance(value, Decimal) else value
        for key, value in row.items()
    }
