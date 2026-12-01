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
- Advanced SEO with authorized bounded crawling, recurring audits, robots/sitemap/canonical/redirect/link/hreflang findings, JSON-LD checks and WebPage generation, PageSpeed lab/CrUX separation, rendering comparison, crawler-log analysis, dated SERP/local-grid observations, lexical keyword clusters, backlink/review/AI-answer imports, digital-PR briefs, controlled WordPress deployment and live verification, Business Profile reads, and evidence-based content-decay recommendations. Missing providers and unsupported conclusions remain explicit.
- Post-to-video with Kimi storyboards, rights approval, configured Kie/ElevenLabs/fal/Tesseract runs, real task IDs, status refresh, and object-key media outputs.
- Permissioned engager imports, restricted Apollo enrichment, suppression controls, second-person outbound approval, and idempotent Resend sending.
- Configured Meta insights and Google Ads search-term reads plus approval-gated Meta/Google campaign mutations with accurate external-call provenance.
- TypeSafe/Jev decision gateway with tenant shadow/advisory policies, seven bounded routing workflows, human accept/override review, idempotency, compact-state hashes, exact choice-option-order evidence, model/token/latency/cost provenance, and no direct downstream execution.
- Versioned Jev evaluation datasets built from human-reviewed decisions, immutable per-case results, ten-bin calibration, Brier/log-loss scoring, paired model and exact reversed-option regression, override/route-flip/confidence-drift measures, and manually linked tenant CRM/revenue outcome snapshots. Evaluation generation makes no provider call; linked outcomes do not prove causality or incrementality.
- Deterministic suppression checks, local-service eligibility and rate-card quotes; Jev never sends outreach, publishes content, clears rights, approves proposals, calculates ROI, or mutates ad platforms.
- Catalog-driven `/launchpad` with ten guided business-category playbooks each for Nigeria and Portugal, including a detailed Portuguese premium/executive transport playbook.
- Activated country/category workspaces with persistent setup checklists, NGN or EUR minor-unit ledgers, manual completed-sale entry, sales and settlement CSV imports, exact-reference reconciliation, and separate gross/campaign-linked/net/fee/pending/exception measures.
- A small category-relevant account stack drawn from eight Google, WhatsApp, Meta/Instagram, TikTok, LinkedIn, YouTube, website/measurement, and email setup guides, with official links, prerequisites, best practices, mistakes, and persistent namespaced progress.
- Draft-only Google, Meta, TikTok, and LinkedIn advertising plans with objective, offer, targeting, creative, timing, response capacity, destination, budget, duration, and contribution assumptions. Exact planned-spend and break-even arithmetic is planning assistance—not a performance forecast—and saving never connects an account, creates an advert, or spends money.
- Permission-based mailing-list growth through customers, genuine enquirers, events, partnerships, referrals, and useful sign-up offers; buying, renting, scraping, harvesting, and exchanging lists are expressly prohibited.
- Locally prepared, user-reviewed WhatsApp deep links and click records only—no automatic message, delivery, read, booking, or customer claim. Lite mode reduces returned rows and visual content without changing full-period totals.
- `/revenue` implements the no-upfront-fee commercial model: immutable accepted agreement versions, eligible-channel and attribution-window rules, new/existing/repeat-customer evidence, readiness and unit-economics gates, enquiry-to-sale-to-settlement assessment, deterministic minor-unit success fees, refund/chargeback/tax/pass-through adjustments, disputes, immutable statements and credit lines, and line-level invoice explanations.
- Acquisition and CRM with origin-bound public forms, abuse-controlled touchpoints, lead assignment/stages/activities/recycling, revenue-enquiry links, and privacy-reviewed HubSpot synchronization. Provider contact acceptance is not engagement, a sale, or marketing permission.
- Approved Meta/Google creative and campaign deployment with immutable creative snapshots/hashes, second-person review, provider-resource evidence, read-back verification, and one-attempt execution boundaries.
- Revenue closure with normalized Stripe sales/settlements, immutable statement collections, Resend statement delivery, Stripe Checkout links, and explicit paid-state evidence. Checkout creation and email acceptance are not payment or inbox delivery.
- Conversion feedback is privacy-reviewed, payload-hashed, and deduplicated. Unconfigured providers remain blocked with no request; tenant-owned Google Ads and Meta adapters record actual acceptance evidence without claiming attribution verification or incrementality. Controlled experiments include immutable pseudonymous assignments/exposures and return `insufficient_data` when the declared design or sample is inadequate.
- Permissioned email/WhatsApp lists, imports, segments, templates, campaigns, lifecycle sequences, independent approval, suppression, signed webhooks, and separate provider acceptance/delivery/reply evidence.
- Facebook Page draft/schedule/publish/read-back workflows and bounded comment synchronization, plus tenant-owned Postiz Cloud/self-hosted credentials, discovered channel schemas, independently approved scheduled publishing, server-side rights-cleared media upload, idempotent webhook receipts, separate API reconciliation, and dated provider-labelled channel/post analytics. Scheduled is not published, webhook content is not publication evidence, and provider post/comment/engagement evidence never becomes automatic consent, lead, customer, spend, revenue, or incrementality evidence.
- Final-video object-key artifacts with checksum/size/duration/read-back constraints and no completed status without verified stored evidence.
- English/European Portuguese browser-local interface localization with locale-aware formatting and English fallback for unknown specialist/provider content.
- Device-local offline sales drafts with bounded storage, explicit idempotent synchronization, SHA-256 payload identity, advisory-lock retry serialization, immutable receipts, and conflict preservation. Unsynced drafts are not server data or report inputs.
- Audited workspace export, retention/legal hold, immediate closure write blocking, second-person offboarding/purge, credential/token/schedule shutdown, eligible object cleanup, and preserved financial/reporting/evaluation evidence. Retained evidence is not complete erasure.
- Dashboard builder, saved structured queries, tokenized embeds, scheduled internal jobs, and scoped API tokens.
- Truthful connector capabilities with four managed incremental pipelines: GA4, Stripe, Shopify, and HubSpot. GA4 and Shopify include bounded pagination, cursor overlap, normalized idempotent records, dead letters, and source evidence; every provider remains explicitly unverified by this release.
- Stable read-only API version `2026-12-01`, ten-tool MCP endpoint, typed JavaScript SDK, and read-only CLI over governed tenant data. REST also exposes discovered Postiz channels, redacted social-post states, and dated social metrics. Tokens require `analytics:read`; arbitrary SQL, provider settings/evidence, credential material, and internal identity IDs are not exposed.
- Explicit tool-run cost and execution evidence separating unpriced, estimated, provider-reported, platform-charge, and mixed semantics. Unknown cost is SQL `NULL`, never a fabricated zero.
- `/intelligence` provides immutable competitor-ad, AI-visibility, and competitive-SEO observations, deliberate one-call Kimi measurement, Meta Ad Library reads, recurring schedules, and flexible per-column manual/Apollo enrichment grids. Imports are not live-provider acceptance; competitive SEO remains blocked without a supported provider.
- `/platform` provides signed read-only Slack collaboration, inspectable visibility-scoped workspace memory, owned-asset creative batch plans, deterministic transcript QA, four installable first-party plugins, reviewed runtime plans, and managed-resource desired state. Planning does not execute code or provision infrastructure.
- Scheduled performance and revenue-evidence reports with bounded source aggregation, current/stale/no-source freshness, Markdown object storage, independent metadata/byte read-back, per-user notification preferences, separate in-app/Resend delivery evidence, and authenticated short-lived downloads. Report bytes and persistent signed URLs are never stored in PostgreSQL or source control.
- Go TigerBeetle/Mojaloop ledger bridge, Rust DataFusion/Parquet query service, and Python Temporal/Flink/Spark/Ray/Sedona workers.
- PostgreSQL migrations with forced RLS, composite tenant foreign keys, coarse-geo restrictions, and allocator-only Kubecost quarantine.
- PostgreSQL/Drizzle as the only application control plane, with transaction-scoped tenant, actor, and allocator context in every environment.
- Kafka fact contract, Delta/Parquet lakehouse jobs, ClickHouse deduplication contracts, Dapr components, APISIX/Keycloak configuration, and Kubernetes security policies.
- Responsive PWA interface with route-level code splitting.

