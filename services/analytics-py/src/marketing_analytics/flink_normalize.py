"""Flink Kafka JSON -> partitioned Parquet normalization job.

Run with Flink's Python job submission tooling. Kafka and filesystem connector
JARs are supplied by the image; no provider success is emulated locally.
"""

from __future__ import annotations

import os


def sql_string(value: str) -> str:
    return value.replace("'", "''")


def run() -> None:
    from pyflink.common import CheckpointingMode
    from pyflink.datastream import StreamExecutionEnvironment
    from pyflink.table import StreamTableEnvironment

    brokers = os.environ["KAFKA_BROKERS"]
    topic = os.getenv("KAFKA_FACT_TOPIC", "marketing.facts.v1")
    destination = os.environ["LAKEHOUSE_RAW_URI"].rstrip("/")
    checkpoint_uri = os.environ["FLINK_CHECKPOINT_URI"]

    environment = StreamExecutionEnvironment.get_execution_environment()
    environment.enable_checkpointing(60_000, CheckpointingMode.EXACTLY_ONCE)
    environment.get_checkpoint_config().set_checkpoint_storage(checkpoint_uri)
    table = StreamTableEnvironment.create(environment)

    table.execute_sql(f"""
        CREATE TABLE marketing_facts (
            event_id STRING,
            event_time TIMESTAMP_LTZ(3),
            fact_type STRING,
            workspace_id BIGINT,
            campaign_id BIGINT,
            owner_id BIGINT,
            external_event_id STRING,
            fact_date STRING,
            source STRING,
            attribution_model STRING,
            attribution_weight DECIMAL(9,6),
            customer_key STRING,
            is_new_customer BOOLEAN,
            country_code STRING,
            region_code STRING,
            category STRING,
            provider STRING,
            currency STRING,
            debit_account BIGINT,
            credit_account BIGINT,
            tigerbeetle_transfer_id STRING,
            spend DECIMAL(18,2),
            revenue DECIMAL(18,2),
            ltv_revenue DECIMAL(18,2),
            platform_revenue DECIMAL(18,2),
            amount DECIMAL(18,2),
            amount_minor BIGINT,
            impressions BIGINT,
            clicks BIGINT,
            conversions DECIMAL(18,4),
            new_customers BIGINT,
            WATERMARK FOR event_time AS event_time - INTERVAL '5' SECOND
        ) WITH (
            'connector' = 'kafka',
            'topic' = '{sql_string(topic)}',
            'properties.bootstrap.servers' = '{sql_string(brokers)}',
            'properties.group.id' = 'marketing-flink-normalizer-v1',
            'scan.startup.mode' = 'group-offsets',
            'format' = 'json',
            'json.fail-on-missing-field' = 'false',
            'json.ignore-parse-errors' = 'false'
        )
    """)
    table.execute_sql(f"""
        CREATE TABLE lakehouse_facts (
            event_id STRING,
            event_time TIMESTAMP_LTZ(3),
            fact_type STRING,
            workspace_id BIGINT,
            campaign_id BIGINT,
            owner_id BIGINT,
            external_event_id STRING,
            fact_date STRING,
            source STRING,
            attribution_model STRING,
            attribution_weight DECIMAL(9,6),
            customer_key STRING,
            is_new_customer BOOLEAN,
            country_code STRING,
            region_code STRING,
            category STRING,
            provider STRING,
            currency STRING,
            debit_account BIGINT,
            credit_account BIGINT,
            tigerbeetle_transfer_id STRING,
            spend DECIMAL(18,2),
            revenue DECIMAL(18,2),
            ltv_revenue DECIMAL(18,2),
            platform_revenue DECIMAL(18,2),
            amount DECIMAL(18,2),
            amount_minor BIGINT,
            impressions BIGINT,
            clicks BIGINT,
            conversions DECIMAL(18,4),
            new_customers BIGINT
        ) PARTITIONED BY (fact_type, workspace_id, fact_date) WITH (
            'connector' = 'filesystem',
            'path' = '{sql_string(destination)}/normalized',
            'format' = 'parquet',
            'sink.rolling-policy.file-size' = '256MB',
            'sink.rolling-policy.rollover-interval' = '5min',
            'sink.rolling-policy.check-interval' = '1min'
        )
    """)
    table.execute_sql("""
        INSERT INTO lakehouse_facts
        SELECT
            event_id, event_time, fact_type, workspace_id, campaign_id, owner_id,
            external_event_id, fact_date, source, attribution_model,
            attribution_weight, customer_key, is_new_customer, country_code,
            region_code, category, provider, currency, debit_account,
            credit_account, tigerbeetle_transfer_id, spend, revenue, ltv_revenue,
            platform_revenue, amount, amount_minor, impressions, clicks,
            conversions, new_customers
        FROM marketing_facts
        WHERE event_id IS NOT NULL
          AND workspace_id > 0
          AND fact_date IS NOT NULL
          AND fact_type IN ('performance', 'revenue', 'cost', 'geo', 'ledger')
    """).await_result()


if __name__ == "__main__":
    run()
