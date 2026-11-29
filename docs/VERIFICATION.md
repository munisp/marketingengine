# Verification status and limitations

## Verified locally

| Area | Result |
| --- | --- |
| Application lint | Passed |
| TypeScript project check | Passed |
| Application tests | 79 passed across twelve files: 23 PostgreSQL application integration tests, ten launchpad contract tests, six advertising-provider contract tests, six SEO/growth-provider contract tests, three media-provider contract tests, three TypeSafe provider contract tests, one deterministic decision-quote test, five PostgreSQL schema/CRUD/RLS adapter tests, four signed Keycloak/JWKS tests, eight analytics contract tests, seven CSV contract tests, and three workspace-cost contract tests |
| Launchpad catalog/contracts | Exactly two current countries and ten unique categories per country; complete playbook content; Portuguese premium-transport licensing, insurance, airport, hourly, roadshow, partner, flight, GDPR, waiting, cancellation, and corporate coverage; NGN/EUR minor-unit conversion; strict CSV/date/payment/campaign/phone validation; escaped templates; local WhatsApp URL generation |
| Guided-growth catalog/contracts | Eight unique setup guides and four advertising guides; every one of the 20 categories receives two to six relevant setup guides, including website/measurement and email; stable namespaced action IDs, official HTTPS links, deterministic planned-spend/break-even arithmetic, absent-contribution handling, and explicit no-buy/no-scrape safeguards passed |
| Python analytics/workflow tests | 10 passed |
| Python source compilation | Passed |
| Temporal workflow/worker/schedule imports | Passed |
| Production build | Passed; route-level browser code splitting, a separate lazy launchpad chunk, and bundled `dist/boot.js` enabled |
| PostgreSQL migrations | All ten applied to a real PostgreSQL WASM engine |
| PostgreSQL constraints/RLS | 51 checks passed, including the `growth_plans` JSON-object constraint and draft-only round trip, runtime grants, launchpad cash/reference/fee/settlement-link/phone/no-external-call constraints, cross-tenant launchpad reads and writes, independent review, decision policy/run/quote constraints, shared costs, coarse geography, and allocator-only quarantine; all 36 tables have RLS enabled and forced |
| PostgreSQL application integration | 23 passed through the node-postgres wire protocol with a non-superuser, non-`BYPASSRLS` runtime role; covers identity conversion, onboarding audit, tenant-bound tRPC, nested savepoints, scoped ingestion, published embeds, full demo bootstrap, analytics, SEO/video/outbound governance, provider provenance, single-claim approval execution, seven governed decision workflows, suppression, idempotency, human override, deterministic quotes, launchpad workflows, namespaced growth progress, relevant-channel validation, EUR draft-plan persistence/arithmetic, idempotent draft updates, invalid-date/amount rejection, outsider-write rejection, and zero provider fetch calls |
| Launchpad tenant/currency integration | All 20 profiles activate and read through the real router; outsider/invalid-country/category writes fail; NGN and EUR totals remain isolated; Portuguese activity leaves NGN totals unchanged; launchpad sales do not write `revenueEvents` |
| Launchpad sales/reconciliation | Manual and CSV sales, cash `not_required`, pending transfers, exact net-plus-fee matches, arithmetic mismatches, unmatched settlements, idempotent re-imports, changed-detail conflicts, and deliberate full reconciliation passed |
| WhatsApp boundary | Idempotent local handoff preparation, permission requirement, invalid-phone rejection, zero mocked/real fetch calls, click-only evidence, `externalCallMade: false`, and no delivery claim passed |
| Lite mode | Persisted preference, five-row response limits, unchanged full selected-period totals, reduced presentation, deliberate refresh, and disabled focus refresh passed |
| Public demo | Synthetic seeded NGN/EUR records are readable; activation, checklist, sales, and other mutations remain blocked or disabled; ordinary new workspaces receive no launchpad demo sales |
| TypeSafe decision contracts | Missing credentials produce zero-fetch blocked runs; mocked Choice/Score/Noul responses validate across all seven workflows; unknown choices are rejected; one deliberate request persists resolved model, tokens, latency, calculated cost, and external-call provenance; idempotent sequential reuse, concurrent pre-request claiming, and approval non-execution are verified. No live TypeSafe response was available |
| Advertising provenance regression | A successful Google campaign lookup returning no budget resource records `failed` with `externalCallMade: true`, sends no mutation, preserves the local budget, and persists the same provenance in the audit log |
| Baseline isolated production runtime | Previously passed with only the copied `dist/` bundle and `package.json`, with no adjacent `node_modules`; health, readiness, application shell, tRPC ping, and full demo bootstrap returned success against PostgreSQL |
| Launchpad production browser acceptance | All 20 playbooks rendered; NGN activation, persistent keyboard-operated checklist, manual sale, sales CSV/template, settlement CSV/template, match/mismatch/orphan reconciliation, handoff preparation, intercepted `wa.me` click, results, lite-mode totals, and print action passed; Portuguese premium transport activation, EUR sale, settlement match, and results passed |
| Guided-growth production browser acceptance | Relevant NGN and EUR guide stacks, namespaced checklist persistence, NGN 703.50 planned spend with eight break-even sales, EUR 125.00 planned spend with three break-even sales, exact two-decimal currency display, saved-plan editing after reload, LinkedIn premium-transport planning, permissioned Growth navigation, lite mode, and disabled public-demo controls passed with zero provider requests |
| Desktop browser acceptance | All 16 application/login routes rendered against the isolated PostgreSQL production runtime with no horizontal overflow; the final run completed with zero console, page, HTTP, or asset errors, and route screenshots were visually inspected |
| Mobile browser acceptance | The same 16 routes at 390×844 passed with mobile navigation, launchpad navigation visibility, and zero horizontal overflow. Delayed full-page capture and DOM measurements confirmed that all six closed premium-transport guide disclosures retained summary-only height; the initial capture artifact was transient, required no CSS change, and the settled screenshots were clean |
| Decision gateway browser acceptance | Seven use-case tabs, shadow-policy display, read-only demo policy controls, local-service zone/hour inputs, synthetic blocked-run provenance, ledger selection, and mobile navigation passed; no provider success was simulated |
| SEO measurement reconciliation | The API and browser both report 51,027 impressions, 1,852 clicks, 50 warehouse conversions, $1,929.60 revenue, $180 cost, $1,749.60 net contribution, and 972.0% ROI for the selected seeded range; the zero-cost project returns `null` ROI |
| Go ledger | Not rerun in the current environment because the Go toolchain is unavailable. Repository CI runs formatting/tidiness checks, `go test -mod=readonly ./...`, and vet with the committed `go.sum`; a clean-runner pass remains required |
| Rust DataFusion query | Not rerun in the current environment because Cargo is unavailable. Repository CI runs formatting, `cargo test --locked`, and strict Clippy with the committed `Cargo.lock`; a clean-runner pass remains required |
| Deployment YAML/JSON | Parsed successfully |
| Deployment contracts | 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles checked |
| Credential scan | 283 text/source files scanned in the final tree; zero high-confidence GitHub-token, private-key, or AWS-access-key findings after excluding only the scanner's own private-key signature in `scripts/verify-deploy.py` |
| Production dependency audit | Zero known vulnerabilities. The separate full audit reports 13 development-only transitive advisories (12 moderate, one high) in nested development tooling; no production dependency is affected |

