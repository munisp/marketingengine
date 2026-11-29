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
- Validate-only or execution-capable proposals, second-person review, read-only brand campaigns, spend caps, explicit provider write enablement, and tenant audit records.
- SEO/AI SEO with Search Console sync and URL Inspection, Firecrawl research, Kimi briefs/drafts, independent publication, warehouse outcomes, content costs, and ROI.
- Post-to-video with Kimi storyboards, rights approval, configured Kie/ElevenLabs/fal/Tesseract runs, real task IDs, status refresh, and object-key media outputs.
- Permissioned engager imports, restricted Apollo enrichment, suppression controls, second-person outbound approval, and idempotent Resend sending.
- Configured Meta insights and Google Ads search-term reads plus approval-gated Meta/Google campaign mutations with accurate external-call provenance.
- TypeSafe/Jev decision gateway with tenant shadow/advisory policies, seven bounded routing workflows, human accept/override review, idempotency, compact-state hashes, model/token/latency/cost provenance, and no direct downstream execution.
- Deterministic suppression checks, local-service eligibility and rate-card quotes; Jev never sends outreach, publishes content, clears rights, approves proposals, calculates ROI, or mutates ad platforms.
- Dashboard builder, saved structured queries, tokenized embeds, scheduled internal jobs, and scoped API tokens.
- Go TigerBeetle/Mojaloop ledger bridge, Rust DataFusion/Parquet query service, and Python Temporal/Flink/Spark/Ray/Sedona workers.
- PostgreSQL migrations with forced RLS, composite tenant foreign keys, coarse-geo restrictions, and allocator-only Kubecost quarantine.
- PostgreSQL/Drizzle as the only application control plane, with transaction-scoped tenant, actor, and allocator context in every environment.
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
| `db/` | The 32-table PostgreSQL/Drizzle application schema |
| `deploy/postgres/` | PostgreSQL migrations, RLS, identity functions, and runtime grants |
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

Requirements: Node.js 22, npm, Python 3.12, and PostgreSQL for the application control plane. Go and Rust toolchains are required only for their respective service checks.

```bash
npm ci
cp .env.example .env
# Configure a PostgreSQL DATABASE_URL and the authentication settings.
# Apply deploy/postgres/migrations and runtime-grants.sql as documented in docs/DEPLOYMENT.md.
npm run dev
```

The development server listens on `http://localhost:3000`. Do not commit `.env` or any credential. The application rejects non-PostgreSQL `DATABASE_URL` values; there is no MySQL fallback.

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

- 62 application tests pass across eleven files, including 16 PostgreSQL application integration tests, 19 SEO/growth/media/ad-provider/TypeSafe/decision contract tests, five schema/CRUD/RLS adapter tests, and signed Keycloak/JWKS verification.
- 10 Python analytics/workflow tests pass; Python source compilation and Temporal workflow/schedule imports succeed.
- Eight PostgreSQL migrations apply; 30 database checks pass against 32 tables with RLS enabled and forced.
- Go module resolution, formatting, module-tidiness comparison, tests, and vet pass with a committed `go.sum`.
- Rust formatting, four tests, and strict Clippy pass on Rust 1.88 with a committed `Cargo.lock`.
- Deployment contracts cover 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles.
- The isolated production bundle cold-starts without adjacent `node_modules` and passes health, readiness, shell, tRPC, and complete demo-bootstrap checks against PostgreSQL.
- Desktop browser acceptance passes for 15 application/login routes; mobile acceptance covers the same 15 routes, navigation, and zero horizontal overflow. Both complete with zero console, page, or HTTP errors. The gateway additionally passes seven-tab, read-only policy, local-service control, and mobile-navigation checks.
- The seeded SEO ledger reconciles exactly to $1,929.60 warehouse revenue, $180 content cost, $1,749.60 net contribution, and 972.0% ROI in both the API and browser KPI cards; zero-cost ROI remains unavailable.
- Application lint, TypeScript, and production build pass.
- The production dependency audit reports zero known vulnerabilities, and the source/configuration credential scan reports no high-confidence embedded credentials.

Heavy cluster execution, live Kimi structured output, real object storage, live provider integrations, and clean-runner CI require separate environment verification.

## Production identity

APISIX validates Keycloak OIDC and replaces `X-Workspace-ID` only from the verified `workspace_id` claim. The application independently verifies the Keycloak JWT using issuer, audience, JWKS, expiry, and algorithm checks. The Go and Rust services also require body/header workspace agreement. Caller-supplied tenant headers are never an authorization mechanism by themselves.

For self-hosted SSO, build the browser bundle with `VITE_AUTH_MODE=keycloak` and follow [Deployment](docs/DEPLOYMENT.md). Hosted preview authentication remains Kimi OAuth.

## Persistence boundary

PostgreSQL is the only application database in every environment. `db/pg-schema.ts` is the single 32-table Drizzle schema, and the application rejects non-PostgreSQL `DATABASE_URL` values rather than maintaining a MySQL fallback.

`api/queries/connection.ts` binds each public or authenticated tRPC call to a system or tenant transaction on one pooled connection. Tenant operations use parameterized transaction-local RLS context, nested onboarding uses savepoints, and failures roll back. System transactions do not bypass RLS; only narrowly scoped identity, onboarding, published-dashboard, and API-token discovery functions use `SECURITY DEFINER`. `deploy/postgres/runtime-grants.sql` grants the restricted runtime role its required table, sequence, and function access.

Five schema/CRUD/RLS adapter tests verify every table/column mapping, upserts, shared costs, cross-tenant isolation, and allocator-only quarantine. Sixteen additional application tests exercise identity conversion, tenant-bound tRPC, nested savepoints, scoped token ingestion, published embeds, complete demo bootstrap, analytics, SEO/video/outbound governance, provider provenance, single-claim approval execution, all seven mocked TypeSafe decision workflows, pre-provider suppression, deterministic quotes, human overrides, and decision idempotency through the real node-postgres driver. Target-server role and deployment acceptance remains required, as tracked in [Verification and limitations](docs/VERIFICATION.md).

Creative files belong in object storage. The application persists object keys, not expiring URLs, database blobs, repository files, or `localStorage` content.

## Honest adapter behavior

- No ad campaign is created when a local campaign registry row is created.
- Validate-only approval proposals do not invoke external mutation APIs.
- Missing provider configuration produces `blocked` records; attempted provider failures produce `failed` records. Neither is presented as external success.
- Implemented adapters persist whether an external call was actually made. Unsupported catalog tools remain explicitly blocked or route to a governed module.
- Kimi website AI is text/LLM only. Image, avatar, voice, transcription, and video use separate configured provider adapters.
- Billed or side-effecting AI/provider calls are not automatically retried.
- TypeSafe runs persist requested/resolved model, policy mode, usage, latency, calculated cost, route confidence, and `externalCallMade`. Mocked decision contracts are not live TypeSafe acceptance; shadow/advisory recommendations never execute downstream actions.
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
