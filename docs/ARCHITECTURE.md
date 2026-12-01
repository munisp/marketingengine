# Architecture

## Design intent

Marketing Engine separates analytical reads from controlled writes. Ad platforms, commerce systems, CRMs, files, and internal ledgers produce normalized facts. The warehouse and lakehouse answer questions. External mutations travel through a separate proposal, validation, approval, execution, and audit path.

This avoids three common failure modes: treating ad-platform-reported revenue as complete ROI, allowing an agent to mutate spend directly, and trusting a caller-supplied tenant identifier.

## Runtime planes

### Experience and control plane

- React 19, TypeScript, Vite, Tailwind, and shadcn/ui provide the product interface and PWA. The local-only `en`/`pt-PT` preference drives exact-message translation, host-element attributes, document language, and locale-aware date/number formatting. Unknown specialist/provider messages and intentional tenant/catalog/evidence content fall back to English; no server-side preference synchronization is claimed.
- Hono and tRPC expose validated application APIs; REST is used for ingestion, health, OAuth, and non-tRPC callers.
- PostgreSQL/Drizzle is the only application control-plane database in hosted and self-hosted environments. `DATABASE_URL` values that are not PostgreSQL are rejected deliberately.
- Every tRPC procedure runs inside a system or tenant transaction on one pooled connection. `AsyncLocalStorage` binds queries to that transaction; nested onboarding work uses savepoints so uncommitted workspace rows remain visible and outer identity context is restored.
- Tenant transactions set `app.workspace_id`, `app.user_id`, and `app.cost_allocator` with bound parameters. System transactions do not bypass RLS; narrowly scoped `SECURITY DEFINER` functions handle identity, onboarding, published-dashboard discovery, API-token discovery, hash-only Postiz webhook-token routing, and bounded social-scheduler identifier discovery only.
- Keycloak provides self-hosted OIDC. Hosted preview authentication uses Kimi OAuth.
- APISIX terminates external traffic, verifies OIDC, rate-limits requests, and replaces tenant headers from verified claims. open-appsec protects the gateway.
- Dapr supplies scoped Kafka pub/sub and Redis state components. Direct service clients remain where deterministic ledger and event semantics require them.

### Growth and provider workflows

- `/seo` separates finalized Search Console facts from warehouse conversions/revenue. Firecrawl research, URL Inspection, Kimi briefs/drafts, human editing, independent publication, content costs, and ROI share one tenant-scoped project ledger.
- `/video` turns approved source content into a Kimi storyboard, then requires human editing, independent approval, and rights clearance before billable Kie, ElevenLabs, fal, or configured Tesseract motion-edit runs. Asynchronous provider IDs are refreshed deliberately; generated media is persisted by object key.
- `/growth` admits only manual/imported business records with source and permission metadata. Apollo personal-email and phone revelation are disabled. Resend sending requires second-person approval, an opt-out footer, and a stable idempotency key; unsubscribed records are suppressed.
- Meta insights and Google Ads search-term tools make one configured read and persist `externalCallMade` plus provider request provenance. Media, enrichment, outbound, and write tools route to their dedicated modules instead of bypassing governance.
- Approval execution claims a proposal once, rechecks brand/spend-cap rules, requires matching connection write access and provider-specific write enablement, and updates the local campaign only after provider acceptance. Validate-only proposals never call a provider.
- Provider helpers use bounded responses, timeouts, no redirects, credential-safe errors, and no automatic retry of billed or side-effecting calls. Missing configuration is `blocked`; a rejected attempted request is `failed`; neither is reported as success.

### Social publishing and Postiz