The application integration, direct SQL, and browser checks exercise real migrations, the node-postgres driver, the restricted runtime role, and the production bundle. PGlite provides the local PostgreSQL wire-protocol server. Browser payment and WhatsApp records are synthetic and isolated; the external `wa.me` destination is intercepted. No real payment provider or WhatsApp request is made. These checks do not replace acceptance on the target PostgreSQL server or cluster.

## Launchpad measurement invariants verified

- NGN kobo and EUR cents remain integer minor units in separate activated-profile ledgers; no FX conversion occurs. Draft plans retain the active profile currency and exact two-decimal presentation.
- Saving a draft performs zero provider fetches, keeps `status: "draft"` and `externalCampaignCreated: false`, and neither connects an account nor spends money. Re-saving one platform updates the same profile draft without duplication.
- Planned spend is `daily budget × duration days`; break-even sales are `ceil(planned spend / contribution per completed sale)` only when positive contribution exists. Invalid amounts, impossible dates, unsupported channels, non-recommended growth keys, and outsider writes are rejected.
- Core checklist completion excludes external growth keys. Only namespaced actions recommended for the active category persist.
- Mailing-list guidance prohibits bought, rented, scraped, harvested, and exchanged lists; existing source, permission, opt-out, and suppression controls remain authoritative.
- Sales and settlements use the selected period. Checklist progress and handoff counts are all-time and labeled accordingly.
- Lite response truncation happens after full totals are calculated.
- Recorded gross, campaign-linked gross, matched net settlements, fees, pending amounts, mismatches, and exception rows remain separate.
- Cash requires no settlement. A non-cash match requires the exact payment reference, same tenant/profile/currency, and `sale gross = settlement net + fee`.
- Identical imports are idempotent; changed details for an existing reference conflict instead of silently rewriting a financial fact.
- Campaign linkage is not incrementality. Launchpad ROAS is `null` when currency/cost/attribution bases are not explicitly aligned.
- Handoff preparation and clicks are not leads, sent/delivered/read messages, bookings, customers, or revenue.
- Synthetic demo evidence is labeled and confined to the demo workspace. No guaranteed customer, demand, revenue, profit, or uplift claim is made.

