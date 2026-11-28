"""Apache Sedona coarse campaign/revenue geography; precise tracking is rejected."""

from __future__ import annotations

import os

from .spark_delta import merge_delta, spark_session


def regional_metrics(facts, boundaries):
    from pyspark.sql import functions as F
    from pyspark.sql.window import Window

    geo = facts.where(F.col("fact_type") == "geo").select(
        "workspace_id", "campaign_id", F.coalesce(F.col("owner_id"), F.lit(0)).alias("owner_id"),
        "fact_date", "country_code", "region_code", "spend", "revenue", "clicks", "conversions",
    )
    forbidden = {"latitude", "longitude", "h3_index", "customer_key", "ip_address", "geometry"}
    if forbidden.intersection(geo.columns):
        raise ValueError("Geo facts must contain only coarse country/region campaign aggregates")
    regions = boundaries.select(
        "country_code", "region_code",
        F.expr("ST_MakeValid(geometry)").alias("geometry"),
    ).where(F.expr("ST_GeometryType(geometry)").isin("ST_Polygon", "ST_MultiPolygon"))
    joined = geo.join(regions, ["country_code", "region_code"], "inner")
    aggregated = joined.groupBy(
        "workspace_id", "campaign_id", "owner_id", "fact_date", "country_code", "region_code",
    ).agg(
        F.sum("spend").alias("spend"),
        F.sum("revenue").alias("revenue"),
        F.sum("clicks").alias("clicks"),
        F.sum("conversions").alias("conversions"),
        F.first("geometry").alias("geometry"),
    )
    workspace_revenue = Window.partitionBy("workspace_id", "fact_date")
    return (
        aggregated.withColumn("net_contribution", F.col("revenue") - F.col("spend"))
        .withColumn(
            "revenue_share",
            F.when(F.sum("revenue").over(workspace_revenue) > 0,
                   F.col("revenue") / F.sum("revenue").over(workspace_revenue)),
        )
        .withColumn("updated_at", F.current_timestamp())
    )


def run() -> None:
    spark = spark_session()
    from sedona.spark import SedonaContext

    SedonaContext.create(spark)
    source = os.environ["LAKEHOUSE_RAW_URI"].rstrip("/") + "/normalized"
    destination = os.environ["LAKEHOUSE_DELTA_URI"].rstrip("/") + "/regional_daily"
    facts = spark.read.format("parquet").load(source)
    boundaries = spark.read.format("parquet").load(os.environ["ADMIN_BOUNDARIES_URI"])
    rows = regional_metrics(facts, boundaries)
    merge_delta(
        spark,
        rows,
        destination,
        ["workspace_id", "campaign_id", "owner_id", "fact_date", "country_code", "region_code"],
    )


if __name__ == "__main__":
    run()
