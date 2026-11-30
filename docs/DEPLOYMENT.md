# Deployment and operations

## Release status

The manifests are a production target and validation source, not evidence of a deployed cluster. Vendor files under `deploy/vendors/` are deployment profiles: pin official chart/operator versions and reconcile profile keys against those exact versions before installation. No live Kubernetes, APISIX, Keycloak, Mojaloop, or lakehouse deployment has been certified here.

**Persistence boundary:** every application runtime requires PostgreSQL. There is no MySQL schema, driver, or alternate application path. Hosted previews must receive a valid PostgreSQL `DATABASE_URL` through their runtime environment; older MySQL settings are intentionally rejected. Live target-server role and RLS acceptance are still required before calling the production control plane deployed.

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

- `marketing-control-plane`: application PostgreSQL `database-url` using the restricted runtime role, plus a high-entropy `app-secret` for JWT/fallback HMAC use. `APP_ID`, `KIMI_AUTH_URL`, and `KIMI_OPEN_URL` remain explicit runtime configuration in the web manifest.
- `marketing-postgres`: allocator `dsn`.
- `marketing-kimi`: optional `api-key` and `base-url`.
- `marketing-provider-credentials`: optional server-only TypeSafe, Search Console, Firecrawl, PageSpeed, renderer, SerpAPI, WordPress, Business Profile, Apollo, Resend, media, Meta, Google Ads, tenant-credential-vault, public-form HMAC, object-storage-resource, and webhook settings. The web deployment imports this secret with `optional: true`; use `.env.example` as the key checklist and enable only providers whose accounts and API versions have been accepted. Tenant access/refresh tokens and API keys belong in the encrypted tenant vault, not this shared secret.
- `marketing-seo-scheduler`: a high-entropy `token` shared only by the web internal route and Temporal worker. It is not a browser, tenant, or provider credential.
- `marketing-automation`: a separate high-entropy `token` shared only by the web general/messaging/social dispatch routes and Temporal worker. The worker also requires `AUTOMATION_API_INTERNAL_URL`; neither value is public browser configuration.
- `kafka-client`: SASL `username` and `password`.
- `redis-client`: `password`; `redis-tls`: Redis TLS material.
- `mojaloop-adapter`: optional scheme-adapter `url` and `source-fsp`.
- `mojaloop-pki`: signing, verification, and mTLS material.
- `lakehouse-object-storage`: endpoint and access credentials.
- `keycloak-postgres`, `temporal-postgres`, and ClickHouse credentials/TLS.

Also set APISIX environment secrets `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_DISCOVERY`, `OIDC_REDIRECT_URI`, and a random `OIDC_SESSION_SECRET` of at least 16 characters. Use a longer random value in production.

## PostgreSQL

Apply all migrations in order with a migration role, then grant the separately created runtime role its required table, sequence, and function access:

```bash
for file in deploy/postgres/migrations/*.sql; do
  psql "$POSTGRES_DSN" --set=ON_ERROR_STOP=1 --file="$file"
done
psql "$POSTGRES_DSN" --set=ON_ERROR_STOP=1 --file=deploy/postgres/runtime-grants.sql
npm run test:postgres
```

Create separate migration, `marketing_runtime`, and allocator roles through the environment's role/secret manager before applying the grant script. `marketing_runtime` must be a login role for the application but must not be a superuser, table owner, or `BYPASSRLS` role. The grant script intentionally does not create the role or assign a password.

The application uses `withTenantTransaction` for workspace-bound work and narrowly scoped `withSystemTransaction` for identity/discovery functions. Both bind callers to one pooled connection and transaction through `AsyncLocalStorage`; nested onboarding uses savepoints on that same connection. Tenant context sets `app.workspace_id`, `app.user_id`, and `app.cost_allocator` with bound parameters, and every failure rolls back. The 95-table Drizzle mapping is in `db/pg-schema.ts`.