- `/social` keeps direct Facebook Page publishing and Postiz scheduling in the same local draft → independent approval → deliberate dispatch → reconciliation ledger. Postiz credentials are tenant-owned AES-256-GCM envelopes. Cloud is pinned to `https://api.postiz.com/public/v1`; self-hosted HTTPS roots must end in `/public/v1`, and provider authentication uses the direct `Authorization` header. Saving a credential does not test or connect it.
- Postiz integration and settings reads discover actual channels and their schemas rather than a fixed network list. `postiz_channels` stores tenant-composite channel metadata and bounded provider rules. Caller `__type` values are discarded; the discovered identifier is added only when the governed schedule payload is constructed.
- Approved rights-cleared creative media is read from workspace-owned object storage and uploaded through one bounded multipart request with `adjust=false`. Scheduling makes exactly one deliberate `POST /posts` attempt per local post, with no automatic retry. Validation failure before request entry is `blocked`; attempted failure is `failed`; repeated dispatch of `scheduled` or `published` work is idempotent.
- Migration `0028_postiz_integration.sql` adds forced-RLS channel, callback-token, webhook-receipt, and social-metric tables plus lifecycle/evidence constraints on `social_posts`. Secret callback tokens are shown once and stored only as hashes. Public receipts are size-bounded JSON objects persisted idempotently through restricted hash-only token discovery; they are hints, not publication proof.
- `scheduled` means Postiz accepted a future schedule and has no publication timestamp. A separate bounded post-list API read must match the external post/integration, return `PUBLISHED`, and supply a valid provider date before `published`, publication URL, verification, and reconciliation evidence are stored. Channel/post analytics retain provider labels, aggregation, ratio, and non-daily semantics in `social_metric_observations`; they do not write performance, spend, customer, revenue, or incrementality facts.
- Versioned REST/MCP adds read-only `postiz_channels`, redacted `social_posts`, and `social_metrics` sections through `postiz.list_channels`, `social.list_posts`, and `social.list_metrics`. Jev and public agents receive no credential, upload, schedule, immediate-publish, token-rotation, deletion, or autonomous-execution capability.

### Advanced SEO evidence and deployment

- Migration `0012_advanced_seo.sql` adds seven forced-RLS resources: authorized sites, crawl runs, crawl pages, recurring issues, typed evidence, CMS deployments, and recommendations. `contracts/advanced-seo.ts` owns deterministic structured-data checks, transparent lexical keyword clusters, and equivalent-period content-decay assessment.
- The crawler accepts only explicitly authorized public HTTP/HTTPS sites on standard ports. It resolves and validates the initial host and every redirect, blocks local/private/reserved destinations, follows at most five redirects manually, stays on the authorized origin for discovery, and enforces page/depth/count/streaming-byte budgets. DNS prevalidation is not represented as complete rebinding protection; connection-level address pinning and deployment egress remain production hardening requirements.
- Completed runs persist bounded page observations and issue evidence rather than complete raw HTML. Robots, sitemaps, canonicals, redirects, broken observed internal links, hreflang return links, headings, image alternatives, noindex, JSON-LD, and generated factual WebPage markup stay inspectable. Sitemap URLs outside the sample are `not crawled`, not broken or unindexed.
- PageSpeed lab diagnostics and CrUX field observations are separate evidence kinds. Total Blocking Time is not field INP, and absent field data stays unavailable. A configured renderer supplies raw/rendered hashes, text/token comparisons, and rendered-only headings; one rendering observation does not prove search-engine rendering or indexing.
- SerpAPI organic/local snapshots retain query, location/device or grid coordinate, and observation time. Search Console and observed related searches feed shared-term keyword clusters without inferred volume, difficulty, intent, or traffic value. Backlink, review, AI-answer, and log imports retain source references and `externalCallMade=false`; digital PR prepares factual briefs without outreach or placement claims.
- The 21-procedure `seoAdvanced` router enforces workspace read/write/admin boundaries. WordPress deployment requires an independently reviewed published project, same-origin configuration, and an idempotency key. Draft/submission, CMS acceptance, live-page content verification, and Search Console URL Inspection are separate steps; there is no generic indexing request or guaranteed acceptance.
- Local reviews support human-authored drafts and `ready_for_manual_posting`, never provider publication. Business Profile performance reads use an exact location resource and bounded date range. AI-answer citations and AI crawler-log hits remain different observations; neither proves training usage, referral traffic, or answer inclusion.
- Content decay compares adjacent equal-length non-overlapping 7–93-day Search Console periods with minimum-history and material-declined rules. Diagnoses distinguish demand, position, snippet, and other click loss without claiming causality. Stable pages create no recommendation, low history returns `insufficient_data`, and each successful crawl reassesses decay.

### Market launchpad