See [Feature traceability](docs/TRACEABILITY.md) for video/Graphed workflow coverage and explicit provider boundaries, and the [extensive Graphed gap analysis](docs/GRAPHED_GAP_ANALYSIS.md) for the current 44-area comparison, packaging inconsistencies, and prioritized P0/P1/P2 roadmap. Full live Graphed parity is not claimed.

## Commercial promise and success-fee model

Marketing Engine helps suitable small businesses organize guided, measurable customer acquisition. **There is no upfront platform fee.** The agreed success fee applies only to eligible, platform-attributed revenue that the business actually collects. Results vary; customers, revenue, profit, uplift, and incrementality are not guaranteed.

Each accepted commercial agreement fixes the percentage, eligible source channels, inclusive attribution window, refund waiting period, repeat-purchase treatment, processing-fee treatment, exclusions, media-spend separation, and dispute terms. Accepted terms cannot be edited; a new draft supersedes the old version only when deliberately accepted. Recalculation retains the agreement version originally used by an assessment.

```text
Eligible collected revenue
  = qualifying new-customer payments received
  − refunds − chargebacks − taxes − excluded pass-through charges
  − processing fees only when the signed agreement deducts them

Success fee = eligible collected revenue × agreed basis points / 10,000
```

All money uses non-negative integer minor units. Fee calculation rounds half-up deterministically. The evidence chain is accepted agreement → permissioned enquiry → qualified/won opportunity → completed sale → collected payment → deterministic settlement reconciliation → adjustments → statement. Campaign linkage alone is not billing eligibility or causality. Unknown/existing customers, pre-enquiry customers, disallowed repeats, out-of-window sales, ineligible channels, pending or mismatched non-cash settlements, unconfirmed cash, and disputed assessments do not enter new charges.