Configure the application's `DATABASE_URL` with the restricted PostgreSQL runtime role. Other URL schemes are rejected before a pool is created. The application integration suite covers real tRPC/REST calls, onboarding, nested savepoints, scoped token ingestion, published embeds, and complete demo seeding through the PostgreSQL wire protocol. Repeat migration, grants, CRUD, upsert, shared-cost, tenant-isolation, and quarantine checks with the real target role hierarchy; local PGlite verification does not replace that environment test.

## Market launchpad operations

Apply `0009_market_launchpad.sql` and then `0010_guided_growth.sql` after the earlier migrations and before `runtime-grants.sql`. Migration 0009 creates `market_profiles`, `offline_sales`, `payment_settlements`, and `customer_handoffs`, all with forced tenant RLS. Migration 0010 adds the profile-owned `growth_plans` JSON object for draft advertising plans; it adds no provider connection or campaign-creation state and requires no new table grant. The runtime role needs the table/sequence grants supplied by the current grant script. Do not bypass the application to rewrite financial references, handoff status, or draft-plan external boundaries.

Country and category launch content lives in `contracts/market-catalog.ts`; validation and CSV/handoff helpers live in `contracts/launchpad.ts`. Add a `MarketBlueprint` for a new country or a `domain(...)` entry for a new category. Include its currency, locale, time zone, locations, allowed payment methods, introductory/payment/privacy guidance, complete setup/campaign/enquiry/follow-up/sale-field content, and safeguards. The existing APIs, UI, checklist, templates, and measurement adapt from the catalog; no additional route or database table is required for ordinary catalog additions.

External-account and advertising guidance lives in `contracts/growth-catalog.ts`. Recommendations derive from category channels, with website/measurement and permission-based email guidance always included. Keep official HTTPS destinations current and do not add universal cost, conversion, posting-time, ROI, or demand claims. Setup progress uses namespaced IDs validated against the selected category. Ad plans are local drafts only: saving one makes no external request, connects no account, creates no campaign, authorizes no payment, and spends no money. Planned-spend and contribution-based break-even figures are exact planning arithmetic from user-entered assumptions, not performance forecasts; confirm current auction prices, eligibility, availability, minimums, taxes, billing currency, and review timing in the official account.

Mailing-list guidance deliberately prohibits buying, renting, scraping, harvesting, or exchanging contacts. Retain each contact's source, permission basis, and opt-out/suppression state in the existing Growth workflow. A public address, social follow, imported record, or saved draft does not establish blanket marketing consent or prove that a message was sent.

Sales CSV header:

```text
sale_reference,sale_date,amount,currency,payment_method,payment_reference,customer_reference,campaign_id,description
```

Settlement CSV header:

```text
settlement_reference,settlement_date,amount,fee,currency,provider,payment_reference
```

Both formats allow at most five MB and 5,000 rows, require ISO calendar dates that are not in the future, enforce the activated profile currency, and store positive amounts in integer minor units. Cash sales have no payment reference and need no settlement. Non-cash sales require a payment reference. A deterministic match uses the exact reference within one tenant/profile and requires `sale gross = settlement net + fee` in the same currency. Pending, mismatched, and unmatched states remain visible; import does not contact Paystack, Flutterwave, Stripe, POS, bank, MB Way, Multibanco, or another provider.

Re-importing an identical reference is idempotent. Reusing it with changed details returns a conflict. Backup and restore these ledgers with the rest of PostgreSQL. Never mix NGN and EUR or write launchpad rows into existing analytics revenue facts. Launchpad ROAS is deliberately unavailable without an explicitly aligned cost/currency/attribution basis.

WhatsApp handoffs prepare local `wa.me` deep links only after contact-permission confirmation. No Cloud API credential is required because the platform makes no WhatsApp request. `external_call_made` is database-constrained to false, and clicks are not delivery or customer evidence. If a future provider integration is added, it must use a separate governed adapter and explicit delivery evidence rather than changing the meaning of existing handoff rows.

Lite mode is a persisted per-profile preference, not a different ledger. It limits returned ledger/handoff/campaign rows and visual content while preserving full selected-period totals. Test deliberate refresh, low-bandwidth rendering, print output, and mobile navigation after frontend changes. Demo sales and handoffs are synthetic and seeded only into the demo workspace; real workspaces start empty.