- `/launchpad` is a catalog-driven guided workflow for operators with no marketing experience. `contracts/market-catalog.ts` is the shared source of truth for countries, currencies, locations, payment methods, category playbooks, setup steps, enquiry scripts, follow-up, sale fields, and safeguards.
- Nigeria and Portugal each contain ten curated launch categories. They are practical starting blueprints, not a statistically established market-size ranking. Portugal includes a premium/executive transport guide covering airport transfers, hourly service, roadshows, events, partner referrals, licensing/insurance checks, flight verification, GDPR minimization, and completed-booking measurement.
- Adding a country means registering another `MarketBlueprint`; adding a category means adding another `domain(...)` entry. Activation, checklist progress, CSV templates/imports, handoffs, ledgers, and results consume the same contracts without country-specific frontend or backend branches.
- `contracts/growth-catalog.ts` recommends a deduplicated stack of two to six relevant setup guides from each category's declared channels. Website/measurement and permission-based email guidance are always present; social, search, video, and business-network guides appear only when relevant. Eight setup guides and four advertising guides carry stable official destinations, prerequisites, ordered actions, best practices, mistakes, and measurement boundaries.
- External setup actions use namespaced IDs such as `growth_google_business_create`. `getGrowthStep()` accepts only an action belonging to the active category's recommendation, and external-account progress remains separate from core launch checklist progress.
- `market_profiles.growth_plans` stores tenant-owned draft advertising plans as a JSON object under the existing forced-RLS profile policy. A plan is always `status: "draft"` with `externalCampaignCreated: false`; saving performs no provider request. Planned spend is `daily budget × duration days`; break-even completed sales are `ceil(planned spend / contribution per completed sale)` when a positive contribution assumption is supplied. Neither calculation forecasts conversions, revenue, or profit.
- The mailing-list walkthrough earns permission through real customers, enquirers, events, partnerships, referrals, and useful resources. It prohibits bought, rented, scraped, harvested, or exchanged lists and links to the existing `/growth` source, permission-basis, opt-out, suppression, and review controls.
- `market_profiles` binds an activated tenant/category to one currency. `offline_sales`, `payment_settlements`, and `customer_handoffs` are tenant- and profile-scoped with forced RLS. NGN uses kobo and EUR uses cents as integer minor units; there is no FX conversion.
- Launchpad sales remain separate from `revenueEvents` and existing workspace analytics. Recorded gross sales, campaign-linked gross sales, matched net settlements, provider fees, pending sales, mismatches, and exception rows are not collapsed into one revenue figure. Sales and settlements use the selected period; checklist progress and handoff usage are all-time.
- Sales/settlement CSVs accept at most five MB and 5,000 rows. Identical references are idempotent; reused references with changed details conflict. Reconciliation matches exact payment references only inside one profile and requires identical currency plus `sale gross = settlement net + fee`. Cash is `not_required`; other sales begin `pending`; arithmetic differences become `mismatch`; settlements without a sale become `unmatched`. No provider is contacted.
- WhatsApp handoffs persist a locally prepared `wa.me` URL only after the operator confirms contact permission. `external_call_made` is constrained to false. Link clicks measure workflow usage only, never sent/delivered/read messages or customers. Browser acceptance intercepts the external destination.
- Lite mode persists per profile. Full selected-period totals are calculated before response rows are truncated; the interface reduces visual content, avoids focus refreshes, uses a 60-second query stale period, and offers deliberate refresh. The route is lazy-loaded and the existing PWA behavior remains unchanged.
- Device-local offline drafts are bounded to 25 unresolved entries and 200,000 serialized characters per workspace/profile. Their storage key includes workspace and profile IDs. They remain visibly unsynced and excluded from server reports until an explicit synchronization succeeds; no silent financial overwrite occurs.
- `0025_offline_sync.sql` adds immutable synchronization receipts. The server binds `clientDraftId` to a SHA-256 canonical-payload hash and uses a transaction-scoped advisory lock for same-tenant retries. Identical retries return the original receipt/sale, changed content returns conflict, and financial conflicts retain both the unresolved device draft and immutable server receipt. Corrected conflicts require a new draft ID; no provider request is made.
- Only the demo workspace receives synthetic launchpad sales, settlements, and handoffs. New workspaces start empty. The public demo and viewer/analyst roles remain read-only.

### Revenue assurance and no-upfront-fee operations

