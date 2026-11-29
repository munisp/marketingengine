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
- Catalog-driven `/launchpad` with ten guided business-category playbooks each for Nigeria and Portugal, including a detailed Portuguese premium/executive transport playbook.
- Activated country/category workspaces with persistent setup checklists, NGN or EUR minor-unit ledgers, manual completed-sale entry, sales and settlement CSV imports, exact-reference reconciliation, and separate gross/campaign-linked/net/fee/pending/exception measures.
- A small category-relevant account stack drawn from eight Google, WhatsApp, Meta/Instagram, TikTok, LinkedIn, YouTube, website/measurement, and email setup guides, with official links, prerequisites, best practices, mistakes, and persistent namespaced progress.
- Draft-only Google, Meta, TikTok, and LinkedIn advertising plans with objective, offer, targeting, creative, timing, response capacity, destination, budget, duration, and contribution assumptions. Exact planned-spend and break-even arithmetic is planning assistance—not a performance forecast—and saving never connects an account, creates an advert, or spends money.
- Permission-based mailing-list growth through customers, genuine enquirers, events, partnerships, referrals, and useful sign-up offers; buying, renting, scraping, harvesting, and exchanging lists are expressly prohibited.
- Locally prepared, user-reviewed WhatsApp deep links and click records only—no automatic message, delivery, read, booking, or customer claim. Lite mode reduces returned rows and visual content without changing full-period totals.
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
| `db/` | The 36-table PostgreSQL/Drizzle application schema |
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

- 79 application tests pass across twelve files, including 23 PostgreSQL application integration tests and ten launchpad contract tests. All 20 country/category profiles activate through the real tenant-bound router; relevant-guide recommendations, namespaced progress, NGN/EUR draft plans, exact planning arithmetic, NGN/EUR isolation, idempotent imports, exact reconciliation, WhatsApp boundaries, lite totals, and read-only demo enforcement are covered.
- 10 Python analytics/workflow tests pass; Python source compilation and Temporal workflow/worker/schedule imports succeed.
- Ten PostgreSQL migrations apply; 51 database checks pass against 36 tables with RLS enabled and forced.
- Go and Rust checks were not rerun in this environment because their local toolchains are unavailable. Repository CI still runs `go test -mod=readonly ./...` and `cargo test --locked`; committed lockfiles remain present.
- Deployment contracts cover 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles.
- Production browser acceptance covers all 16 application/login routes at desktop and mobile widths with zero horizontal overflow and zero console, page, HTTP, or asset errors. Guided-growth acceptance exercises relevant NGN and EUR guide stacks, persistent namespaced checklist state, exact NGN 703.50 and EUR 125.00 draft arithmetic, saved drafts after reload, mobile disclosures after deliberate rendering waits, lite mode, and public-demo read-only controls. Earlier launchpad acceptance also exercises all 20 playbooks, sales/settlement imports, reconciliation exceptions, an intercepted `wa.me` click, and printing.
- The seeded SEO ledger reconciles exactly to $1,929.60 warehouse revenue, $180 content cost, $1,749.60 net contribution, and 972.0% ROI in both the API and browser KPI cards; zero-cost ROI remains unavailable.
- Application lint, TypeScript, and production build pass; the launchpad is emitted as a lazy-loaded production chunk.
- The production dependency audit reports zero known vulnerabilities. The full audit reports 13 development-only transitive advisories (12 moderate, one high) in nested development tooling; no production dependency is affected. The source/configuration credential scan reports no high-confidence embedded credentials.

Heavy cluster execution, clean-runner CI, target-server PostgreSQL roles, real object storage, live Kimi/provider integrations, and real payment-provider/WhatsApp delivery require separate environment verification. Launchpad payment rows are imported evidence, not live provider synchronization; WhatsApp links are prepared locally, not sent by the platform.

## Production identity

APISIX validates Keycloak OIDC and replaces `X-Workspace-ID` only from the verified `workspace_id` claim. The application independently verifies the Keycloak JWT using issuer, audience, JWKS, expiry, and algorithm checks. The Go and Rust services also require body/header workspace agreement. Caller-supplied tenant headers are never an authorization mechanism by themselves.

For self-hosted SSO, build the browser bundle with `VITE_AUTH_MODE=keycloak` and follow [Deployment](docs/DEPLOYMENT.md). Hosted preview authentication remains Kimi OAuth.

## Persistence boundary

PostgreSQL is the only application database in every environment. `db/pg-schema.ts` is the single 36-table Drizzle schema, and the application rejects non-PostgreSQL `DATABASE_URL` values rather than maintaining a MySQL fallback.

`api/queries/connection.ts` binds each public or authenticated tRPC call to a system or tenant transaction on one pooled connection. Tenant operations use parameterized transaction-local RLS context, nested onboarding uses savepoints, and failures roll back. System transactions do not bypass RLS; only narrowly scoped identity, onboarding, published-dashboard, and API-token discovery functions use `SECURITY DEFINER`. `deploy/postgres/runtime-grants.sql` grants the restricted runtime role its required table, sequence, and function access.

Five schema/CRUD/RLS adapter tests verify every table/column mapping, upserts, shared costs, cross-tenant isolation, and allocator-only quarantine. Twenty-three application integration tests exercise identity conversion, tenant-bound tRPC, nested savepoints, scoped token ingestion, published embeds, complete demo bootstrap, analytics, SEO/video/outbound governance, provider provenance, single-claim approval execution, all seven mocked TypeSafe decision workflows, pre-provider suppression, deterministic quotes, human overrides, decision idempotency, and the launchpad's country/category, guided-growth, draft-plan, sales, settlement, handoff, and lite-mode behavior through the real node-postgres driver. Target-server role and deployment acceptance remains required, as tracked in [Verification and limitations](docs/VERIFICATION.md).

Each activated launchpad profile owns a separate currency-specific ledger. Nigerian profiles use NGN kobo and Portuguese profiles use EUR cents; no FX conversion occurs. Offline sales never write to the existing `revenueEvents` analytics facts, preventing silent currency mixing or double counting. Sales/settlement totals use the selected reporting period, while checklist and handoff counts are explicitly all-time. Draft advertising plans live in the tenant-owned profile's `growth_plans` JSON object under the same forced-RLS policy; core setup and namespaced external-account progress remain separate.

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
- Launchpad reconciliation uses only imported rows and exact references within one tenant/profile. Cash needs no settlement; non-cash matches require the same currency and `sale gross = settlement net + provider fee`. Changed details for an existing reference conflict rather than rewriting history.
- A WhatsApp handoff creates a user-reviewed `wa.me` URL with `externalCallMade: false`. Preparing or clicking it is not evidence of sending, delivery, reading, an enquiry, a booking, or revenue.
- Campaign-linked launchpad sales are an attribution label, not incrementality. Launchpad return ratio/ROAS is unavailable because costs and sales may have unlike currencies or measurement bases.
- Saving an advertising draft makes no provider request and does not connect an account, create a campaign, authorize payment, spend money, or generate customers. Planned spend and break-even sales use only the operator's budget, duration, and contribution assumptions; they are not forecasts or provider quotations.
- Mailing-list setup requires a documented source and permission basis. Bought, rented, scraped, harvested, or exchanged lists are prohibited; a contact record, public address, or social follow does not prove consent or message delivery.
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