## Not verified in this environment

- Clean-runner GitHub CI execution for the application, Python, Go, and Rust suites.
- Target-server PostgreSQL role, migration, function-grant, and forced-RLS acceptance.
- Live Temporal server workflow execution.
- Heavy Flink, Spark, Delta, Ray, and Sedona cluster execution.
- Live APISIX/Keycloak/open-appsec integration.
- Kubernetes server-side apply and vendor chart/operator reconciliation.
- Live Kimi model discovery/structured output and quota degradation.
- Live TypeSafe/Jev responses, model-alias resolution, tenant calibration, option-order sensitivity, operational savings, and downstream outcome measurement.
- Real object-storage upload/read/delete.
- Cross-service tenant isolation across live gateway, Go, Rust, and Python deployments.
- Live Meta, Google Ads, TikTok, LinkedIn, GA4, Stripe, Shopify, CRM, SEO, media, enrichment, and outbound providers. Guided setup links and saved advertising drafts are not external-account or campaign acceptance.
- Provider advertising prices, eligibility, availability, minimums, taxes, billing currency, review times, audience reach, conversions, and actual spend. These must be checked or measured in the relevant official account; no universal benchmark is asserted.
- Live Paystack, Flutterwave, Stripe, POS, bank, MB Way, or Multibanco exports/synchronization beyond deterministic local CSV fixtures. Redacted real-export acceptance remains required.
- WhatsApp Cloud API sending, delivery, or read receipts. These are deliberately outside the current handoff implementation.
- Mojaloop scheme-adapter callbacks, PKI, quoting, JWS, settlement, and TigerBeetle reconciliation.

CI is configured to execute application, Python, Go, Rust, PostgreSQL, deployment, and secret-scan checks on a clean runner. A CI configuration is not itself a passing CI result.

## Required production work

1. Provision a PostgreSQL `DATABASE_URL` for the hosted runtime and repeat migration, runtime-grant, transaction, and forced-RLS acceptance with the target server roles.
2. Observe the committed application, Python, Go, and Rust suites passing on clean-runner CI.
3. Reconcile every vendor profile with a pinned official chart/operator version and run server-side validation.
4. Implement any dedicated Graphed modules still marked catalog-only in `TRACEABILITY.md`.
5. Rehearse every implemented TypeSafe, Search Console, Firecrawl, Kimi, media, enrichment, outbound, Meta, and Google Ads adapter against real credentialed accounts; implement only the remaining catalog-only adapters with the same contract, idempotency, cost-capture, and failure-state discipline. Calibrate Jev per tenant in shadow mode and pin a versioned model before advisory use.
6. Rehearse launchpad imports with redacted real payment exports and independently reconcile source totals, fees, exceptions, and period boundaries in NGN or EUR. Do not enable a live payment or WhatsApp claim without a separately governed, tested adapter and real status evidence.
7. Execute the complete deployment acceptance checklist in `DEPLOYMENT.md`.

## Safety invariants for future changes

- Never claim sample data, validate-only actions, catalog entries, imported rows, link clicks, or blocked tools as live external success.
- Never auto-retry billed or side-effecting AI calls.
- Never let a Jev recommendation send, publish, clear rights, approve, execute, invent arithmetic, or bypass suppression and workspace policy.
- Never assign shared cost arbitrarily to a campaign, owner, channel, or region.
- Never trust a caller-supplied tenant header without verified identity and authorization.
- Never store creative files in source control, database blobs, or `localStorage`.
- Never weaken RLS, second-person review, tenant foreign keys, coarse-geo constraints, launchpad currency isolation, reference immutability, or the no-external-call handoff constraint to make a test pass.
