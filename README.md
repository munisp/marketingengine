# Marketing Engine

Open-source, multi-tenant marketing operations and warehouse-first ROI measurement. Marketing Engine combines campaign ownership, creative workflows, controlled ad-platform actions, durable analytics, and full-cost return measurement in one auditable system.

**Core rule:** read from the warehouse; write to ad platforms only through validated, approval-gated actions.

This repository is an implementation candidate, not a claim that every external provider or production cluster is already live. Sample facts are labeled as sample data. Credential-bound adapters return explicit `blocked` records instead of simulated success.

## What is implemented

- Multi-tenant workspaces, memberships, roles, campaign ownership, and per-owner returns.
- Inclusive UTC current/previous-period analytics by campaign, owner, channel, and coarse region.
- Last-click, first-click, and linear attribution.
- Spend, same-day revenue, LTV revenue, AI/media/creator/payment/infrastructure costs, contribution, net contribution, ROAS, media ROI, all-in ROI, CPA, CTR, and CVR.
- Shared workspace costs counted once at workspace level and never arbitrarily assigned to a campaign, owner, channel, or region.
- CSV and token-authenticated REST ingestion with validation and idempotent fact keys.
- Creative briefs, swipe references, rights review, object-storage keys, and five-concept Kimi workflows.
- Runtime-discovered Kimi models through the server-side AI SDK; no hardcoded model ID or browser credential.
- Validate-only action proposals, second-person review, read-only brand campaigns, spend caps, and tenant audit records.
- Dashboard builder, saved structured queries, tokenized embeds, scheduled internal jobs, and scoped API tokens.
- Go TigerBeetle/Mojaloop ledger bridge, Rust DataFusion/Parquet query service, and Python Temporal/Flink/Spark/Ray/Sedona workers.
- PostgreSQL migrations with forced RLS, composite tenant foreign keys, coarse-geo restrictions, and allocator-only Kubecost quarantine.
- A separate production PostgreSQL/Drizzle CRUD adapter with transaction-scoped tenant, actor, and allocator context; the hosted preview remains MySQL.
- Kafka fact contract, Delta/Parquet lakehouse jobs, ClickHouse deduplication contracts, Dapr components, APISIX/Keycloak configuration, and Kubernetes security policies.
- Responsive PWA interface with route-level code splitting.

See [Feature traceability](docs/TRACEABILITY.md) for video/Graphed coverage and explicit provider boundaries.

## Architecture

```mermaid
flowchart LR
  subgraph Edge
    Browser --> APISIX[APISIX + open-appsec]
    APISIX --> Keycloak
  end
  subgraph Application
    APISIX --> Web[React + Hono/tRPC]
    APISIX --> Ledger[Go ledger]
    APISIX --> Query[Rust DataFusion]
    Web --> Control[(Control plane)]
    Ledger --> TB[(TigerBeetle)]
    Ledger --> Mojaloop
  end
  subgraph Events
    Connectors --> Kafka[Kafka marketing.facts.v1]
    EdgeSources[Fluvio edge only] --> Kafka
    Ledger --> Kafka
    Kafka --> Flink[Flink normalization]
  end
  subgraph Lakehouse
    Flink --> Parquet[Delta Lake + Parquet]
    Parquet --> Spark[Spark aggregation]
    Parquet --> Ray[Ray ROI]
    Parquet --> Sedona[Sedona coarse geography]
    Parquet --> Query
    Spark --> CH[(ClickHouse)]
  end
  subgraph Operations
    Temporal --> Kubecost
    Temporal --> Postgres[(PostgreSQL production facts)]
    Dapr --> Redis
    Dapr --> Kafka
    Wazuh --> OpenSearch
    OpenCTI --> OpenSearch
  end
```