Assessment and statement issuance are separate actions. Issued lines are immutable at database level. Later adjustments recalculate the current assessment and create a charge or positive-magnitude credit line for only the remaining delta; existing documents are never rewritten. Statements wait for the agreement's refund window. Credit-only statements can have a negative net total while assessed fees remain non-negative.

Readiness requires lawful fulfilment, accurate records, separate media spend, a response owner and staffed hours, capacity, customer contribution, expected eligible revenue, and platform operating-cost assumptions. Acceptance is blocked when entered economics do not cover entered service costs. These are planning assumptions, not forecasts. See [Architecture](docs/ARCHITECTURE.md), [Deployment](docs/DEPLOYMENT.md), and [Verification](docs/VERIFICATION.md) for implementation and acceptance boundaries.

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

| Path                     | Purpose                                                                      |
| ------------------------ | ---------------------------------------------------------------------------- |
| `src/`                   | React product interface and PWA                                              |
| `api/`                   | Hono/tRPC application, analytics, ingestion, identity, approvals, storage    |
| `contracts/`             | Shared connector, workflow, warehouse, and CSV contracts                     |
| `db/`                    | The 108-table PostgreSQL/Drizzle application schema                          |
| `deploy/postgres/`       | PostgreSQL migrations, RLS, identity functions, and runtime grants           |
| `deploy/events/`         | Versioned Kafka JSON Schema                                                  |
| `deploy/clickhouse/`     | Analytical tables                                                            |
| `deploy/apisix/`         | OIDC gateway declarative configuration                                       |
| `deploy/kubernetes/`     | Workloads, services, ingress, and network policies                           |
| `deploy/dapr/`           | Scoped Kafka and Redis components                                            |
| `deploy/vendors/`        | Vendor deployment profiles; reconcile with pinned charts before installation |
| `services/ledger-go/`    | TigerBeetle, Kafka, and Mojaloop service                                     |
| `services/query-rs/`     | Allowlisted DataFusion queries over Parquet                                  |
| `services/analytics-py/` | Temporal, Flink, Spark, Delta, Ray, Sedona, and Kubecost workers             |
| `scripts/`               | Repeatable PostgreSQL and deployment verification                            |
| `sdk/`                   | Typed, read-only JavaScript client for stable v1 API contracts               |
| `bin/`                   | Read-only `marketing-engine` command-line interface                          |
| `docs/`                  | Architecture, deployment, security, parity, and accounting documentation     |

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