- `/revenue` consumes the activated launchpad profile and its existing `offline_sales` and `payment_settlements`; it does not create a parallel sales ledger or mix NGN and EUR. `contracts/revenue-assurance.ts` owns the commercial views, rule defaults, industry-practice guide, inclusive calendar attribution window, integer fee arithmetic, invoice explanations, and experiment evaluator.
- Migration `0011_revenue_assurance.sql` adds nine forced-RLS tables: `commercial_agreements`, `revenue_readiness`, `revenue_enquiries`, `revenue_assessments`, `revenue_adjustments`, `revenue_statements`, `revenue_statement_lines`, `conversion_feedback`, and `revenue_experiments`. Composite tenant foreign keys bind profiles, agreements, campaigns, enquiries, sales, settlements, assessments, and statements.
- Agreement drafts are editable; accepted terms are immutable and protected by a database trigger. Accepting a new version supersedes the prior accepted version. Accepted versions may only become superseded or terminated. An existing assessment retains its original agreement when recalculated, so new commercial terms do not rewrite history.
- Readiness gates require contribution per sale, monthly capacity, named response ownership, staffed hours, expected eligible collected revenue, monthly platform service cost, lawful-fulfilment and accurate-record confirmations, and separate media spend. Acceptance fails if the entered expected success fee does not cover the entered service cost. These values are planning inputs, not forecasts.
- `recalculateSaleAssessment()` requires an eligible enquiry channel, matching stable customer reference, compatible campaign IDs, an inclusive sale window, and a won/qualified enquiry. Existing customers are detected from actual pre-enquiry sales even if an enquiry is mislabeled `new`. Disallowed repeat purchases, unknown customers, mismatches, and unsupported cash are not billable.
- Non-cash collection requires the matched launchpad settlement and exact `sale gross = settlement net + fee`. Cash requires an explicit persisted collection confirmation. Pending and mismatched payments yield zero eligible revenue and zero fee. Dispute state and metadata are preserved until deliberate resolution.
- `successFeeMinor()` uses integer minor units and basis points with half-up rounding. Persisted positive refund, chargeback, tax, and pass-through adjustments reduce eligible revenue; processing fees reduce it only when the accepted agreement says so. Invalid rates, negative amounts, unsafe integers, and adjustments above gross revenue are rejected.
- Statements are issued deliberately after the refund window, never as a sale-import side effect. Existing line history is summed per assessment and only `current fee − prior charges + prior credits` is issued. Positive deltas become charges; negative deltas become positive-magnitude credit lines. Zero-delta reassessment cannot be billed twice. Database triggers reject update/delete of issued lines.
- Conversion feedback is available only for verified eligible assessments. The stored payload hash excludes raw customer references. Both an idempotency key and provider/assessment/conversion-name tuple deduplicate rows. Unconfigured/unsupported delivery remains blocked with no external request. Configured Google Ads and Meta adapters make one deliberate request using tenant-owned encrypted credentials and source-preserved click identifiers; Google requires a conversion action and Meta requires a CRM-linked email/pixel. Acceptance evidence is not attribution verification, provider-report inclusion, incrementality, or a new sale. Human reconciliation is explicitly not automated read-back.
- Experiment records persist hypothesis, baseline, comparison, dates, stopping rule, minimum sample, observed counts, controlled-design confirmation, conclusion, and result note. Insufficient counts or an uncontrolled design produce `insufficient_data`; sales cannot exceed enquiries. Contractual attribution and causal incrementality remain separate throughout the API and UI.
- The seventeen-procedure `revenue` tRPC router handles list, agreement/readiness, enquiries, assessment/recalculation, adjustments/disputes, statements, feedback, and experiments. Public demo and viewer/analyst roles remain read-only. The responsive UI includes assessment reason codes, audit history, statement-line CSV export, dispute workflows, and honest no-guarantee language.

### Jev decision gateway