## Revenue-assurance operations

Apply `0011_revenue_assurance.sql` after `0010_guided_growth.sql` and before the current `runtime-grants.sql`. The migration creates nine tenant-scoped tables for commercial versions, readiness, enquiries, assessments, adjustments, statements, immutable lines, conversion feedback, and experiments. Repeat all 76 direct database checks and the complete node-postgres application integration suite against the target role hierarchy. The runtime role must not be a superuser, table owner, or `BYPASSRLS` role.

Before enabling tenant use, obtain appropriate legal/tax review of the agreement text and invoice process in each operating jurisdiction. Configure the commercial percentage, eligible channels, attribution and refund windows, repeat-purchase and processing-fee rules, and explicit exclusions. There is no upfront platform fee, but media spend remains separate and is never deducted silently unless the signed terms define the eligible base. The platform does not guarantee customers, revenue, profit, or incrementality.

Operational sequence:

1. Activate the launchpad profile and retain its NGN or EUR sales/settlement ledger.
2. Save a draft agreement, enter fulfilment/response/capacity/unit-economics assumptions, and pass every readiness gate before acceptance. Expected fee and platform contribution are arithmetic from entered assumptions, not a demand forecast.
3. Record only permissioned enquiries with stable internal customer references and actual eligible source channels. Mark the enquiry won with qualification evidence before assessing a sale.
4. Record completed sales and reconcile actual collections in the launchpad. Non-cash sales require exact matched settlement arithmetic; cash requires an explicit assessment-time collection confirmation.
5. Review every assessment's state, evidence tier, reason codes, rule version, adjustments, and explanation. Existing/unknown customers, disallowed repeats, out-of-window sales, ineligible channels, pending/mismatched settlements, unconfirmed cash, and disputes do not enter new charges.
6. Issue statements deliberately after the refund window. Never update an issued line directly. Record refunds, chargebacks, taxes, or pass-through exclusions as positive adjustments, recalculate, then issue the resulting credit or charge delta. Back up statements and audit history with PostgreSQL and test credit-only periods.
7. Use experiments only with a declared baseline, comparison, stopping rule, and adequate sample. `insufficient_data` is an expected valid outcome. Contractual fee attribution must not be presented as a causal lift study.
8. Prepare conversion feedback only for verified eligible assessments with privacy review and source-preserved click evidence. Unconfigured or unsupported providers remain blocked with no external call. Google Ads and Meta delivery use tenant-owned encrypted credentials and one deliberate request; preserve the exact conversion action/pixel inputs and provider response. Acceptance does not prove attribution, inclusion in ad reporting, incrementality, or a new sale. Human reconciliation is not automated provider read-back, and ambiguous side effects are not automatically retried.

## Advanced SEO operations

Apply `0012_advanced_seo.sql` before the current `runtime-grants.sql`. It adds authorized sites, bounded crawl runs/pages, recurring issues, typed evidence, CMS deployments, and recommendations, all under forced tenant RLS. A site cannot be saved without explicit crawl authorization. The crawler is deliberately bounded to 50 pages, depth 3, standard HTTP/HTTPS ports, public resolved addresses, and streaming byte limits; authorization does not make arbitrary private-network fetching safe. Add connection-level address pinning and restrictive deployment egress before relying on this crawler in a hostile network.

Recurring audits use the existing scheduled-job ledger and the transactional `claim_due_seo_audits()` claim function. Configure `SEO_INTERNAL_TOKEN` in both `marketing-seo-scheduler` consumers, keep the internal route off public ingress, and set the worker's `SEO_API_INTERNAL_URL` to the private `marketing-web` service. Missing configuration returns `blocked`/503; an absent or wrong bearer token returns 401 before any claim. Claims advance `next_run_at` before crawling and are not automatically retried. The Temporal activity also uses one attempt so a failed request cannot silently duplicate claimed work. A schedule is active only after the worker, schedule creation, application route, database function grants, and network path have all been verified together.

