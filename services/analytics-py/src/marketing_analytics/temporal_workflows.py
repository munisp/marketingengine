"""Durable, idempotent Kubecost-to-control-plane workflow."""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import httpx
from temporalio import activity, workflow
from temporalio.common import RetryPolicy

from .kubecost import AllocationRecord, parse_allocations
from .postgres import PostgresControlPlane


@dataclass(frozen=True)
class KubecostWorkflowInput:
    # Empty means the UTC day preceding the deterministic workflow start time.
    cost_date: str = ""


@dataclass(frozen=True)
class KubecostWorkflowResult:
    allocated: int
    quarantined: int
    cost_date: str


class MarketingActivities:
    def __init__(self, postgres_dsn: str, kubecost_url: str):
        self.postgres_dsn = postgres_dsn
        self.kubecost_url = kubecost_url.rstrip("/")
        self._repository: PostgresControlPlane | None = None

    async def repository(self) -> PostgresControlPlane:
        if self._repository is None:
            self._repository = await PostgresControlPlane.connect(self.postgres_dsn)
        return self._repository

    async def close(self) -> None:
        if self._repository is not None:
            await self._repository.close()

    @activity.defn
    async def run_due_seo_audits(self) -> dict:
        """Trigger the authenticated application route; tenant RLS remains in the API."""
        base_url = os.environ["SEO_API_INTERNAL_URL"].rstrip("/")
        token = os.environ["SEO_INTERNAL_TOKEN"]
        async with httpx.AsyncClient(timeout=httpx.Timeout(300)) as client:
            response = await client.post(
                f"{base_url}/api/internal/seo/run-due",
                headers={"Authorization": f"Bearer {token}"},
            )
            response.raise_for_status()
            return response.json()

    @activity.defn
    async def run_due_automations(self) -> dict:
        """Claim and execute general jobs once; provider side effects are not retried."""
        base_url = os.environ["AUTOMATION_API_INTERNAL_URL"].rstrip("/")
        token = os.environ["AUTOMATION_INTERNAL_TOKEN"]
        async with httpx.AsyncClient(timeout=httpx.Timeout(300)) as client:
            response = await client.post(
                f"{base_url}/api/connections/automation/run-due",
                headers={"Authorization": f"Bearer {token}"},
            )
            response.raise_for_status()
            return response.json()

    @activity.defn
    async def run_due_messaging(self) -> dict:
        """Dispatch due messaging once; ambiguous provider side effects are never retried."""
        base_url = os.environ["AUTOMATION_API_INTERNAL_URL"].rstrip("/")
        token = os.environ["AUTOMATION_INTERNAL_TOKEN"]
        async with httpx.AsyncClient(timeout=httpx.Timeout(300)) as client:
            response = await client.post(
                f"{base_url}/api/messaging/internal/run-due",
                headers={"Authorization": f"Bearer {token}"},
            )
            response.raise_for_status()
            return response.json()

    @activity.defn
    async def run_due_social(self) -> dict:
        """Publish due Page posts once; ambiguous provider side effects are never retried."""
        base_url = os.environ["AUTOMATION_API_INTERNAL_URL"].rstrip("/")
        token = os.environ["AUTOMATION_INTERNAL_TOKEN"]
        async with httpx.AsyncClient(timeout=httpx.Timeout(300)) as client:
            response = await client.post(
                f"{base_url}/api/social/internal/run-due",
                headers={"Authorization": f"Bearer {token}"},
            )
            response.raise_for_status()
            return response.json()

    @activity.defn
    async def fetch_kubecost_allocations(self, cost_date: str) -> dict:
        day = date.fromisoformat(cost_date)
        following = day + timedelta(days=1)
        window = f"{day.isoformat()}T00:00:00Z,{following.isoformat()}T00:00:00Z"
        async with httpx.AsyncClient(timeout=45) as client:
            response = await client.get(
                f"{self.kubecost_url}/model/allocation",
                params={
                    "window": window,
                    "aggregate": os.getenv("KUBECOST_AGGREGATE", "namespace,label:workspace_id"),
                    "accumulate": "true",
                    "idle": "true",
                },
            )
            response.raise_for_status()
            return response.json()

    @activity.defn
    async def persist_allocated_costs(self, payloads: list[dict]) -> int:
        records = [_record_from_payload(payload) for payload in payloads]
        return await (await self.repository()).upsert_allocations(records)

    @activity.defn
    async def quarantine_unallocated_costs(self, payloads: list[dict]) -> int:
        records = [_record_from_payload(payload) for payload in payloads]
        return await (await self.repository()).quarantine_unallocated(records)


