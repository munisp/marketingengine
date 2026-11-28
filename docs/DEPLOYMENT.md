# Deployment and operations

## Release status

The manifests are a production target and validation source, not evidence of a deployed cluster. Vendor files under `deploy/vendors/` are deployment profiles: pin official chart/operator versions and reconcile profile keys against those exact versions before installation. No live Kubernetes, APISIX, Keycloak, Mojaloop, or lakehouse deployment has been certified here.

**Persistence boundary:** the hosted web preview continues to require MySQL. Production PostgreSQL callers use the separately tested `withPostgresTenant` adapter; do not point the preview connection at PostgreSQL. Live target-server wiring and role acceptance are still required before calling the production control plane deployed.

## Prerequisites

- Kubernetes with encrypted persistent storage, RBAC, cert-manager, and an egress policy engine.
- Container registry access for four images: web, Go ledger, Rust query, and Python analytics.
- Official operators/charts selected and pinned for the required vendor versions.
- External secret management. Do not place real values in `deploy/`.
- Object storage for creative assets and lakehouse files.
- A Keycloak realm and DNS/TLS entries for identity and the marketing gateway.

## Build images

```bash
docker build -t ghcr.io/munisp/marketing-engine:latest .
docker build -t ghcr.io/munisp/marketing-engine-ledger:latest services/ledger-go
docker build -t ghcr.io/munisp/marketing-engine-analytics:latest services/analytics-py
docker build -t ghcr.io/munisp/marketing-engine-query:latest services/query-rs
```

For gateway-managed browser SSO, build the web client with `VITE_AUTH_MODE=keycloak`. `VITE_` values are public build-time configuration, never secrets.

## Required secret objects

Create secrets through the cluster secret manager, using the names referenced by the manifests:

- `marketing-control-plane`: hosted-preview web `database-url`; production PostgreSQL callers use their own runtime DSN.
- `marketing-postgres`: allocator `dsn`.
- `marketing-kimi`: optional `api-key` and `base-url`.
- `kafka-client`: SASL `username` and `password`.
- `redis-client`: `password`; `redis-tls`: Redis TLS material.
- `mojaloop-adapter`: optional scheme-adapter `url` and `source-fsp`.
- `mojaloop-pki`: signing, verification, and mTLS material.
- `lakehouse-object-storage`: endpoint and access credentials.
- `keycloak-postgres`, `temporal-postgres`, and ClickHouse credentials/TLS.

Also set APISIX environment secrets `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_DISCOVERY`, `OIDC_REDIRECT_URI`, and a random `OIDC_SESSION_SECRET` of at least 16 characters. Use a longer random value in production.

## PostgreSQL

Apply migrations in order with a migration role:

```bash
for file in deploy/postgres/migrations/*.sql; do
  psql "$POSTGRES_DSN" --set=ON_ERROR_STOP=1 --file="$file"
done
npm run test:postgres
```

Create separate migration, runtime, and allocator roles. Do not give runtime roles `BYPASSRLS`. Production CRUD uses `withPostgresTenant(pool, tenant, work)` from `api/queries/postgres.ts`; it holds one pooled connection, starts a transaction, sets `app.workspace_id`, `app.user_id`, and `app.cost_allocator` with bound parameters, and rolls back on failure. The 22-table Drizzle mapping is in `db/pg-schema.ts`.

The application test suite executes adapter CRUD, upsert, shared-cost, tenant-isolation, and quarantine checks against the real migrations. Test tenant isolation again with the real target role hierarchy after applying to the target server; PGlite verification does not replace that environment test.

## Gateway and identity

