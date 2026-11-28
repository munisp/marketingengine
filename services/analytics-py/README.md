# Analytics and workflow workers

Python owns durable AI/data workflows, stream normalization, lakehouse aggregation, coarse geospatial processing, distributed ROI computation, and Kubecost allocation.

## Modules

- `temporal_worker.py` / `create_schedules.py`: daily UTC Kubecost Allocation API workflow. Writes allocated shared costs to PostgreSQL with tenant RLS and quarantines unknown labels in `unallocated_cost_events`.
- `flink_normalize.py`: consumes `marketing.facts.v1`, checkpoints exactly once, and writes tenant/date-partitioned Parquet.
- `spark_delta.py`: builds campaign and workspace Delta tables; optionally publishes to ClickHouse `ReplacingMergeTree` tables.
- `sedona_geo.py`: joins coarse country/region facts to administrative polygons. It rejects precise coordinates, customer keys, H3 cells, and IP addresses.
- `ray_roi.py`: computes all-in workspace ROI over Parquet using Decimal arithmetic.

## Local checks

```bash
python3 -m pip install -e '.[test]'
pytest
```

Heavy Flink, Spark, Sedona, and Ray dependencies are optional targets in the Dockerfile. Their clusters are required for integration runs; local unit tests do not claim cluster execution.

## Temporal

```bash
export TEMPORAL_ADDRESS=temporal-frontend.temporal:7233
export TEMPORAL_NAMESPACE=default
export POSTGRES_DSN=postgresql://marketing_allocator:REPLACE_VIA_SECRET_MANAGER@postgres/marketing
export KUBECOST_URL=http://kubecost-cost-analyzer.kubecost:9090
python -m marketing_analytics.create_schedules
python -m marketing_analytics.temporal_worker
```

The schedule runs at 02:00 UTC for the preceding UTC day. API reads and database writes are retry-safe; the external event ID is deterministic. Set `KUBECOST_AGGREGATE` only if the deployment uses a different Kubecost label aggregation. Workspace labels must be `workspace_id` or `marketingengine.io/workspace-id`.

## Flink

Required connector artifacts include Kafka JSON, filesystem/Parquet, the object-store filesystem, and checkpoint storage. Submit `marketing_analytics/flink_normalize.py` with the PyFlink job tooling and set `KAFKA_BROKERS`, `LAKEHOUSE_RAW_URI`, and `FLINK_CHECKPOINT_URI`.

## Spark, Delta, Sedona, and ClickHouse

Use matching Spark 4.0 / Scala 2.13 artifacts for Delta and Sedona. Supply the ClickHouse JDBC driver when `CLICKHOUSE_JDBC_URL` is configured. `LAKEHOUSE_RAW_URI` and `LAKEHOUSE_DELTA_URI` are object-store URIs; `ADMIN_BOUNDARIES_URI` points to non-PII administrative polygons.

```bash
export PYSPARK_SUBMIT_ARGS="--packages io.delta:delta-spark_2.13:4.0.0 pyspark-shell"
python -m marketing_analytics.spark_delta
export PYSPARK_SUBMIT_ARGS="--packages io.delta:delta-spark_2.13:4.0.0,org.apache.sedona:sedona-spark-shaded-4.0_2.13:1.8.0 pyspark-shell"
python -m marketing_analytics.sedona_geo
```

Reprocessing merges Delta rows by tenant/date keys. ClickHouse appends are deduplicated by `ReplacingMergeTree(updated_at)` at query/merge time; queries must use `FINAL` or aggregate by the table key.

## Ray

Set `RAY_ADDRESS` to the Ray cluster and run `python -m marketing_analytics.ray_roi`. Shared costs count once at workspace level and are never assigned to arbitrary campaigns, owners, or channels.
