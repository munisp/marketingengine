from __future__ import annotations

import inspect
from pathlib import Path
from unittest.mock import patch

import pytest

from marketing_analytics import create_schedules, temporal_worker
from marketing_analytics.temporal_workflows import GeneralScheduledAutomationsWorkflow, MarketingActivities, PermissionedMessagingDispatchWorkflow, SocialPublishingDispatchWorkflow
from test_seo_schedule import FakeClient


@pytest.mark.asyncio
async def test_general_automation_uses_authenticated_single_attempt_route() -> None:
    activities = MarketingActivities("postgresql://unused", "http://unused")
    with patch.dict("os.environ", {"AUTOMATION_API_INTERNAL_URL": "http://application:3000/", "AUTOMATION_INTERNAL_TOKEN": "test-only-token"}), patch(
        "marketing_analytics.temporal_workflows.httpx.AsyncClient", FakeClient
    ):
        result = await activities.run_due_automations()
    assert result["status"] == "completed"
    assert FakeClient.captured == {
        "url": "http://application:3000/api/connections/automation/run-due",
        "headers": {"Authorization": "Bearer test-only-token"},
    }


@pytest.mark.asyncio
async def test_messaging_dispatch_uses_authenticated_single_attempt_route() -> None:
    activities = MarketingActivities("postgresql://unused", "http://unused")
    with patch.dict("os.environ", {"AUTOMATION_API_INTERNAL_URL": "http://application:3000/", "AUTOMATION_INTERNAL_TOKEN": "test-only-token"}), patch(
        "marketing_analytics.temporal_workflows.httpx.AsyncClient", FakeClient
    ):
        result = await activities.run_due_messaging()
    assert result["status"] == "completed"
    assert FakeClient.captured == {
        "url": "http://application:3000/api/messaging/internal/run-due",
        "headers": {"Authorization": "Bearer test-only-token"},
    }


def test_messaging_schedule_is_minute_bounded_non_overlapping_and_registered() -> None:
    schedule_source = inspect.getsource(create_schedules)
    workflow_source = inspect.getsource(PermissionedMessagingDispatchWorkflow)
    assert '"* * * * *"' in schedule_source
    assert "marketing-permissioned-messaging-every-minute" in schedule_source
    assert "maximum_attempts=1" in workflow_source
    assert "PermissionedMessagingDispatchWorkflow" in inspect.getsource(temporal_worker)


@pytest.mark.asyncio
async def test_social_dispatch_uses_authenticated_single_attempt_route() -> None:
    activities = MarketingActivities("postgresql://unused", "http://unused")
    with patch.dict("os.environ", {"AUTOMATION_API_INTERNAL_URL": "http://application:3000/", "AUTOMATION_INTERNAL_TOKEN": "test-only-token"}), patch(
        "marketing_analytics.temporal_workflows.httpx.AsyncClient", FakeClient
    ):
        result = await activities.run_due_social()
    assert result["status"] == "completed"
    assert FakeClient.captured == {
        "url": "http://application:3000/api/social/internal/run-due",
        "headers": {"Authorization": "Bearer test-only-token"},
    }


def test_social_schedule_is_minute_bounded_non_overlapping_and_registered() -> None:
    schedule_source = inspect.getsource(create_schedules)
    workflow_source = inspect.getsource(SocialPublishingDispatchWorkflow)
    assert "marketing-social-publishing-every-minute" in schedule_source
    assert "SocialPublishingDispatchWorkflow" in inspect.getsource(temporal_worker)
    assert "ScheduleOverlapPolicy.SKIP" in schedule_source
    assert "maximum_attempts=1" in workflow_source


def test_general_schedule_is_bounded_non_overlapping_and_registered() -> None:
    schedule_source = inspect.getsource(create_schedules)
    workflow_source = inspect.getsource(GeneralScheduledAutomationsWorkflow)
    assert '"*/5 * * * *"' in schedule_source
    assert "marketing-general-automations-five-minute" in schedule_source
    assert "ScheduleOverlapPolicy.SKIP" in schedule_source
    assert "maximum_attempts=1" in workflow_source
    assert "GeneralScheduledAutomationsWorkflow" in inspect.getsource(temporal_worker)


def test_claim_function_is_tenant_safe_bounded_and_locking() -> None:
    root = Path(__file__).parents[3]
    migration = (root / "deploy/postgres/migrations/0013_connectivity_automation.sql").read_text()
    assert "SECURITY DEFINER" in migration
    assert "FOR UPDATE SKIP LOCKED" in migration
    assert "LEAST(COALESCE(p_limit, 20), 100)" in migration
    assert "ON CONFLICT (workspace_id, idempotency_key) DO NOTHING" in migration


def test_report_jobs_use_the_same_bounded_single_attempt_general_dispatch() -> None:
    root = Path(__file__).parents[3]
    migration = (root / "deploy/postgres/migrations/0023_scheduled_reporting.sql").read_text()
    workflow_source = inspect.getsource(GeneralScheduledAutomationsWorkflow)
    schedule_source = inspect.getsource(create_schedules)
    assert migration.count("'performance_report'") >= 2
    assert "MarketingActivities.run_due_automations" in workflow_source
    assert "maximum_attempts=1" in workflow_source
    assert "marketing-general-automations-five-minute" in schedule_source
    assert "ScheduleOverlapPolicy.SKIP" in schedule_source