- `/decisions` exposes seven bounded TypeSafe/Jev workflows: engager/inbound triage, SEO workflow and quality, video moments/storyboards, creative classification/QA, approval reviewer triage, Kimi task routing, and local-service matching.
- `decision_policies` stores each tenant's `shadow` or `advisory` mode, requested model, route-confidence threshold, question-set version, and enabled state. There is deliberately no autonomous mode. A run snapshots its policy so later edits do not rewrite history.
- `decision_runs` stores a SHA-256 compact-state hash rather than duplicating raw prospect/task content, plus bounded answers, route, confidence, requested/resolved model, tokens, latency, calculated USD cost, `externalCallMade`, errors, and human review disposition. `service_requests` stores deterministic match and quote outcomes.
- The TypeSafe adapter makes one deliberate `POST /v1/systemone` request through the shared bounded HTTP helper. It validates Choice, Score, and Noul answers against server-owned question sets, rejects unknown choices, and never automatically retries a billed call. The API key is server-side only.
- Jev receives compact, explicitly untrusted evidence. Low route confidence or a high review Noul forces a clarify/human route. Arithmetic, ROI, dates, spend caps, suppression, permissions, provider eligibility, and quotes stay in application code. Human accept/override records a final route but does not execute it.
- Engager suppression runs before TypeSafe. Approval triage never changes approval status or calls an ad provider. Video/creative decisions never clear rights or start production. SEO publication and outbound sending remain separate governed workflows. Local-service prices come only from versioned code-owned rate cards, zones, minimum hours, and urgency multipliers.
- Kimi remains responsible for open-ended writing and synthesis; Jev only selects bounded routes and checks. Spark, Ray, Flink, and Temporal are not placed on the synchronous decision path.

### Jev evaluation and regression evidence

- Migration `0024_jev_evaluation.sql` adds exact question-option arrays and hashes to new decision runs, plus five forced-RLS tables for datasets, immutable reviewed cases, scored runs, per-case results, and downstream outcome snapshots. Migrations through `0026_workspace_lifecycle.sql` bring the current application schema to 95 tenant-owned/control-plane tables.
- A case requires a completed provider decision with an accepted or overridden human final route. Adding a case increments the dataset version; scoring a version stores a dataset fingerprint and immutable metrics/results. Historical decisions without option-order evidence remain usable as baselines but cannot enter paired regression.
- Model comparisons require identical state, use case, threshold, question set, and option order with different resolved models. Option-order comparisons require the same resolved model and exact reversal of every choice list. Both decision requests remain deliberate, billable provider operations; evaluation generation itself performs no external request.
- Calibration uses ten route-confidence bins, observed route correctness, Brier score, and bounded log loss. Paired regression reports comparison-minus-paired-baseline accuracy, route flips, and mean confidence drift. Human overrides remain visible and are not treated as provider failures outside the reviewed route definition.
- Outcome links require real same-tenant enquiry or revenue-assessment records and an explicit human linkage note. They snapshot source stage/state/evidence/eligible minor units without rewriting the source. Currency-separated observations are not causal attribution, incrementality, or proof of future performance.

### Event plane

Kafka is the only primary event backbone. The versioned contract is `marketing.facts.v1`; its JSON Schema rejects unknown fields and applies fact-specific requirements.

Fluvio is restricted to lightweight edge ingestion. Edge records must be normalized and validated into the Kafka contract; Fluvio does not become an independent system of record.

Fact classes:

- `performance_daily`: delivery, spend, and platform-reported revenue.
- `revenue_events`: order/customer value and attribution weight.
- `cost_events`: AI, media, creator, payment, and infrastructure operating cost.
- `geo_metrics`: coarse country/region campaign and revenue geography.
- `ledger_transfers`: internal or Mojaloop-linked financial transfer references.

### Lakehouse plane

1. Flink consumes Kafka JSON, validates required fields, checkpoints exactly once every 60 seconds, and writes Parquet partitioned by `fact_type`, `workspace_id`, and `fact_date`.
2. Delta Lake supplies transactional table semantics and tenant/date merge keys.
3. Spark unions performance, attributed revenue, and campaign-assigned costs before aggregation. Workspace aggregates add null-campaign/shared costs exactly once.
4. ClickHouse stores serving aggregates using `ReplacingMergeTree(updated_at)`. Queries must use `FINAL` or aggregate by the full key; raw `SELECT` without deduplication is incorrect.
5. Rust/DataFusion registers Parquet datasets and exposes only allowlisted tables, dimensions, and measures. It rejects raw SQL, invalid dates, cross-tenant headers, and unbounded queries.
6. Ray computes Decimal-compatible workspace ROI across Parquet files. It preserves zero attribution weights and does not turn shared costs into campaign costs.
7. Sedona joins only coarse aggregates to administrative polygons. Coordinates, H3 cells, customer keys, IP addresses, and input geometry are rejected.

### Durable operations

