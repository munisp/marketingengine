"""Kubecost Allocation API normalization with explicit unallocated accounting."""

from __future__ import annotations

import hashlib
from dataclasses import asdict, dataclass
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Mapping

WORKSPACE_LABELS = ("workspace_id", "marketingengine.io/workspace-id")


@dataclass(frozen=True)
class AllocationRecord:
    allocation_key: str
    workspace_id: int | None
    date: str
    amount: Decimal
    external_event_id: str

    def as_payload(self) -> dict[str, object]:
        payload = asdict(self)
        payload["amount"] = str(self.amount)
        return payload


def _workspace_id(properties: Mapping[str, Any], allocation_key: str) -> int | None:
    labels = properties.get("labels") or {}
    raw = next((labels.get(key) for key in WORKSPACE_LABELS if labels.get(key)), None)
    # Kubecost's aggregate name is the final fallback. Unknown and __unallocated__
    # buckets deliberately remain unallocated instead of being guessed.
    raw = raw or allocation_key.rsplit("/", 1)[-1]
    try:
        value = int(str(raw))
        return value if value > 0 else None
    except (TypeError, ValueError):
        return None


def parse_allocations(payload: Mapping[str, Any], cost_date: date) -> list[AllocationRecord]:
    if not isinstance(payload.get("data"), list):
        raise ValueError("Kubecost response must contain a data array")
    records: list[AllocationRecord] = []
    for group in payload["data"]:
        if not isinstance(group, dict):
            raise ValueError("Kubecost allocation group must be an object")
        for allocation_key, allocation in group.items():
            if not isinstance(allocation, dict):
                continue
            total = Decimal(str(allocation.get("totalCost", "0")))
            if not total.is_finite() or total < 0:
                raise ValueError(f"Invalid totalCost for {allocation_key}")
            if total == 0:
                continue
            properties = allocation.get("properties") or {}
            digest = hashlib.sha256(f"{cost_date.isoformat()}\0{allocation_key}".encode()).hexdigest()[:40]
            records.append(AllocationRecord(
                allocation_key=allocation_key,
                workspace_id=_workspace_id(properties, allocation_key),
                date=cost_date.isoformat(),
                amount=total.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
                external_event_id=f"kubecost_{digest}",
            ))
    return sorted(records, key=lambda row: (row.workspace_id or 0, row.allocation_key))


def previous_utc_window(now: datetime | None = None) -> tuple[date, str]:
    current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    end = current.date()
    start = date.fromordinal(end.toordinal() - 1)
    window = f"{start.isoformat()}T00:00:00Z,{end.isoformat()}T00:00:00Z"
    return start, window