Provider evidence is optional and source-labelled. PageSpeed lab diagnostics never substitute for missing CrUX field data; renderer output is not search-engine rendering or indexing proof; SerpAPI results remain query/location/device/grid-point observations; imported backlinks, reviews, AI answers, and logs are not live provider acceptance. WordPress submission requires independently approved content and same-origin configuration, then distinct CMS acceptance and live-page verification. URL Inspection is evidence only: no generic indexing request, acceptance, rank, or traffic outcome is inferred. Business Profile sync requires `GBP_ACCESS_TOKEN` and an exact `GBP_LOCATION_NAME`. Review responses remain drafts or `ready_for_manual_posting`; no review-provider publication is made.

## Provider credentials and write enablement

Register each workspace connection in **Data & sources** with its exact external account/property ID. Connection metadata does not contain an access token and does not prove connectivity. Supply credentials through `marketing-provider-credentials` or the host secret manager, then run the provider's deliberate read or governed workflow.

- TypeSafe requires `TYPESAFE_API_KEY`. `TYPESAFE_MODEL` supplies the default alias, while each tenant policy can pin a calibrated model version. `TYPESAFE_INPUT_USD_PER_MILLION` is an application cost-measurement setting, not a permanent pricing assertion; reconcile it with current official pricing. Start every use case in `shadow`, evaluate labeled tenant outcomes and option-order sensitivity, then permit `advisory` only with accountable human review. Neither mode executes downstream actions. Confirm the resolved response model, usage, latency, cost, and `externalCallMade` on live acceptance.
- Apply `0024_jev_evaluation.sql` before current `runtime-grants.sql`. New decision runs persist exact choice-option arrays and their SHA-256 hash. The Evaluate workbench scores only already persisted, completed provider decisions with accepted/overridden human labels; it never calls TypeSafe. Model pairs require identical state, threshold, question set, and option order. Option-order pairs additionally require the same resolved model and exact reversal of every choice list. Historical runs lacking order evidence are ineligible for pairing.
- Evaluation runs and their labels/results/outcome snapshots are immutable. Adding a case increments the dataset version and permits a new scored snapshot. Manual outcome links must reference actual same-tenant enquiries/assessments; linked eligible amounts remain currency-separated observations, not causal or incremental revenue. Live model quality, calibration, stability, savings, and business outcomes still require representative production data.

- Search Console requires `SEARCH_CONSOLE_ACCESS_TOKEN`; the connection's external account is the exact verified site property or `sc-domain` identifier.
- Firecrawl, Apollo, and Resend use their server-side API settings. Apollo personal-contact revelation is disabled in source. Resend also requires a verified `RESEND_FROM_EMAIL`.
- Media providers require the explicit endpoint and credential settings listed in `.env.example`. Kie/fal/Tesseract acceptance creates a queued task, not a completed asset; status refresh must retrieve the real result. ElevenLabs and downloaded generated assets are persisted through object storage.
- Meta shared-environment reads require `META_ACCESS_TOKEN` and an operator-selected `META_API_VERSION`. Google Ads shared-environment reads require an OAuth access token, developer token, and explicit `GOOGLE_ADS_API_VERSION`; a manager/login customer ID is optional. New tenant-owned Meta/Google OAuth flows instead use `META_CLIENT_ID`/`META_CLIENT_SECRET` or `GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET` and the exact registered HTTPS callback.
- Provider mutations additionally require connection `access=write` and `META_WRITE_ENABLED=true` or `GOOGLE_ADS_WRITE_ENABLED=true`. Keep these flags absent or false until second-person review, spend caps, account permissions, and a validate-only rehearsal have been accepted. Approved creative deployment is a separate governed path and never converts a saved draft or generated asset into provider acceptance.
- Tenant-owned Stripe, Resend, WhatsApp, Shopify, HubSpot, Klaviyo, and Meta Page credentials are encrypted with AES-256-GCM before persistence. Configure `TENANT_CREDENTIAL_KEY` as exactly 32 bytes in hex/base64 and a positive `TENANT_CREDENTIAL_KEY_VERSION`; keep the key outside PostgreSQL and the repository. This release has one active decryption key, not a multi-version keyring: changing the active version makes older envelopes unavailable until an explicit offline re-encryption/rotation procedure is implemented and rehearsed. Back up the active key and test restoration before tenant onboarding.
- OAuth state is random, expiring, single-use, and tenant/connection-bound; Google authorization uses PKCE. Never put client secrets, callback codes, access tokens, refresh tokens, or credential JSON in browser storage, audit metadata, logs, frontend responses, or `VITE_` values. Provider account acceptance, API acceptance, read-back, delivery, engagement, sale, and marketing permission remain separate facts.
- Access tokens and API versions expire or change. Refresh credentials deliberately and verify the selected version against the provider's current official documentation. Google tenant-token refresh is deliberate; no failed provider mutation is automatically retried.