Responsibilities and fact contracts are detailed in [Architecture](docs/ARCHITECTURE.md) and [Cost accounting](docs/COST_ACCOUNTING.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| `src/` | React product interface and PWA |
| `api/` | Hono/tRPC application, analytics, ingestion, identity, approvals, storage |
| `contracts/` | Shared connector, workflow, warehouse, and CSV contracts |
| `db/` | Hosted-preview MySQL schema plus the 22-table production PostgreSQL/Drizzle schema |
| `deploy/postgres/` | Production PostgreSQL migrations and RLS |
| `deploy/events/` | Versioned Kafka JSON Schema |
| `deploy/clickhouse/` | Analytical tables |
| `deploy/apisix/` | OIDC gateway declarative configuration |
| `deploy/kubernetes/` | Workloads, services, ingress, and network policies |
| `deploy/dapr/` | Scoped Kafka and Redis components |
| `deploy/vendors/` | Vendor deployment profiles; reconcile with pinned charts before installation |
| `services/ledger-go/` | TigerBeetle, Kafka, and Mojaloop service |
| `services/query-rs/` | Allowlisted DataFusion queries over Parquet |
| `services/analytics-py/` | Temporal, Flink, Spark, Delta, Ray, Sedona, and Kubecost workers |
| `scripts/` | Repeatable PostgreSQL and deployment verification |
| `docs/` | Architecture, deployment, security, parity, and accounting documentation |

## Local application

Requirements: Node.js 22, npm, Python 3.12, and a MySQL-compatible database for the hosted web adapter.

```bash
npm ci
cp .env.example .env
# Fill DATABASE_URL and the hosted authentication settings.
npm run db:push
npm run dev
```

The development server listens on `http://localhost:3000`. Do not commit `.env` or any credential.

### Checks

```bash
npm run lint
npm run check
npm test
npm run test:postgres
python3 -m pip install pyyaml jsonschema
npm run test:deploy
npm run build

cd services/analytics-py
python3 -m pip install -e '.[test]'
pytest
```

Current local results:

- 27 application tests pass, including signed Keycloak/JWKS verification and five production PostgreSQL schema/CRUD/RLS tests.
- 10 Python analytics/workflow tests pass; Temporal modules import successfully.
- Three PostgreSQL migrations apply; 12 database checks pass against 22 RLS-enabled tables.
- Go module resolution, formatting, tests, and vet pass with a committed `go.sum`.
- Rust formatting, four tests, and strict Clippy pass on Rust 1.88 with a committed `Cargo.lock`.
- Deployment contracts cover 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles.
- Application lint, TypeScript, and production build pass.
- The production dependency audit reports zero known vulnerabilities after compatible Hono, Zod, and transitive upgrades.

Heavy cluster execution, live Kimi structured output, real object storage, live provider integrations, and clean-runner CI require separate environment verification.

## Production identity

APISIX validates Keycloak OIDC and replaces `X-Workspace-ID` only from the verified `workspace_id` claim. The application independently verifies the Keycloak JWT using issuer, audience, JWKS, expiry, and algorithm checks. The Go and Rust services also require body/header workspace agreement. Caller-supplied tenant headers are never an authorization mechanism by themselves.

For self-hosted SSO, build the browser bundle with `VITE_AUTH_MODE=keycloak` and follow [Deployment](docs/DEPLOYMENT.md). Hosted preview authentication remains Kimi OAuth.

## Persistence boundary

The hosted web CRUD adapter continues to use MySQL/Drizzle. The separate production adapter in `api/queries/postgres.ts` and `db/pg-schema.ts` implements PostgreSQL CRUD with one connection and transaction per tenant operation, parameterized RLS context, rollback on failure, and no `BYPASSRLS`. Five adapter tests verify every table/column mapping and exercise CRUD, upserts, shared costs, cross-tenant isolation, and allocator-only quarantine against the real migrations. Do not point the hosted adapter's `DATABASE_URL` at PostgreSQL; production callers must use `withPostgresTenant` explicitly. Target-server role and deployment acceptance remains required, as tracked in [Verification and limitations](docs/VERIFICATION.md).

Creative files belong in object storage. The application persists object keys, not expiring URLs, database blobs, repository files, or `localStorage` content.

## Honest adapter behavior

- No ad campaign is created when a local campaign registry row is created.
- Validate-only approval proposals do not invoke external mutation APIs.
- Missing AI, media, payment, or ad-provider adapters produce `blocked` tool runs.
- Kimi website AI is text/LLM only. Image, avatar, voice, transcription, and video providers are separate credential-bound integrations.
- Billed or side-effecting AI calls are not automatically retried.
- Mojaloop party lookup, quotes, JWS, and settlement are never simulated.
- Unlabeled Kubecost allocations are quarantined, not discarded or guessed into a tenant.

## Documentation

- [Architecture and stack responsibilities](docs/ARCHITECTURE.md)
- [Video and Graphed traceability](docs/TRACEABILITY.md)
- [ROI and cost accounting](docs/COST_ACCOUNTING.md)
- [Security and tenancy](docs/SECURITY.md)
- [Deployment and operations](docs/DEPLOYMENT.md)
- [Verification status and limitations](docs/VERIFICATION.md)

## Contributing

Run all relevant checks before opening a pull request. Keep tenant authorization, second-person approval, idempotency, and cost-attribution tests with any change that touches those boundaries. Never include production secrets, creative assets, expiring object URLs, or generated cluster state in commits.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
