FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /opt/marketing
COPY pyproject.toml ./
COPY src ./src
RUN pip install --no-cache-dir .
USER 65532:65532
CMD ["python", "-m", "marketing_analytics.temporal_worker"]

FROM base AS java
USER root
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-17-jre-headless \
    && rm -rf /var/lib/apt/lists/*

FROM java AS ray
RUN pip install --no-cache-dir '.[ray]'
USER 65532:65532
CMD ["python", "-m", "marketing_analytics.ray_roi"]

FROM java AS spark
RUN pip install --no-cache-dir '.[spark]'
USER 65532:65532
CMD ["python", "-m", "marketing_analytics.spark_delta"]

FROM java AS flink
RUN pip install --no-cache-dir '.[flink]'
USER 65532:65532
CMD ["python", "-m", "marketing_analytics.flink_normalize"]
