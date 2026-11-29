from __future__ import annotations

import inspect
from pathlib import Path
from unittest.mock import patch

import pytest

from marketing_analytics import create_schedules, temporal_worker
from marketing_analytics.temporal_workflows import MarketingActivities, SeoScheduledAuditsWorkflow


class FakeResponse:
    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return {"status": "completed", "claimed": 2, "outcomes": []}


class FakeClient:
    captured: dict = {}

    def __init__(self, timeout):
        self.timeout = timeout

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def post(self, url: str, headers: dict):
        type(self).captured = {"url": url, "headers": headers}
        return FakeResponse()


@pytest.mark.asyncio
async def test_seo_activity_uses_internal_route_and_server_token() -> None:
    activities = MarketingActivities("postgresql://unused", "http://unused")
    with patch.dict("os.environ", {"SEO_API_INTERNAL_URL": "http://application:3000/", "SEO_INTERNAL_TOKEN": "test-only-token"}), patch(
        "marketing_analytics.temporal_workflows.httpx.AsyncClient", FakeClient
    ):
        result = await activities.run_due_seo_audits()
    assert result["claimed"] == 2
    assert FakeClient.captured == {
        "url": "http://application:3000/api/internal/seo/run-due",
        "headers": {"Authorization": "Bearer test-only-token"},
    }


def test_hourly_schedule_prevents_overlap_and_registers_workflow() -> None:
    source = inspect.getsource(create_schedules)
    assert '"0 * * * *"' in source
    assert "ScheduleOverlapPolicy.SKIP" in source
    assert "marketing-seo-audits-hourly" in source
    assert "SeoScheduledAuditsWorkflow" in inspect.getsource(temporal_worker)
    assert SeoScheduledAuditsWorkflow.run is not None


def test_schedule_claim_is_security_definer_and_bounded() -> None:
    root = Path(__file__).parents[3]
    migration = (root / "deploy/postgres/migrations/0012_advanced_seo.sql").read_text()
    assert "SECURITY DEFINER" in migration
    assert "FOR UPDATE OF j SKIP LOCKED" in migration
    assert "LIMIT 5" in migration
    assert "next_run_at = now() + CASE j.frequency" in migration
