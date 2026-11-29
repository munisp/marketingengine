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

- `marketing-control-plane`: application PostgreSQL `database-url` using the restricted runtime role.
- `marketing-postgres`: allocator `dsn`.
- `marketing-kimi`: optional `api-key` and `base-url`.
- `marketing-provider-credentials`: optional server-only TypeSafe, Search Console, Firecrawl, PageSpeed, renderer, SerpAPI, WordPress, Business Profile, Apollo, Resend, media, Meta, and Google Ads settings. The web deployment imports this secret with `optional: true`; use `.env.example` as the key checklist and enable only providers whose accounts and API versions have been accepted.
- `marketing-seo-scheduler`: a high-entropy `token` shared only by the web internal route and Temporal worker. It is not a browser, tenant, or provider credential.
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

The application uses `withTenantTransaction` for workspace-bound work and narrowly scoped `withSystemTransaction` for identity/discovery functions. Both bind callers to one pooled connection and transaction through `AsyncLocalStorage`; nested onboarding uses savepoints on that same connection. Tenant context sets `app.workspace_id`, `app.user_id`, and `app.cost_allocator` with bound parameters, and every failure rolls back. The 52-table Drizzle mapping is in `db/pg-schema.ts`.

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
8. Treat conversion feedback as local preparation only. No provider credential enables delivery in this release. Rows remain `blocked`, `externalCallMade=false`, and `providerAccepted=false`; payload hashes and deduplication do not prove external delivery or acceptance. A future adapter requires a separately reviewed consent, security, idempotency, and live-provider acceptance change.

## Advanced SEO operations

Apply `0012_advanced_seo.sql` before the current `runtime-grants.sql`. It adds authorized sites, bounded crawl runs/pages, recurring issues, typed evidence, CMS deployments, and recommendations, all under forced tenant RLS. A site cannot be saved without explicit crawl authorization. The crawler is deliberately bounded to 50 pages, depth 3, standard HTTP/HTTPS ports, public resolved addresses, and streaming byte limits; authorization does not make arbitrary private-network fetching safe. Add connection-level address pinning and restrictive deployment egress before relying on this crawler in a hostile network.

Recurring audits use the existing scheduled-job ledger and the transactional `claim_due_seo_audits()` claim function. Configure `SEO_INTERNAL_TOKEN` in both `marketing-seo-scheduler` consumers, keep the internal route off public ingress, and set the worker's `SEO_API_INTERNAL_URL` to the private `marketing-web` service. Missing configuration returns `blocked`/503; an absent or wrong bearer token returns 401 before any claim. Claims advance `next_run_at` before crawling and are not automatically retried. The Temporal activity also uses one attempt so a failed request cannot silently duplicate claimed work. A schedule is active only after the worker, schedule creation, application route, database function grants, and network path have all been verified together.

Provider evidence is optional and source-labelled. PageSpeed lab diagnostics never substitute for missing CrUX field data; renderer output is not search-engine rendering or indexing proof; SerpAPI results remain query/location/device/grid-point observations; imported backlinks, reviews, AI answers, and logs are not live provider acceptance. WordPress submission requires independently approved content and same-origin configuration, then distinct CMS acceptance and live-page verification. URL Inspection is evidence only: no generic indexing request, acceptance, rank, or traffic outcome is inferred. Business Profile sync requires `GBP_ACCESS_TOKEN` and an exact `GBP_LOCATION_NAME`. Review responses remain drafts or `ready_for_manual_posting`; no review-provider publication is made.

## Provider credentials and write enablement

Register each workspace connection in **Data & sources** with its exact external account/property ID. Connection metadata does not contain an access token and does not prove connectivity. Supply credentials through `marketing-provider-credentials` or the host secret manager, then run the provider's deliberate read or governed workflow.

- TypeSafe requires `TYPESAFE_API_KEY`. `TYPESAFE_MODEL` supplies the default alias, while each tenant policy can pin a calibrated model version. `TYPESAFE_INPUT_USD_PER_MILLION` is an application cost-measurement setting, not a permanent pricing assertion; reconcile it with current official pricing. Start every use case in `shadow`, evaluate labeled tenant outcomes and option-order sensitivity, then permit `advisory` only with accountable human review. Neither mode executes downstream actions. Confirm the resolved response model, usage, latency, cost, and `externalCallMade` on live acceptance.

