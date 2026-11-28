"""Spark batch compaction into Delta campaign/workspace facts and ClickHouse."""

from __future__ import annotations

import os

METRICS = (
    "spend", "platform_revenue", "revenue", "ltv_revenue", "operating_cost",
    "impressions", "clicks", "conversions", "new_customers",
)


def spark_session():
    from delta import configure_spark_with_delta_pip
    from pyspark.sql import SparkSession

    builder = (
        SparkSession.builder.appName("marketing-delta-aggregation")
        .config("spark.sql.extensions", "io.delta.sql.DeltaSparkSessionExtension")
        .config("spark.sql.catalog.spark_catalog", "org.apache.spark.sql.delta.catalog.DeltaCatalog")
        .config("spark.databricks.delta.retentionDurationCheck.enabled", "false")
    )
    return configure_spark_with_delta_pip(builder).getOrCreate()


def campaign_daily(facts):
    from pyspark.sql import functions as F

    dimensions = ["workspace_id", "campaign_id", "owner_id", "fact_date"]
    frames = []
    specifications = [
        ("performance", {
            "spend": F.col("spend"), "platform_revenue": F.col("platform_revenue"),
            "impressions": F.col("impressions"), "clicks": F.col("clicks"),
            "conversions": F.col("conversions"),
        }),
        ("revenue", {
            "revenue": F.col("revenue") * F.col("attribution_weight"),
            "ltv_revenue": F.col("ltv_revenue") * F.col("attribution_weight"),
            "new_customers": F.when(F.col("is_new_customer"), F.lit(1)).otherwise(F.lit(0)),
        }),
        ("cost", {"operating_cost": F.col("amount")}),
    ]
    for fact_type, expressions in specifications:
        rows = facts.where(F.col("fact_type") == fact_type).where(F.col("campaign_id").isNotNull())
        selected = rows.select(
            "workspace_id", "campaign_id",
            F.coalesce(F.col("owner_id"), F.lit(0)).alias("owner_id"),
            "fact_date",
            *[expressions.get(metric, F.lit(0)).alias(metric) for metric in METRICS],
        )
        frames.append(selected)
    union = frames[0].unionByName(frames[1]).unionByName(frames[2])
    aggregated = union.groupBy(dimensions).agg(*[F.sum(metric).alias(metric) for metric in METRICS])
    return with_return_metrics(aggregated)


def workspace_daily(facts):
    from pyspark.sql import functions as F

    campaign = campaign_daily(facts).groupBy("workspace_id", "fact_date").agg(
        *[F.sum(metric).alias(metric) for metric in METRICS]
    )
    shared = facts.where(
        (F.col("fact_type") == "cost") & F.col("campaign_id").isNull()
    ).groupBy("workspace_id", "fact_date").agg(F.sum("amount").alias("shared_operating_cost"))
    joined = campaign.join(shared, ["workspace_id", "fact_date"], "full_outer")
    for metric in METRICS:
        joined = joined.withColumn(metric, F.coalesce(F.col(metric), F.lit(0)))
    joined = joined.withColumn(
        "operating_cost", F.col("operating_cost") + F.coalesce(F.col("shared_operating_cost"), F.lit(0))
    ).drop("shared_operating_cost")
    return with_return_metrics(joined)


def with_return_metrics(rows):
    from pyspark.sql import functions as F

    positive_spend = F.col("spend") > 0
    total_cost = F.col("spend") + F.col("operating_cost")
    net = F.col("revenue") - F.col("spend") - F.col("operating_cost")
    return (
        rows.withColumn("roas", F.when(positive_spend, F.col("revenue") / F.col("spend")))
        .withColumn("ltv_roas", F.when(positive_spend, F.col("ltv_revenue") / F.col("spend")))
        .withColumn("media_roi", F.when(positive_spend, (F.col("revenue") - F.col("spend")) / F.col("spend")))
        .withColumn("net_contribution", net)
        .withColumn("all_in_roi", F.when(total_cost > 0, net / total_cost))
        .withColumn("updated_at", F.current_timestamp())
    )


def merge_delta(spark, rows, path: str, keys: list[str]) -> None:
    from delta.tables import DeltaTable

    if not DeltaTable.isDeltaTable(spark, path):
        rows.write.format("delta").mode("overwrite").save(path)
        return
    condition = " AND ".join(f"target.{key} = source.{key}" for key in keys)
    (
        DeltaTable.forPath(spark, path).alias("target")
        .merge(rows.alias("source"), condition)
        .whenMatchedUpdateAll()
        .whenNotMatchedInsertAll()
        .execute()
    )


def publish_clickhouse(rows, table: str, jdbc_url: str, user: str, password: str) -> None:
    # ClickHouse tables use ReplacingMergeTree(updated_at), so reprocessing is idempotent.
    (
        rows.write.format("jdbc").mode("append")
        .option("url", jdbc_url)
        .option("dbtable", table)
        .option("user", user)
        .option("password", password)
        .option("driver", "com.clickhouse.jdbc.ClickHouseDriver")
        .save()
    )


def run() -> None:
    spark = spark_session()
    source = os.environ["LAKEHOUSE_RAW_URI"].rstrip("/") + "/normalized"
    destination = os.environ["LAKEHOUSE_DELTA_URI"].rstrip("/")
    facts = spark.read.format("parquet").load(source)
    campaign = campaign_daily(facts)
    workspace = workspace_daily(facts)
    merge_delta(spark, campaign, destination + "/campaign_daily", ["workspace_id", "campaign_id", "owner_id", "fact_date"])
    merge_delta(spark, workspace, destination + "/workspace_daily", ["workspace_id", "fact_date"])
    if os.getenv("CLICKHOUSE_JDBC_URL"):
        publish_clickhouse(
            campaign, "campaign_daily", os.environ["CLICKHOUSE_JDBC_URL"],
            os.environ["CLICKHOUSE_USER"], os.environ["CLICKHOUSE_PASSWORD"],
        )
        publish_clickhouse(
            workspace, "workspace_daily", os.environ["CLICKHOUSE_JDBC_URL"],
            os.environ["CLICKHOUSE_USER"], os.environ["CLICKHOUSE_PASSWORD"],
        )


if __name__ == "__main__":
    run()