Temporal schedules the Kubecost workflow at 02:00 UTC for the preceding UTC day and the advanced SEO dispatcher hourly at minute 0 UTC, both with `SKIP` overlap. General automations/reports run every five minutes, while permissioned messaging and social publishing run on separate every-minute schedules with overlap skipping. The application-dispatch activities call only bearer-protected private routes with `AUTOMATION_INTERNAL_TOKEN`; the SEO route uses its separate token. A `SECURITY DEFINER` claim function advances at most five due SEO jobs with `FOR UPDATE OF j SKIP LOCKED`; nested tenant transactions preserve RLS during each crawl. Side-effecting application-dispatch activities have one attempt because a response may be lost after a provider accepts work; failed runs remain visible rather than being silently repeated. Kubecost reads retain bounded retries. Normalization is deterministic. PostgreSQL writes use deterministic external event IDs and transaction-local tenant context.

Kubecost labels accepted by the allocator are `workspace_id` and `marketingengine.io/workspace-id`. Unknown and `__unallocated__` allocations are written to an allocator-only quarantine table. Shared infrastructure affects workspace totals only.

### Scheduled evidence reporting

- `performance_report` reuses `scheduled_jobs`, `automation_runs`, and the authenticated general-automation Temporal dispatcher. The five-minute schedule claims bounded due work with overlap skipping and one activity attempt; there is no duplicate reporting scheduler or automatic replay of an ambiguous side effect.
- Migration `0023_scheduled_reporting.sql` adds forced-RLS `report_runs`, `notification_preferences`, and `report_deliveries` tables. Composite tenant relationships bind each report to its job/run and each delivery to its report/recipient. Ready output and terminal delivery evidence are immutable; direct deletion is rejected, and the audited lifecycle preserves reporting evidence during eligible-record cleanup.
- A report aggregates bounded campaign-performance, CRM-enquiry, offline-sale, and revenue-assessment records for its declared observation window. Oversized periods fail rather than silently truncating totals. Per-currency minor-unit totals remain separate, and platform-attributed revenue is explicitly not incrementality.
- The generator uploads Markdown through the server-side storage SDK, then independently reads metadata and bytes. `ready` requires the returned size, metadata size, byte length, and SHA-256 checksum to match. PostgreSQL stores only metadata, object key, checksum, freshness, source summary, and evidence—not report bytes or persistent signed URLs.
- Freshness is driven by persisted source timestamps: `no_source_data`, `current`, or `stale`. Stale output requests reconciliation and never invents replacement metrics. Notification preferences belong to the individual workspace user; preferences are not delivery evidence.
- In-app persistence and Resend request acceptance are separate delivery states. Email has at most one attempt per report/recipient/channel, and acceptance does not prove inbox delivery, opening, or clicking. A notification-processing error does not relabel an already storage-verified report as failed. Authenticated downloads mint a short-lived URL only on request and audit that no persistent URL was stored.

### Workspace lifecycle and evidence retention

- `0026_workspace_lifecycle.sql` adds active/closure-pending/offboarded/retention-hold/purged states, 30–3,650-day retention, legal hold, and immutable second-person lifecycle requests. Closure requests immediately block ordinary workspace writes. Offboarding and purge approvals require a different owner/admin, while dedicated lifecycle access remains available to administrators after normal writes stop.
- Offboarding disconnects provider connections and clears configuration, deletes encrypted tenant credentials/OAuth grants, revokes API tokens, disables schedules/decision policies, cancels unattempted messaging/social work, archives sequences, and suspends non-admin memberships. Messaging and social dispatch/read-back independently require an active workspace.
- Workspace exports are generated under tenant RLS, redact credential-like fields, stop above 10,000 rows in any table or 50 MB total rather than truncating, and persist only object key/size/SHA-256/evidence. Download URLs are short-lived and issued only by an explicit authenticated action; exports do not read back provider data.
- Eligible object keys are deduplicated across stored files, creatives, swipe items, video runs, and final video projects, then deleted in batches of 100. Report/evidence objects are preserved. Database purge requires offboarding, elapsed retention, no legal hold, and separate approval. The tenant-bound SQL function preserves financial, reporting, evaluation, synchronization, audit, lifecycle, and dependency evidence and reports actual remaining blockers after ordered deletion passes.
- A resulting `retention_hold` tombstone is not complete erasure. Object deletion and database purge are separate failure domains; production operations must reconcile partial object deletion without bypassing immutable evidence triggers or claiming that retained records were removed.