For live acceptance, confirm read totals against the provider, inspect the tool-run `externalCallMade`/request ID, rehearse validate-only behavior, execute a low-risk test mutation with a second reviewer, and reconcile the provider and local campaign registry. Do not treat mocked contract tests as live account acceptance.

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

The Kubecost schedule is `marketing-kubecost-daily` at 02:00 UTC with `SKIP` overlap and a one-day catch-up window. The advanced SEO schedule is `marketing-seo-audits-hourly` at minute 0 UTC with `SKIP` overlap; it triggers only sites whose own manual/hourly/daily/weekly jobs are due. General automations/reports run every five minutes through `marketing-general-automations-five-minute`; permissioned messaging and social publishing have separate every-minute schedules, `marketing-permissioned-messaging-every-minute` and `marketing-social-publishing-every-minute`. The three application-dispatch activities use `AUTOMATION_API_INTERNAL_URL` and `AUTOMATION_INTERNAL_TOKEN`, skip overlap, and allow one attempt. Keep their private routes off public ingress and do not create duplicate schedulers.

Creating a Temporal schedule is not evidence that any crawl, report, send, publication, synchronization, or external provider request succeeded. A schedule/workflow start is not provider acceptance. Inspect claimed outcomes, failed runs, provider provenance, object evidence, and quarantine before resolving operational issues; do not replay an ambiguous billed or side-effecting call automatically.

## Messaging, social publishing, and public webhooks

Apply `0017_workspace_crm_lifecycle.sql`, `0018_permissioned_messaging.sql`, and `0020_social_publishing.sql` in migration order before current `runtime-grants.sql`. Messaging requires a recorded permission basis, active suppression checks, approved content, and second-person approval. Provider acceptance of a Resend/WhatsApp request is not delivery, opening, clicking, replying, a booking, or revenue. Facebook Page publishing requires a tenant-owned Page token with the exact Page and permissions accepted in Meta; a profile credential, draft, schedule, or provider post ID does not prove audience engagement, leads, sales, or consent.

Expose only the intended public webhook endpoints through the gateway and preserve their raw request bytes for signature verification. Both messaging webhook routes have a 256 KiB body limit and idempotent external-event persistence. Resend requires `RESEND_WEBHOOK_SIGNING_SECRET` and valid Svix ID/timestamp/signature headers within the accepted time window. WhatsApp requires the encrypted tenant app secret or `WHATSAPP_APP_SECRET` fallback and a valid `X-Hub-Signature-256`; `WHATSAPP_WEBHOOK_VERIFY_TOKEN` protects only the verification challenge and never replaces payload signature validation. Resolve tenant/connection/delivery through the database claim functions before persistence. Invalid, oversized, unbound, or duplicate events are not accepted as new business outcomes. Replies do not infer marketing permission, and inbound suppression events must remain authoritative.

The acquisition public-form path uses strict schemas, size/rate/abuse controls, and `PUBLIC_FORM_HASH_KEY` HMAC pseudonyms (with `APP_SECRET` only as fallback). It does not expose tenant membership or convert form submission into blanket marketing consent. Experiments use the same server-side keyed hashing discipline for subject/event pseudonyms; raw subject references must not be placed in assignment evidence or audit payloads.

## Scheduled reporting operations