def _record_from_payload(payload: dict) -> AllocationRecord:
    return AllocationRecord(
        allocation_key=str(payload["allocation_key"]),
        workspace_id=int(payload["workspace_id"]) if payload["workspace_id"] is not None else None,
        date=str(payload["date"]),
        amount=Decimal(str(payload["amount"])),
        external_event_id=str(payload["external_event_id"]),
    )


@workflow.defn(name="kubecost-allocation")
class KubecostAllocationWorkflow:
    @workflow.run
    async def run(self, request: KubecostWorkflowInput) -> KubecostWorkflowResult:
        # Validation and normalization are deterministic and happen inside workflow replay.
        cost_date_text = request.cost_date or (workflow.now().date() - timedelta(days=1)).isoformat()
        cost_date = date.fromisoformat(cost_date_text)
        payload = await workflow.execute_activity_method(
            MarketingActivities.fetch_kubecost_allocations,
            cost_date_text,
            start_to_close_timeout=timedelta(minutes=2),
            retry_policy=RetryPolicy(maximum_attempts=4),
        )
        records = parse_allocations(payload, cost_date)
        allocated = [record.as_payload() for record in records if record.workspace_id is not None]
        quarantined = [record.as_payload() for record in records if record.workspace_id is None]
        allocated_count = await workflow.execute_activity_method(
            MarketingActivities.persist_allocated_costs,
            allocated,
            start_to_close_timeout=timedelta(minutes=2),
            retry_policy=RetryPolicy(maximum_attempts=4),
        ) if allocated else 0
        quarantined_count = await workflow.execute_activity_method(
            MarketingActivities.quarantine_unallocated_costs,
            quarantined,
            start_to_close_timeout=timedelta(minutes=2),
            retry_policy=RetryPolicy(maximum_attempts=4),
        ) if quarantined else 0
        return KubecostWorkflowResult(allocated_count, quarantined_count, cost_date_text)


def yesterday_utc() -> str:
    return (datetime.now(timezone.utc).date() - timedelta(days=1)).isoformat()


@workflow.defn(name="seo-scheduled-audits")
class SeoScheduledAuditsWorkflow:
    @workflow.run
    async def run(self) -> dict:
        return await workflow.execute_activity_method(
            MarketingActivities.run_due_seo_audits,
            start_to_close_timeout=timedelta(minutes=6),
            # The database claim advances next_run_at before crawling. A retry may
            # resume remaining work on a later schedule, never duplicate a claim.
            retry_policy=RetryPolicy(maximum_attempts=1),
        )


@workflow.defn(name="permissioned-messaging-dispatch")
class PermissionedMessagingDispatchWorkflow:
    @workflow.run
    async def run(self) -> dict:
        return await workflow.execute_activity_method(
            MarketingActivities.run_due_messaging,
            start_to_close_timeout=timedelta(minutes=6),
            # A response may be lost after Resend or WhatsApp accepts a send.
            # Never repeat that ambiguous side effect through a Temporal retry.
            retry_policy=RetryPolicy(maximum_attempts=1),
        )


@workflow.defn(name="social-publishing-dispatch")
class SocialPublishingDispatchWorkflow:
    @workflow.run
    async def run(self) -> dict:
        return await workflow.execute_activity_method(
            MarketingActivities.run_due_social,
            start_to_close_timeout=timedelta(minutes=6),
            # A lost response may follow a successful Page post creation.
            # Never repeat that ambiguous write through a Temporal retry.
            retry_policy=RetryPolicy(maximum_attempts=1),
        )


@workflow.defn(name="general-scheduled-automations")
class GeneralScheduledAutomationsWorkflow:
    @workflow.run
    async def run(self) -> dict:
        return await workflow.execute_activity_method(
            MarketingActivities.run_due_automations,
            start_to_close_timeout=timedelta(minutes=6),
            # Runs may synchronize paid media, payments, or other external facts.
            # Never let a Temporal retry repeat an ambiguous side effect.
            retry_policy=RetryPolicy(maximum_attempts=1),
        )
