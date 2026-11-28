"""Distributed Ray ROI computation over normalized Parquet facts."""

from __future__ import annotations

import os
from collections import defaultdict
from decimal import Decimal
from typing import Iterable, Mapping

from .roi import decimal_value, serialize_metrics, summarize

ADDITIVE_KEYS = (
    "spend", "revenue", "ltv_revenue", "operating_cost",
    "impressions", "clicks", "conversions", "new_customers",
)


def accumulate(rows: Iterable[Mapping[str, object]]) -> dict[tuple[int, str], dict[str, Decimal]]:
    output: dict[tuple[int, str], dict[str, Decimal]] = {}
    for row in rows:
        fact_type = row.get("fact_type")
        workspace_id = int(row["workspace_id"])
        key = (workspace_id, str(row["fact_date"]))
        target = output.setdefault(key, {name: Decimal(0) for name in ADDITIVE_KEYS})
        if fact_type == "performance":
            for name in ("spend", "impressions", "clicks", "conversions"):
                target[name] += decimal_value(row.get(name))
        elif fact_type == "revenue":
            raw_weight = row.get("attribution_weight")
            weight = decimal_value(1 if raw_weight is None else raw_weight)
            target["revenue"] += decimal_value(row.get("revenue")) * weight
            target["ltv_revenue"] += decimal_value(row.get("ltv_revenue")) * weight
            target["new_customers"] += Decimal(1 if row.get("is_new_customer") else 0)
        elif fact_type == "cost":
            # Assigned and shared costs both count exactly once at workspace level.
            target["operating_cost"] += decimal_value(row.get("amount"))
    return output


def merge_partitions(partitions: Iterable[dict]) -> dict[tuple[int, str], dict[str, Decimal]]:
    merged: dict[tuple[int, str], dict[str, Decimal]] = {}
    for partition in partitions:
        for key, values in partition.items():
            target = merged.setdefault(key, {name: Decimal(0) for name in ADDITIVE_KEYS})
            for name in ADDITIVE_KEYS:
                target[name] += values[name]
    return merged


def metric_rows(partitions: Iterable[dict]) -> list[dict[str, object]]:
    merged = merge_partitions(partitions)
    return [
        serialize_metrics({"workspace_id": workspace, "date": fact_date, **summarize([values])})
        for (workspace, fact_date), values in sorted(merged.items())
    ]


def _read_partition(path: str) -> dict:
    import pyarrow.parquet as pq

    columns = [
        "fact_type", "workspace_id", "fact_date", "spend", "revenue",
        "ltv_revenue", "attribution_weight", "is_new_customer", "amount",
        "impressions", "clicks", "conversions",
    ]
    return accumulate(pq.read_table(path, columns=columns).to_pylist())


def run() -> None:
    import ray
    from pyarrow import dataset as ds
    from pyarrow import fs, parquet as pq

    source = os.environ["LAKEHOUSE_RAW_URI"].rstrip("/") + "/normalized"
    destination = os.environ["LAKEHOUSE_DELTA_URI"].rstrip("/") + "/ray_workspace_roi"
    dataset = ds.dataset(source, format="parquet")
    files = dataset.files
    if not files:
        return
    ray.init(address=os.getenv("RAY_ADDRESS", "auto"), ignore_reinit_error=True)
    remote_reader = ray.remote(_read_partition)
    partitions = ray.get([remote_reader.remote(path) for path in files])
    rows = metric_rows(partitions)
    import pyarrow as pa

    table = pa.Table.from_pylist(rows)
    filesystem, prefix = fs.FileSystem.from_uri(destination)
    filesystem.create_dir(prefix, recursive=True)
    pq.write_table(table, prefix + "/part-00000.parquet", filesystem=filesystem)


if __name__ == "__main__":
    run()