Apply `0023_scheduled_reporting.sql` before the current `runtime-grants.sql`. It extends the existing job/run kind constraints with `performance_report` and adds report-run, per-user preference, and delivery-evidence tables. Reports use the existing `marketing-general-automations-five-minute` Temporal schedule and `AUTOMATION_API_INTERNAL_URL`/`AUTOMATION_INTERNAL_TOKEN` private dispatch path. The general activity has `maximum_attempts=1`; keep it and the bounded claim function aligned. Do not create a second scheduler for the same jobs.

Report generation requires the server-side object-storage SDK settings. Configure `KIMI_AGENTGW_BASE_URL`, `KIMI_AGENTGW_API_KEY`, and `KIMI_STORAGE_RESOURCE_ID` through the runtime secret manager; never expose them through `VITE_` variables. The generator consumes storage/runtime quota. Missing provisioning or validation fails before an external request and remains non-downloadable. After upload, acceptance requires independent metadata and byte reads whose sizes and SHA-256 match. In target acceptance, additionally list the object independently and open its short-lived download to verify the content; an upload response alone is insufficient.

Each schedule accepts a 1–90-day observation window and 1–720-hour freshness threshold. Source aggregation is capped at 100,000 rows per source query; an oversized result fails explicitly rather than presenting partial totals. `no_source_data` means no matching persisted rows, not zero real-world activity. `stale` requires source reconciliation. Platform-attributed revenue and eligible collected revenue retain their existing attribution, agreement, collection, and no-incrementality meanings.

Users can select report-ready in-app/email, stale-source in-app, and email-failure in-app notifications. Email additionally requires the schedule owner's account email and a tested tenant Resend connection. Resend `accepted` records provider request acceptance only, not delivery/open/click. Each report/recipient/channel has at most one attempt; failed or blocked deliveries are not automatically retried. Notification errors are shown separately without changing a storage-verified ready report into a failed object.

Only ready, read-back-verified reports can be downloaded. The authenticated Operations action mints a short-lived URL at request time; the database and audit trail retain the object key and `persistentUrlStored=false`, not the URL. Ready output and terminal delivery evidence are immutable and direct deletion is rejected. Workspace export, retention, offboarding, and eligible-record purge use the audited lifecycle below; report/evidence objects are deliberately excluded from lifecycle object cleanup.

## Localization and device-local offline sales

The product interface supports English (`en`) and European Portuguese (`pt-PT`). The non-sensitive browser preference key is `marketing-engine.locale`; it is not server-synchronized. Exact known interface messages translate, `document.lang` follows the selection, and dates/numbers use the selected `Intl` locale. Unknown specialist/provider messages and intentional market-guide, tenant, catalog, or evidence content fall back to English. Do not describe this as full translation of tenant-generated or provider content.

Offline sales drafts are stored only in browser local storage under `marketing-engine.offline-sales.${workspaceId}.${profileId}`, with at most 25 unresolved drafts and 200,000 serialized characters. They are unsynced device data, never server-persisted sales or report inputs. Synchronization is explicit and online-only; network failure leaves the draft visible and unresolved. Apply `0025_offline_sync.sql` before current grants. The server hashes the canonical payload with SHA-256, serializes same-draft retries using a transaction-scoped PostgreSQL advisory lock, and returns an immutable tenant-scoped receipt. Identical retries reuse the original sale; changed content for the same client draft ID conflicts; sale/settlement conflicts never silently overwrite financial facts. Corrected conflicts require a new draft ID. Synchronization contacts no payment or messaging provider, and receipts reject update/deletion at database level.

## Audited workspace export, retention, offboarding, and purge

Apply `0026_workspace_lifecycle.sql` before current `runtime-grants.sql`. Workspace states are `active`, `closure_pending`, `offboarded`, `retention_hold`, and `purged`; retention is 30–3,650 days (default 365). Requesting offboarding immediately blocks normal writes and provider side effects. Offboarding approval and purge approval each require a different owner/admin from the requester. Offboarding disconnects providers and clears configuration, deletes encrypted tenant credentials/OAuth grants, revokes API tokens, disables schedules/decision policies, cancels unattempted messaging/social work, archives sequences, and suspends non-admin memberships. Messaging and social dispatch independently require an active workspace so already-queued background work cannot bypass closure.