- Search Console requires `SEARCH_CONSOLE_ACCESS_TOKEN`; the connection's external account is the exact verified site property or `sc-domain` identifier.
- Firecrawl, Apollo, and Resend use their server-side API settings. Apollo personal-contact revelation is disabled in source. Resend also requires a verified `RESEND_FROM_EMAIL`.
- Media providers require the explicit endpoint and credential settings listed in `.env.example`. Kie/fal/Tesseract acceptance creates a queued task, not a completed asset; status refresh must retrieve the real result. ElevenLabs and downloaded generated assets are persisted through object storage.
- Meta requires `META_ACCESS_TOKEN` and an operator-selected `META_API_VERSION`. Google Ads requires an OAuth access token, developer token, and explicit `GOOGLE_ADS_API_VERSION`; a manager/login customer ID is optional.
- Provider mutations additionally require connection `access=write` and `META_WRITE_ENABLED=true` or `GOOGLE_ADS_WRITE_ENABLED=true`. Keep these flags absent or false until second-person review, spend caps, account permissions, and a validate-only rehearsal have been accepted.
- Access tokens and API versions expire or change. Refresh credentials deliberately and verify the selected version against the provider's current official documentation. The application does not auto-refresh OAuth tokens or retry a failed mutation.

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

The Kubecost schedule is `marketing-kubecost-daily` at 02:00 UTC with `SKIP` overlap and a one-day catch-up window. The advanced SEO schedule is `marketing-seo-audits-hourly` at minute 0 UTC with `SKIP` overlap; it triggers only sites whose own manual/hourly/daily/weekly jobs are due. Creating the Temporal schedule is not evidence that any crawl or external provider request succeeded. Inspect claimed outcomes, failed runs, provider provenance, and quarantine before resolving operational issues.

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
- Real object-storage upload/read/delete passes and only keys persist.
- Live Kimi structured output and quota degradation pass without a hardcoded model ID.
- Live TypeSafe Choice/Score/Noul responses pass contract validation; shadow/advisory calibration, idempotency, human override, model pinning, and decision-cost reconciliation are accepted without any direct downstream execution.
- Every implemented provider passes mocked contract tests and a real low-risk account rehearsal; providers without an implemented adapter remain `blocked`.
- An authorized non-production site rehearses a bounded crawl, structured-data findings, PageSpeed lab/field separation, rendering comparison, log import, dated SERP/local observations, backlink/review/AI imports, independent CMS approval, CMS acceptance, live-page verification, and URL Inspection evidence separately. Test scheduler 503/401 behavior, one-claim execution, failure persistence, and the private worker-to-web network path. Never convert absent provider evidence into ranking, indexing, citation, review-publication, or traffic success.
- PostgreSQL target-role RLS tests pass, including the four launchpad tables, nine revenue-assurance tables, seven advanced-SEO tables, immutable commercial versions and statement lines, non-negative assessed fees, positive deduplicated adjustments, no-external-call feedback, controlled experiments, deployment review/verification constraints, and cross-tenant reads/writes.
- Launchpad CSV imports and exact reconciliation are rehearsed with redacted real exports; totals are independently checked in the original currency, and no live payment synchronization is inferred.
- WhatsApp handoffs remain user-driven unless a separately accepted provider adapter supplies real status evidence; link preparation/clicks are never accepted as delivery proof.
- A redacted real-tenant rehearsal verifies agreement acceptance, enquiry/sale/customer matching, collected-payment evidence, fee arithmetic, refund-window timing, statement and credit-note totals, dispute handling, audit retention, tax/legal review, and read-only role enforcement. No synthetic assessment is accepted as a real invoice.
- Any future conversion-feedback provider is accepted separately with consent/privacy review, deduplicated low-risk delivery, real provider response evidence, and zero change to historical blocked records' meaning.
- Lakehouse replay reconciles facts, shared costs, previous periods, and coarse geography.
- Mojaloop PKI, quotes, transfer callbacks, retries, and TigerBeetle reconciliation pass in a Mojaloop test environment.
- Backup/restore, disaster recovery, alert delivery, and cost-quarantine procedures are exercised.