### Financial plane

Go owns ingestion connectors, gateway integration, TigerBeetle, Mojaloop, and related workers.

TigerBeetle transfers use deterministic IDs. `TransferCreated` and `TransferExists` are accepted as successful/idempotent posting outcomes. A Kafka publication failure after posting returns the posted outcome with retry-safe metadata instead of pretending the ledger write did not happen.

The Mojaloop bridge forwards only the validated transfer object to a configured scheme adapter. It does not implement or simulate party lookup, quote agreement, JWS signing, settlement, or DFSP authorization. Workspace, destination, and transfer body checks are mandatory.

## Language responsibilities

| Language | Responsibility |
| --- | --- |
| Go | Ingestion, connectors, gateway integration, Mojaloop, TigerBeetle, Kafka workers |
| Rust | DataFusion/Parquet query execution and strict query allowlists |
| Python | Kimi/data agents, Temporal workflows, Flink/Spark jobs, Ray ROI, Sedona geography |

TypeScript is used for the product shell and hosted application adapter. This does not replace the Go/Rust/Python ownership of the production data services.

## Stack responsibilities

| Technology | Role |
| --- | --- |
| PostgreSQL | Production control plane, workflow records, RLS-protected facts |
| TypeSafe/Jev | Bounded shadow/advisory classifications with tenant policy and decision-cost provenance |
| ClickHouse | Deduplicated analytical serving |
| Delta Lake + Parquet | Durable, versioned lakehouse facts |
| Kafka | Primary event backbone |
| Fluvio | Edge ingestion only |
| Temporal | Durable schedules and retry-safe workflows |
| Dapr | Service integration, scoped pub/sub and state |
| Redis | Controlled cache/state, never a system of record |
| APISIX + open-appsec | Protected API gateway |
| Keycloak | OIDC identity and workspace claims |
| Mojaloop + TigerBeetle | Payment interoperability and deterministic ledger posting |
| OpenCTI + Wazuh + OpenSearch | Threat intelligence, detection, audit search |
| Kubecost | Infrastructure allocation and unallocated-cost quarantine |
| Kubernetes | Workload isolation, policies, probes, and resource budgets |

## Identity and tenant flow

1. APISIX verifies the Keycloak token and audience.
2. APISIX clears any incoming `X-Workspace-ID` and sets it only from the verified `workspace_id` claim.
3. The web application verifies the JWT again using JWKS, issuer, audience, expiry, and accepted algorithms.
4. Application queries enforce workspace membership and role permissions.
5. Go/Rust services require the request body's workspace to match the verified header.
6. PostgreSQL production queries set transaction-local `app.workspace_id`; forced RLS applies tenant policies.
7. Database roles must not be superusers, table owners with bypass rights, or members with `BYPASSRLS`.

## Idempotency and consistency

- Facts use tenant-scoped external keys and upserts.
- Delta merges include tenant and date keys.
- TigerBeetle transfer IDs are deterministic.
- Temporal activities separate external reads from idempotent persistence.
- No automatic retry is applied to billed or side-effecting AI/provider calls.
- Media, outbound, TypeSafe decision runs, and Postiz local posts use tenant-scoped idempotency keys; approval execution uses an atomic `approved → executing` claim before any provider mutation. Decision runs atomically claim a `running` row before the billed request, so sequential reuse and concurrent submission both avoid a second provider call. Postiz `scheduled`/`published` states and external IDs prevent repeat dispatch from submitting another provider post.
- Stored files persist object keys, while short-lived download URLs are generated only on demand. Transient provider media URLs are downloaded and stored, never treated as permanent object keys.
- Revenue enquiry references, adjustment references, statement references, and conversion-feedback keys are tenant/profile scoped and idempotent; changed details conflict rather than silently rewriting evidence. Statement deltas prevent duplicate billing while preserving immutable issued lines.

## Production boundary

Deployment files describe the production target, but static configuration is not evidence of a live cluster. Target-server PostgreSQL roles and RLS, live OIDC/gateway integration, real object storage, provider credentials, heavy lakehouse jobs, and clean-runner CI remain explicit acceptance gates in `VERIFICATION.md`.