### Stable read-only interfaces

Create a workspace API token with only `analytics:read`. REST and MCP share API version `2026-12-01` and never expose arbitrary SQL.

```bash
export MARKETING_ENGINE_URL=http://localhost:3000
export MARKETING_ENGINE_TOKEN='replace-with-a-workspace-token'

# Read-only CLI
node bin/marketing-engine.mjs capabilities --workspace 42
node bin/marketing-engine.mjs observations --workspace 42 \
  --kind ai_visibility --start 2026-11-01 --end 2026-11-30 --limit 20

# Equivalent REST read
curl -sS -H "Authorization: Bearer $MARKETING_ENGINE_TOKEN" \
  "$MARKETING_ENGINE_URL/api/v1/workspaces/42/connections"
```

The SDK exposes `capabilities`, `connections`, `syncs`, `observations`, `memory`, and `analytics` methods, with a default 30-second timeout and redirect rejection. The same versioned REST section endpoint additionally accepts `postiz_channels`, `social_posts`, and `social_metrics`; these reads return discovered channel metadata, redacted local publishing states, and provider-labelled observations without credentials, provider settings, provider evidence, or idempotency keys:

```js
import { MarketingEngineClient } from "./sdk/index.mjs";

const client = new MarketingEngineClient({
  baseUrl: process.env.MARKETING_ENGINE_URL,
  token: process.env.MARKETING_ENGINE_TOKEN,
});
const result = await client.observations(42, { kind: "competitor_ad", limit: 20 });
console.log(result);
```

`POST /api/ingest/mcp` implements JSON-RPC `initialize`, `tools/list`, and `tools/call`. Available read tools are `warehouse.explore_schema`, `warehouse.query`, `warehouse.list_sync_runs`, `warehouse.list_connections`, `platform.list_capabilities`, `intelligence.list_observations`, `workspace.recall`, `postiz.list_channels`, `social.list_posts`, and `social.list_metrics`. Tool calls require the same scoped bearer token and workspace binding as REST. No MCP or public-v1 tool creates, uploads, schedules, immediately publishes, rotates, deletes, or executes provider work.

For Slack, configure `SLACK_SIGNING_SECRET`, install the Slack Read Only plugin with the explicit Slack team ID, and point the slash command to `/api/collaboration/slack/commands`. Requests require a valid five-minute HMAC signature; responses are ephemeral and read-only. Disabling the plugin disables the binding.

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

Current local and clean-runner results:

- 183 application tests pass across 25 files, including 64 PostgreSQL application integration tests and five schema/CRUD/RLS adapter tests. The Graphed increment adds twelve contract tests and six PostgreSQL workflows; Postiz adds four contract tests and one comprehensive PostgreSQL workflow covering encrypted credentials, channel/schema discovery, exact multipart media bytes, independent approval, one-attempt scheduling, idempotent webhooks, API-only publication reconciliation, staged analytics, read-only REST/MCP, and blocked/failed provenance.
- 21 Python analytics/workflow tests pass; Python source compilation and Temporal workflow/worker/schedule imports succeed.
- Twenty-eight PostgreSQL migrations apply; 175 database checks pass against 108 tables with RLS enabled and forced, including Postiz channel, webhook-token/receipt, and social-metric tables, immutable observation/collaboration evidence, explicit nullable tool costs, lifecycle constraints, provider-attempt boundaries, and cross-tenant isolation.
- GitHub clean-runner [run 46549771119](https://github.com/munisp/marketingengine/actions/runs/46549771119) passed application, Python, Go, Rust, and secret-scan jobs at commit `2c5d9145e13d951ad56965ee3a702378e5554bfc`. Go/Rust toolchains remain unavailable locally; the clean-runner result is the authoritative service-check evidence for that exact commit.
- The rendered-manifest job in that run failed because `kubectl apply --dry-run=client --validate=false` attempted API discovery without a cluster. The reproduced correction renders the same manifests and validates all 24 Kubernetes documents offline. Publishing the workflow correction still requires workflow-file write permission, so an all-green final run is not yet claimed.
- Deployment contracts cover 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles. The web and Temporal-worker manifests share the internal automation token reference and private application URL.
- The prior 16-route browser sweep passed at 1440×1000 and 390×844 with no horizontal overflow, unexpected console/page errors, failed same-origin requests, or asset failures. The new `/intelligence` and `/platform` routes separately passed all eight tabs at both viewport sizes against the production bundle, with zero console errors, failed requests, or document-level overflow; privileged controls were disabled in the read-only state.
- Offline browser acceptance covers device-only save/reload, explicit synchronization, immutable receipt refresh, changed-content conflict preservation, and the focused 390px outbox. Lifecycle acceptance covers retention/legal hold, export storage outcomes, same-person approval rejection, immediate write blocking, cancellation, and write restoration. Portuguese localization persists across reload and public-demo controls remain read-only.
- Postiz browser acceptance used the production Hono bundle and an isolated synthetic writable workspace. Operations credential saving remained encrypted/action-required with no provider request; all five Social tabs passed at 1440×1000 and 390×844 with no console/page errors, failed same-origin requests, or asset failures. Document-level overflow was explicitly measured at mobile width, where wide content remained in local scroll containers; desktop pages and forms were visually inspected. Untested connections kept discovery/token actions disabled. Synthetic identity, PGlite, and saved fixture credentials are not live provider or target-infrastructure acceptance.
- Application lint, TypeScript, and production build pass. The production dependency audit reports zero known vulnerabilities.

Heavy cluster execution, an all-green final clean-runner workflow, target-server PostgreSQL roles, real object storage, live Kimi/provider integrations, and real payment/messaging/social delivery require separate environment verification. Live Postiz Cloud/self-hosted account discovery, media acceptance, scheduling/publication, webhook delivery, and channel/post analytics are unverified; mocked provider responses and browser fixtures establish only local contracts. Launchpad CSV payment rows are imported evidence, not live provider synchronization; launchpad WhatsApp links are prepared locally, while the separate permissioned-messaging adapter requires signed provider evidence and live acceptance. Commercial agreement text is operational product logic, not jurisdiction-specific legal or tax advice; each tenant must obtain appropriate review. Google Ads/Meta conversion-feedback adapters are implemented and contract-tested locally, but no live provider acceptance is claimed.

## Production identity

APISIX validates Keycloak OIDC and replaces `X-Workspace-ID` only from the verified `workspace_id` claim. The application independently verifies the Keycloak JWT using issuer, audience, JWKS, expiry, and algorithm checks. The Go and Rust services also require body/header workspace agreement. Caller-supplied tenant headers are never an authorization mechanism by themselves.

For self-hosted SSO, build the browser bundle with `VITE_AUTH_MODE=keycloak` and follow [Deployment](docs/DEPLOYMENT.md). Hosted preview authentication remains Kimi OAuth.

## Persistence boundary

PostgreSQL is the only application database in every environment. `db/pg-schema.ts` is the single 108-table Drizzle schema, and the application rejects non-PostgreSQL `DATABASE_URL` values rather than maintaining a MySQL fallback.

`api/queries/connection.ts` binds each public or authenticated tRPC call to a system or tenant transaction on one pooled connection. Tenant operations use parameterized transaction-local RLS context, nested onboarding uses savepoints, and failures roll back. System transactions do not bypass RLS; only narrowly scoped identity, onboarding, published-dashboard, API-token, hash-only Postiz webhook-token, and bounded social-scheduler discovery functions use `SECURITY DEFINER`. `deploy/postgres/runtime-grants.sql` grants the restricted runtime role its required table, sequence, and function access.

Five schema/CRUD/RLS adapter tests verify every table/column mapping, upserts, shared costs, cross-tenant isolation, and allocator-only quarantine. Sixty-four application integration tests exercise identity conversion, tenant-bound tRPC, nested savepoints, scoped token ingestion, published embeds, complete demo bootstrap, analytics, provider governance, launchpad and revenue workflows, acquisition/CRM, messaging, direct-Meta and Postiz social publishing, reporting, Jev evaluation, offline synchronization, lifecycle behavior, managed GA4/Shopify synchronization, REST/MCP scope enforcement, cost evidence, signed Slack binding, private memories, creative QA, and reviewed desired-state control planes through the real node-postgres driver. Target-server role and deployment acceptance remains required, as tracked in [Verification and limitations](docs/VERIFICATION.md).

Each activated launchpad profile owns a separate currency-specific ledger. Nigerian profiles use NGN kobo and Portuguese profiles use EUR cents; no FX conversion occurs. Offline sales never write to the existing `revenueEvents` analytics facts, preventing silent currency mixing or double counting. Sales/settlement totals use the selected reporting period, while checklist and handoff counts are explicitly all-time. Draft advertising plans live in the tenant-owned profile's `growth_plans` JSON object under the same forced-RLS policy; core setup and namespaced external-account progress remain separate.

Creative files belong in object storage. The application persists object keys, not expiring URLs, database blobs, repository files, or `localStorage` content.

## Honest adapter behavior

- No ad campaign is created when a local campaign registry row is created.
- Validate-only approval proposals do not invoke external mutation APIs.
- Missing provider configuration produces `blocked` records; attempted provider failures produce `failed` records. Neither is presented as external success.
- Implemented adapters persist whether an external call was actually made. Unsupported catalog tools remain explicitly blocked or route to a governed module.
- Connector catalog entries report their actual sync implementation and managed entities. All provider acceptance remains `not_verified_by_this_release`; imported or contract-test rows are not live synchronization evidence.
- Tool cost is `NULL` when unpriced. Estimates, provider-reported amounts, platform charges, usage, and execution evidence are separate fields; model tokens are not provider-reported monetary cost.
- Dated observations and collaboration-query evidence are immutable. A mention, citation, ad snapshot, or imported SEO metric is not attribution, incrementality, market share, customer acquisition, or revenue uplift.
- Runtime plans and managed-resource requests are desired state only. They make no external provisioner call and do not establish observed infrastructure, deployment, or production readiness.
- Kimi website AI is text/LLM only. Image, avatar, voice, transcription, and video use separate configured provider adapters.
- Billed or side-effecting AI/provider calls are not automatically retried.
- Postiz credential saving does not mark a connection tested or connected. Cloud uses only `https://api.postiz.com/public/v1`; self-hosted roots require HTTPS and `/public/v1`, with embedded credentials, query strings, and fragments rejected. The tenant secret is sent in the direct `Authorization` header and is never returned after encryption.
- A Postiz channel is usable only after actual discovery under a tested connection. Approved rights-cleared workspace media is read from object storage and uploaded server-side. Each local post receives at most one deliberate schedule submission: pre-request validation failure is `blocked`, attempted provider failure is `failed`, and repeating dispatch of `scheduled`/`published` work makes no new submission.
- Postiz `scheduled` records provider acceptance of a future schedule only. `published` requires a later API read returning `PUBLISHED` with a valid provider date and reconciliation evidence; a webhook payload alone cannot publish. Channel/post metrics retain provider labels and aggregation semantics and never insert warehouse spend, conversion, customer, revenue, or incrementality facts.
- TypeSafe runs persist requested/resolved model, policy mode, usage, latency, calculated cost, route confidence, and `externalCallMade`. Mocked decision contracts are not live TypeSafe acceptance; shadow/advisory recommendations never execute downstream actions.
- Mojaloop party lookup, quotes, JWS, and settlement are never simulated.
- Launchpad reconciliation uses only imported rows and exact references within one tenant/profile. Cash needs no settlement; non-cash matches require the same currency and `sale gross = settlement net + provider fee`. Changed details for an existing reference conflict rather than rewriting history.
- A WhatsApp handoff creates a user-reviewed `wa.me` URL with `externalCallMade: false`. Preparing or clicking it is not evidence of sending, delivery, reading, an enquiry, a booking, or revenue.
- Campaign-linked launchpad sales are an attribution label, not incrementality. Launchpad return ratio/ROAS is unavailable because costs and sales may have unlike currencies or measurement bases.
- Saving an advertising draft makes no provider request and does not connect an account, create a campaign, authorize payment, spend money, or generate customers. Planned spend and break-even sales use only the operator's budget, duration, and contribution assumptions; they are not forecasts or provider quotations.
- Mailing-list setup requires a documented source and permission basis. Bought, rented, scraped, harvested, or exchanged lists are prohibited; a contact record, public address, or social follow does not prove consent or message delivery.
- Revenue eligibility is contractual attribution, not proof of incrementality. Only collected, verified, eligible new-customer revenue under an accepted immutable agreement can be charged. Pending, mismatched, unconfirmed-cash, repeat, existing-customer, out-of-window, ineligible-channel, and disputed amounts are excluded from new statements.
- Recording an adjustment does not alter issued statement lines. Recalculation and deliberate credit/charge issuance preserve the audit trail and prevent duplicate billing.
- Preparing conversion feedback stores no raw customer reference in the local payload hash and performs no provider call. Deliberate Google Ads/Meta delivery requires eligible verified evidence, tenant-owned encrypted credentials, source-preserved click IDs, and provider-specific inputs. Request acceptance is not attribution verification, ad-report inclusion, delivery, or incrementality; human reconciliation is not automated read-back.
- Offline drafts remain only on the device until explicit synchronization succeeds. Identical retries reuse immutable receipts, changed draft IDs conflict rather than overwrite, and no payment provider is contacted.
- Workspace export/offboarding/purge require their audited lifecycle states and approvals. Legal hold blocks purge, and preserved financial/reporting/evaluation/audit evidence means a retention hold is not complete erasure.
- Experiment completion requires controlled-design confirmation and the persisted minimum sample. Otherwise the outcome is `insufficient_data`; a completed test is period/design-specific and never a guarantee.
- Advanced SEO crawling, CMS acceptance, live-page verification, URL Inspection, and indexing acceptance are separate states. No generic indexing request is made; imported backlinks/reviews/AI answers and synthetic browser fixtures are not live provider evidence. Lab vitals, field vitals, AI crawler hits, AI citations, map-grid positions, and keyword clusters are not exchanged for one another or converted into ranking/traffic/revenue promises.
- Unlabeled Kubecost allocations are quarantined, not discarded or guessed into a tenant.

## Documentation

- [Architecture and stack responsibilities](docs/ARCHITECTURE.md)
- [Video and Graphed workflow traceability](docs/TRACEABILITY.md)
- [Current Graphed feature comparison, gap analysis, and roadmap](docs/GRAPHED_GAP_ANALYSIS.md)
- [ROI and cost accounting](docs/COST_ACCOUNTING.md)
- [Security and tenancy](docs/SECURITY.md)
- [Deployment and operations](docs/DEPLOYMENT.md)
- [Verification status and limitations](docs/VERIFICATION.md)

## Contributing

Run all relevant checks before opening a pull request. Keep tenant authorization, second-person approval, idempotency, and cost-attribution tests with any change that touches those boundaries. Never include production se
