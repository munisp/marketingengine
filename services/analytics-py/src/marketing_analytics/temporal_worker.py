"""Temporal worker entry point."""

from __future__ import annotations

import asyncio
import os
import signal

from temporalio.client import Client
from temporalio.worker import Worker

from .temporal_workflows import GeneralScheduledAutomationsWorkflow, KubecostAllocationWorkflow, MarketingActivities, PermissionedMessagingDispatchWorkflow, SeoScheduledAuditsWorkflow, SocialPublishingDispatchWorkflow


async def run() -> None:
    address = os.getenv("TEMPORAL_ADDRESS", "temporal-frontend.temporal:7233")
    namespace = os.getenv("TEMPORAL_NAMESPACE", "default")
    task_queue = os.getenv("TEMPORAL_TASK_QUEUE", "marketing-analytics")
    client = await Client.connect(address, namespace=namespace)
    activities = MarketingActivities(
        postgres_dsn=os.environ["POSTGRES_DSN"],
        kubecost_url=os.environ["KUBECOST_URL"],
    )
    worker = Worker(
        client,
        task_queue=task_queue,
        workflows=[KubecostAllocationWorkflow, SeoScheduledAuditsWorkflow, GeneralScheduledAutomationsWorkflow, PermissionedMessagingDispatchWorkflow, SocialPublishingDispatchWorkflow],
        activities=[
            activities.run_due_seo_audits,
            activities.run_due_automations,
            activities.run_due_messaging,
            activities.run_due_social,
            activities.fetch_kubecost_allocations,
            activities.persist_allocated_costs,
            activities.quarantine_unallocated_costs,
        ],
    )
    stopped = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signum, stopped.set)
    async with worker:
        await stopped.wait()
    await activities.close()


if __name__ == "__main__":
    asyncio.run(run())
