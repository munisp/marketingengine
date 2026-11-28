from datetime import date, datetime, timezone

from marketing_analytics.kubecost import parse_allocations, previous_utc_window


PAYLOAD = {
    "data": [{
        "analytics/42": {
            "totalCost": 12.345,
            "properties": {"labels": {"workspace_id": "42"}},
        },
        "shared/__unallocated__": {
            "totalCost": 7,
            "properties": {"labels": {}},
        },
        "legacy/99": {"totalCost": 2, "properties": {}},
        "idle/unknown": {"totalCost": 0, "properties": {}},
    }]
}


def test_kubecost_allocations_are_deterministic_and_quarantine_unknowns():
    rows = parse_allocations(PAYLOAD, date(2026, 11, 27))
    assert [(row.workspace_id, str(row.amount)) for row in rows] == [
        (None, "7.00"), (42, "12.35"), (99, "2.00"),
    ]
    assert rows[1].external_event_id == parse_allocations(PAYLOAD, date(2026, 11, 27))[1].external_event_id
    assert len({row.external_event_id for row in rows}) == 3


def test_previous_window_is_a_complete_utc_day():
    cost_date, window = previous_utc_window(datetime(2026, 11, 28, 23, 50, tzinfo=timezone.utc))
    assert cost_date.isoformat() == "2026-11-27"
    assert window == "2026-11-27T00:00:00Z,2026-11-28T00:00:00Z"


def test_invalid_kubecost_cost_is_rejected():
    invalid = {"data": [{"shared/1": {"totalCost": -1}}]}
    try:
        parse_allocations(invalid, date(2026, 11, 27))
    except ValueError as error:
        assert "totalCost" in str(error)
    else:
        raise AssertionError("Negative Kubecost allocation was accepted")