1. Install the official open-appsec APISIX chart in `appsec-apisix` with `ingress-controller.config.kubernetes.ingressClass=appsec-apisix`. Enable persistent learning storage where available.
2. Install the open-appsec prevent policy and confirm the ingress service name/TLS configuration for the pinned chart.
3. Deploy Keycloak using its official chart/operator and PostgreSQL.
4. Replace `marketing.example.com` and `identity.example.com` in deployment configuration.
5. Import `deploy/keycloak/marketing-realm.json`, configure the confidential `marketing-gateway` client, and rotate its generated secret into the gateway secret store. The realm file intentionally contains no usable credential.
6. Give each permitted user/service account a `workspace_id` attribute. Do not use a shared multi-workspace claim as a substitute for membership checks.
7. Load `deploy/apisix/adc.yaml` with the APISIX declarative tooling and OIDC environment secrets. The file uses `upstream_headers.path: [workspace_id]`, not a caller-provided tenant header.
8. Verify that browser routes perform SSO, service routes reject missing bearer tokens, wrong audiences fail, and spoofed workspace headers are overwritten.

## Application and Dapr

Install the Dapr control plane first, then render and apply the application resources:

```bash
kubectl kustomize deploy > /tmp/marketing-rendered.yaml
kubectl apply --dry-run=server -f /tmp/marketing-rendered.yaml
kubectl apply -f /tmp/marketing-rendered.yaml
```

The default-deny policy deliberately permits only documented service flows. Replace example external `0.0.0.0/0:443` rules with an egress gateway or FQDN-aware policy before production. Confirm that the selected CNI allows kubelet health probes.

## Temporal and Kubecost

Deploy Temporal with PostgreSQL persistence and Kubecost with cluster cost labels. Then run:

```bash
python -m marketing_analytics.create_schedules
python -m marketing_analytics.temporal_worker
```

The schedule is `marketing-kubecost-daily` at 02:00 UTC with `SKIP` overlap and a one-day catch-up window. Inspect quarantine before resolving unlabeled costs.

## Lakehouse

Follow `services/analytics-py/README.md` for exact job settings:

- Kafka topic: `marketing.facts.v1`; ledger topic: `marketing.ledger.transfer.v1`.
- Flink: exactly-once checkpoints, object-store state, Kafka and Parquet/filesystem artifacts.
- Spark/Delta: matching Spark 4.0/Scala 2.13 artifacts and tenant/date merge keys.
- ClickHouse: apply `deploy/clickhouse/001_analytics.sql`; query with `FINAL` or key aggregation.
- Ray: submit ROI jobs to a real Ray cluster.
- Sedona: use administrative polygons only; keep precise coordinates out of the input path.
- DataFusion: mount or register the same Parquet facts and test workspace/date query enforcement.

Local unit tests do not certify these cluster jobs. Run a small replay through Kafka → Flink → Delta/Parquet → Spark/Ray/Sedona → ClickHouse/DataFusion and reconcile totals against the application contract tests.

## Security operations

Deploy OpenSearch, Wazuh, and OpenCTI in the security namespace. Configure authenticated TLS, private connectors, retention, and alert routing. Send gateway/application/Kubernetes audit events without authorization headers, cookies, secrets, or prompt content. Test cross-tenant and OIDC failure detections before opening the gateway.

## Acceptance checklist

- All CI jobs pass on a clean checkout, including Go and Rust.
- Production PostgreSQL adapter tenant tests pass, and target-server callers use `withPostgresTenant` without bypassing RLS.
- Real Keycloak/APISIX/open-appsec SSO, bearer, claim, and spoofing tests pass.
- Real object-storage upload/read/delete passes and only keys persist.
- Live Kimi structured output and quota degradation pass without a hardcoded model ID.
- Every enabled provider has contract tests; all others remain `blocked`.
- PostgreSQL target-role RLS tests pass.
- Lakehouse replay reconciles facts, shared costs, previous periods, and coarse geography.
- Mojaloop PKI, quotes, transfer callbacks, retries, and TigerBeetle reconciliation pass in a Mojaloop test environment.
- Backup/restore, disaster recovery, alert delivery, and cost-quarantine procedures are exercised.
