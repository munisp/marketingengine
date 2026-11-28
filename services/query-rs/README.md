# DataFusion query service (Rust)

A read-only analytical API over partitioned Parquet produced by Flink and Spark. Callers select an allowlisted fact table, dimensions, measures, UTC date range and row limit; they never supply raw SQL or filesystem paths.

`X-Workspace-ID` must match `workspace_id`, and every generated query includes that tenant predicate. Configure table mappings as comma-separated `name=path` entries:

```bash
QUERY_TABLES='performance_daily=/lakehouse/performance_daily,revenue_events=/lakehouse/revenue_events,cost_events=/lakehouse/cost_events,geo_metrics=/lakehouse/geo_metrics' \
cargo run
```

Delta Lake is maintained by the Spark jobs. This service reads the Parquet data files; production deployments should expose an object-store-compatible DataFusion `ObjectStore` for S3 rather than mounting a shared filesystem. No query result is fabricated when a table is unavailable.
