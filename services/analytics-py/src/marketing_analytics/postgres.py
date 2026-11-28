"""Postgres control-plane persistence with transaction-local tenant context."""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import date
from typing import Iterable

from .kubecost import AllocationRecord

UPSERT_COST_SQL = """
INSERT INTO cost_events (
    workspace_id, campaign_id, owner_id, external_event_id, date,
    category, provider, amount, source
) VALUES ($1, NULL, NULL, $2, $3, 'infrastructure', 'kubecost', $4, 'kubecost')
ON CONFLICT (workspace_id, external_event_id) DO UPDATE SET
    date = EXCLUDED.date,
    category = EXCLUDED.category,
    provider = EXCLUDED.provider,
    amount = EXCLUDED.amount,
    source = EXCLUDED.source,
    campaign_id = NULL,
    owner_id = NULL
"""


class PostgresControlPlane:
    def __init__(self, pool: object):
        self.pool = pool

    @classmethod
    async def connect(cls, dsn: str) -> "PostgresControlPlane":
        import asyncpg

        pool = await asyncpg.create_pool(dsn=dsn, min_size=1, max_size=8, command_timeout=30)
        return cls(pool)

    async def close(self) -> None:
        await self.pool.close()

    async def upsert_allocations(self, records: Iterable[AllocationRecord]) -> int:
        grouped: dict[int, list[AllocationRecord]] = defaultdict(list)
        for record in records:
            if record.workspace_id is None:
                raise ValueError("Unallocated records require the quarantine path")
            grouped[record.workspace_id].append(record)
        written = 0
        for workspace_id, rows in grouped.items():
            async with self.pool.acquire() as connection:
                async with connection.transaction():
                    await connection.execute("SELECT set_config('app.workspace_id', $1, true)", str(workspace_id))
                    for row in rows:
                        await connection.execute(
                            UPSERT_COST_SQL,
                            workspace_id,
                            row.external_event_id,
                            date.fromisoformat(row.date),
                            row.amount,
                        )
                    await connection.execute(
                        """INSERT INTO audit_logs
                           (workspace_id, actor_id, action, entity_type, entity_id, metadata)
                           VALUES ($1, NULL, 'ingestion.kubecost_completed', 'workspace', $1, $2)""",
                        workspace_id,
                        json.dumps({"rows": len(rows), "allocation": "workspace_unallocated"}),
                    )
                    written += len(rows)
        return written

    async def quarantine_unallocated(self, records: Iterable[AllocationRecord]) -> int:
        rows = [record for record in records if record.workspace_id is None]
        if not rows:
            return 0
        async with self.pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute("SELECT set_config('app.cost_allocator', 'on', true)")
                for row in rows:
                    await connection.execute(
                        """INSERT INTO unallocated_cost_events
                           (external_event_id, allocation_key, date, provider, amount, payload)
                           VALUES ($1, $2, $3, 'kubecost', $4, $5)
                           ON CONFLICT (external_event_id) DO UPDATE SET
                               allocation_key = EXCLUDED.allocation_key,
                               date = EXCLUDED.date,
                               amount = EXCLUDED.amount,
                               payload = EXCLUDED.payload,
                               resolved_workspace_id = NULL,
                               resolved_at = NULL""",
                        row.external_event_id,
                        row.allocation_key,
                        row.date,
                        str(row.amount),
                        json.dumps(row.as_payload()),
                    )
        return len(rows)
