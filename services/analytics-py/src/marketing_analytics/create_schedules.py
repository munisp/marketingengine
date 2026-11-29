"""Create the UTC daily Kubecost schedule without pinning a stale date argument."""

from __future__ import annotations

import asyncio
import os
from datetime import timedelta

from temporalio.client import (
    Client,
    Schedule,
    ScheduleActionStartWorkflow,
    ScheduleOverlapPolicy,
    SchedulePolicy,
    ScheduleSpec,
)

from .temporal_workflows import KubecostAllocationWorkflow, KubecostWorkflowInput, SeoScheduledAuditsWorkflow


async def run() -> None:
    client = await Client.connect(
        os.getenv("TEMPORAL_ADDRESS", "temporal-frontend.temporal:7233"),
        namespace=os.getenv("TEMPORAL_NAMESPACE", "default"),
    )
    task_queue = os.getenv("TEMPORAL_TASK_QUEUE", "marketing-analytics")
    schedule = Schedule(
        action=ScheduleActionStartWorkflow(
            KubecostAllocationWorkflow.run,
            arg=KubecostWorkflowInput(),
            id="kubecost-allocation-scheduled",
            task_queue=task_queue,
            execution_timeout=timedelta(minutes=20),
        ),
        spec=ScheduleSpec(cron_expressions=["0 2 * * *"], time_zone_name="UTC"),
        policy=SchedulePolicy(
            overlap=ScheduleOverlapPolicy.SKIP,
            catchup_window=timedelta(days=1),
            pause_on_failure=False,
        ),
    )
    await client.create_schedule("marketing-kubecost-daily", schedule)
    seo_schedule = Schedule(
        action=ScheduleActionStartWorkflow(
            SeoScheduledAuditsWorkflow.run,
            id="seo-scheduled-audits-hourly",
            task_queue=task_queue,
            execution_timeout=timedelta(minutes=10),
        ),
        spec=ScheduleSpec(cron_expressions=["0 * * * *"], time_zone_name="UTC"),
        policy=SchedulePolicy(
            overlap=ScheduleOverlapPolicy.SKIP,
            catchup_window=timedelta(hours=2),
            pause_on_failure=False,
        ),
    )
    await client.create_schedule("marketing-seo-audits-hourly", seo_schedule)


if __name__ == "__main__":
    asyncio.run(run())