Exports use `marketing-engine.workspace-export.v1`, read tenant-scoped tables under RLS, redact credential-like columns, and stop rather than truncate when any table exceeds 10,000 rows or total output would exceed 50 MB. Bytes and SHA-256 are verified through server-side object storage; PostgreSQL stores only key/metadata/evidence. An explicit authenticated action mints a short-lived download URL without persisting it. Exports are not provider read-back and contain no persistent signed URLs.

Purge requires completed offboarding, elapsed retention, no legal hold, and separate second-person approval. Eligible stored objects are deduplicated and deleted in batches of 100 before database deletion; preserved report/evidence objects are excluded. `purge_workspace_eligible` remains tenant-bound and preserves financial, reporting, evaluation, synchronization, audit, lifecycle, and dependency evidence. The result reports actual deleted rows, blocked tables, retained evidence, and tombstone state. A `retention_hold` result with retained evidence is not complete erasure. In production, rehearse object-storage partial-failure handling and reconciliation before retrying a purge; never bypass immutable triggers or legal holds with ad hoc SQL.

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
- Application tRPC/REST tenant tests pass against PostgreSQL, and target-server calls use tenant/system transaction wrappers without bypassing RLS.
- Real Keycloak/APISIX/open-appsec SSO, bearer, claim, and spoofing tests pass.
- Real object-storage upload/read/delete passes and only keys persist; lifecycle export read-back, short-lived download, eligible object deletion, and partial-failure reconciliation are rehearsed separately.
- Live Kimi structured output and quota degradation pass without a hardcoded model ID.
- Live TypeSafe Choice/Score/Noul responses pass contract validation; shadow/advisory calibration, idempotency, human override, model pinning, and decision-cost reconciliation are accepted without any direct downstream execution.
- Every implemented provider passes mocked contract tests and a real low-risk account rehearsal; providers without an implemented adapter remain `blocked`.
- An authorized non-production site rehearses a bounded crawl, structured-data findings, PageSpeed lab/field separation, rendering comparison, log import, dated SERP/local observations, backlink/review/AI imports, independent CMS approval, CMS acceptance, live-page verification, and URL Inspection evidence separately. Test scheduler 503/401 behavior, one-claim execution, failure persistence, and the private worker-to-web network path. Never convert absent provider evidence into ranking, indexing, citation, review-publication, or traffic success.
- PostgreSQL target-role RLS tests pass, including the four launchpad tables, nine revenue-assurance tables, seven advanced-SEO tables, immutable commercial versions and statement lines, non-negative assessed fees, positive deduplicated adjustments, no-external-call feedback, controlled experiments, deployment review/verification constraints, and cross-tenant reads/writes.
- Launchpad CSV imports and exact reconciliation are rehearsed with redacted real exports; totals are independently checked in the original currency, and no live payment synchronization is inferred.
- WhatsApp handoffs remain user-driven unless a separately accepted provider adapter supplies real status evidence; link preparation/clicks are never accepted as delivery proof.
- A redacted real-tenant rehearsal verifies agreement acceptance, enquiry/sale/customer matching, collected-payment evidence, fee arithmetic, refund-window timing, statement and credit-note totals, dispute handling, audit retention, tax/legal review, and read-only role enforcement. No synthetic assessment is accepted as a real invoice.
- Google Ads and Meta conversion-feedback delivery passes a separately consented low-risk live rehearsal with source-preserved click IDs, deduplication, actual provider-response evidence, and explicit human reconciliation boundaries. Historical blocked records retain their original no-call meaning; acceptance is not attribution or incrementality proof.
- Lakehouse replay reconciles facts, shared costs, previous periods, and coarse geography.
- Mojaloop PKI, quotes, transfer callbacks, retries, and TigerBeetle reconciliation pass in a Mojaloop test environment.
- Backup/restore, disaster recovery, alert delivery, and cost-quarantine procedures are exercised.
