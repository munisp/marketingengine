import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator

SCHEMA_PATH = Path(__file__).parents[3] / "deploy" / "events" / "marketing-facts-v1.schema.json"
SCHEMA = json.loads(SCHEMA_PATH.read_text())
VALIDATOR = Draft202012Validator(SCHEMA)


def fact(fact_type="performance", **changes):
    value = {
        "event_id": "01JTESTEVENT0001",
        "event_time": "2026-11-27T12:00:00Z",
        "fact_type": fact_type,
        "workspace_id": 42,
        "fact_date": "2026-11-27",
        "source": "warehouse",
        "campaign_id": 7,
        "spend": 10,
        "platform_revenue": 20,
        "impressions": 100,
        "clicks": 5,
        "conversions": 1,
    }
    value.update(changes)
    return value


def test_event_contract_accepts_performance_and_workspace_cost():
    VALIDATOR.validate(fact())
    VALIDATOR.validate(fact(
        fact_type="cost", campaign_id=None, external_event_id="kubecost_12345678",
        category="infrastructure", provider="kubecost", amount=3.5,
    ))


def test_event_contract_rejects_unknown_fields_and_invalid_cost():
    with pytest.raises(Exception):
        VALIDATOR.validate(fact(latitude=6.5244))
    with pytest.raises(Exception):
        VALIDATOR.validate(fact(fact_type="cost", amount=-1))


def test_geo_contract_has_no_precise_tracking_fields():
    geo = fact(
        fact_type="geo", country_code="NG", region_code="LA", revenue=20,
        customer_key=None,
    )
    VALIDATOR.validate(geo)
    with pytest.raises(Exception):
        VALIDATOR.validate({**geo, "customer_key": "person@example.com"})
