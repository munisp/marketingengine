# Verification status and limitations

## Final release verification — 2026-11-30

| Check | Current result |
| --- | --- |
| Complete application suite | 160 tests passed across 21 files, including 57 PostgreSQL application integration tests and five schema/CRUD/RLS adapter tests |
| Direct PostgreSQL verification | 162 checks passed across 26 migrations; all 95 application tables have RLS enabled and forced |
| Python and Temporal contracts | 21 tests passed; source compilation and Temporal worker, workflow, and schedule imports passed |
| Application quality gates | Full ESLint, TypeScript project checking, and the production Vite/server bundle passed |
| Deployment and dependencies | 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles passed; the production dependency audit reported zero known vulnerabilities |
| Route-wide browser sweep | Sixteen product routes passed at both 1440×1000 and 390×844 with no horizontal overflow, unexpected console/page errors, failed same-origin requests, or asset failures |
| Product-view browser acceptance | Messaging, social, creative, reporting, evaluation, experiment, acquisition, video, and settings views opened successfully; Portuguese localization persisted across reload and public-demo messaging controls were disabled |
| Offline browser acceptance | Device-local save/reload, explicit sync, immutable receipt refresh, conflict preservation, and the focused 390px outbox passed; a changed NGN 13,000 draft remained unresolved while the original server sale remained NGN 12,500 |
| Lifecycle browser acceptance | Retention/legal hold persisted; same-person approval was rejected; closure immediately blocked an ordinary settings write; cancellation restored active state and normal writes. Export success was reported only after the configured acceptance storage acknowledged upload |
| Unavailable-storage export regression | A mocked unavailable-storage boundary returned `blocked` with `STORAGE_NOT_PROVISIONED`, no object key, and no stored-file row; no completed-export claim was persisted |

## Clean-runner release candidate — 2026-12-01

[GitHub Actions run 46547444217](https://github.com/munisp/marketingengine/actions/runs/46547444217), triggered by [pull request #2](https://github.com/munisp/marketingengine/pull/2), tested head `9b851f0fc58722f85480903a66231561a4fb269e` against recovery base `ed30e706d7cef8e882019148de0ab73c7fdee5cb`.

| Clean-runner job | Observed result |
| --- | --- |
| Application | Passed: clean npm install, lint, TypeScript, application/PostgreSQL tests, and production build |
| Python | Passed: 21 tests, source compilation, Temporal imports, and deployment verification |
| Go ledger | Passed: formatting, module tidiness, tests, and vet |
| Rust query | Passed: formatting, locked tests, and strict Clippy |
| Secret scan | Passed |
| Rendered manifests | Failed: `kubectl apply --dry-run=client --validate=false` attempted API-server discovery without a cluster |

The manifest failure was reproduced locally with the workflow's pinned kubectl `v1.34.1`. Kustomize rendered successfully; the apply command could not perform API discovery. The corrected offline validation uses Kustomize plus structural YAML checks and passed locally on all 24 rendered Kubernetes documents. This does not replace server-side Kubernetes validation.

At the time of this record, the current GitHub credential cannot publish workflow-file changes, so the correction remains local and a new all-green run is still required on the exact final commit. Five passing jobs are not reported as a complete workflow pass. See `RELEASE_CANDIDATE.md` for the release-specific evidence.

Browser acceptance used PGlite, a synthetic local Keycloak/JWKS identity, explicitly labeled synthetic fixtures, and the production frontend. It exercised real tRPC routes and database constraints but does not establish live identity, provider, or production object-storage acceptance. The two lifecycle rejection tests produced expected error notices; the subsequent route sweep had zero unexpected errors. No live TypeSafe/Jev, Resend, Temporal, advertising, social, messaging, payment, or production storage outcome is implied.

## Verified locally

| Area | Result |
| --- | --- |
| Application lint | Passed |
| TypeScript project check | Passed |
| Application tests | 160 passed across 21 files: 57 PostgreSQL application integration tests, five PostgreSQL schema/CRUD/RLS adapter tests, four signed Keycloak/JWKS tests, 11 advanced SEO contract tests, ten launchpad contract tests, eight analytics contract tests, seven CSV contract tests, and the remaining provider, deployment, revenue, messaging, social, reporting, evaluation, localization, connectivity, and workspace-cost contracts |
| Launchpad catalog/contracts | Exactly two current countries and ten unique categories per country; complete playbook content; Portuguese premium-transport licensing, insurance, airport, hourly, roadshow, partner, flight, GDPR, waiting, cancellation, and corporate coverage; NGN/EUR minor-unit conversion; strict CSV/date/payment/campaign/phone validation; escaped templates; local WhatsApp URL generation |
| Guided-growth catalog/contracts | Eight unique setup guides and four advertising guides; every one of the 20 categories receives two to six relevant setup guides, including website/measurement and email; stable namespaced action IDs, official HTTPS links, deterministic planned-spend/break-even arithmetic, absent-contribution handling, and explicit no-buy/no-scrape safeguards passed |
| Python analytics/workflow tests | 21 passed, including scheduler activity authentication, general five-minute reporting automation, separate every-minute messaging/social schedules, one-attempt side-effect boundaries, hourly schedule/overlap registration, and bounded security-definer claim checks |
| Python source compilation | Passed |
| Temporal workflow/worker/schedule imports | Passed |
| Production build | Passed; route-level browser code splitting, separate lazy launchpad and revenue chunks, and bundled `dist/boot.js` enabled |
| PostgreSQL migrations | All 26 applied transactionally to a real PostgreSQL WASM engine |
| PostgreSQL constraints/RLS | 162 checks passed, including runtime grants, independent review, immutable financial/reporting/evaluation/offline/lifecycle evidence, provider-attempt boundaries, tenant composite relationships, legal hold, second-person lifecycle approval, and cross-tenant reads/writes; all 95 tables have RLS enabled and forced |
| PostgreSQL application integration | 57 passed through the node-postgres wire protocol with a non-superuser, non-`BYPASSRLS` runtime role; covers identity, tenancy, analytics, provider governance, launchpad and revenue workflows, acquisition/CRM, creative/campaign deployment, messaging, social publishing, scheduled reporting, Jev evaluation, offline synchronization, localization, export storage failure, and evidence-preserving lifecycle behavior |
| Launchpad tenant/currency integration | All 20 profiles activate and read through the real router; outsider/invalid-country/category writes fail; NGN and EUR totals remain isolated; Portuguese activity leaves NGN totals unchanged; launchpad sales do not write `revenueEvents` |
| Launchpad sales/reconciliation | Manual and CSV sales, cash `not_required`, pending transfers, exact net-plus-fee matches, arithmetic mismatches, unmatched settlements, idempotent re-imports, changed-detail conflicts, and deliberate full reconciliation passed |
| WhatsApp boundary | Idempotent local handoff preparation, permission requirement, invalid-phone rejection, zero mocked/real fetch calls, click-only evidence, `externalCallMade: false`, and no delivery claim passed |
| Lite mode | Persisted preference, five-row response limits, unchanged full selected-period totals, reduced presentation, deliberate refresh, and disabled focus refresh passed |
| Public demo | Synthetic seeded NGN/EUR records are readable; activation, checklist, sales, revenue-agreement, statement, feedback, experiment, and other mutations remain blocked or disabled; ordinary new workspaces receive no launchpad demo sales or billing records |
| Revenue contracts | Five tests passed for integer-minor-unit half-up fees, processing-fee inclusion/exclusion, invalid rates and over-adjustment rejection, inclusive calendar-safe windows, insufficient-data experiment outcomes, and rule-version invoice explanations without causal language |
| Commercial versions/readiness | Draft editing, immutable acceptance, version supersession, termination boundaries, response/capacity/lawful-record confirmations, and expected-fee versus service-cost gates passed. Fixture: NGN 1,000,000 expected revenue at 10% projects NGN 100,000 fee and NGN 80,000 contribution after NGN 20,000 service cost; this is planning arithmetic, not a forecast |
| Enquiry/sale eligibility | Permissioned idempotent enquiries, accepted agreement/channel validation, campaign ownership, won/qualification evidence, exact customer-reference matching, existing-customer detection from pre-enquiry sales, repeat and out-of-window exclusions, matched non-cash settlement, and explicit cash confirmation passed |
| Fee statements and corrections | Initial eligible base 124,000 minor units produced a 12,400 fee; a 10,000 refund produced a 1,000 credit and a further 5,000 chargeback produced a 500 credit; net issued fees were 10,900. Exact line explanations, zero-delta duplicate-billing prevention, immutable history, disputes, and resolution passed |
| Feedback and experiments | Only verified eligible assessments prepare privacy-reviewed, SHA-256-identified, deduplicated feedback. Unconfigured providers remain blocked with no external call; mocked configured Google Ads/Meta contracts verify one deliberate tenant-credentialed request and separate acceptance evidence without claiming attribution or delivery. Controlled results, deterministic assignments, immutable exposure evidence, insufficient samples, sales-count bounds, and non-guarantee notes passed |
| TypeSafe decision contracts | Missing credentials produce zero-fetch blocked runs; mocked Choice/Score/Noul responses validate across all seven workflows; unknown choices are rejected; one deliberate request persists resolved model, tokens, latency, calculated cost, and external-call provenance; idempotent sequential reuse, concurrent pre-request claiming, and approval non-execution are verified. No live TypeSafe response was available |
| Advertising provenance regression | A successful Google campaign lookup returning no budget resource records `failed` with `externalCallMade: true`, sends no mutation, preserves the local budget, and persists the same provenance in the audit log |
| Baseline isolated production runtime | Previously passed with only the copied `dist/` bundle and `package.json`, with no adjacent `node_modules`; health, readiness, application shell, tRPC ping, and full demo bootstrap returned success against PostgreSQL |
| Launchpad production browser acceptance | All 20 playbooks rendered; NGN activation, persistent keyboard-operated checklist, manual sale, sales CSV/template, settlement CSV/template, match/mismatch/orphan reconciliation, handoff preparation, intercepted `wa.me` click, results, lite-mode totals, and print action passed; Portuguese premium transport activation, EUR sale, settlement match, and results passed |
| Guided-growth production browser acceptance | Relevant NGN and EUR guide stacks, namespaced checklist persistence, NGN 703.50 planned spend with eight break-even sales, EUR 125.00 planned spend with three break-even sales, exact two-decimal currency display, saved-plan editing after reload, LinkedIn premium-transport planning, permissioned Growth navigation, lite mode, and disabled public-demo controls passed with zero provider requests |
| Final desktop browser acceptance | Sixteen acquisition, messaging, video, creative, social, operations, decision, revenue, campaign, growth, SEO, data, dashboard, automation, approval, and settings routes rendered at 1440×1000 against the isolated production runtime with no horizontal overflow, console/page errors, failed same-origin requests, or asset failures |
| Final mobile browser acceptance | The same 16 routes passed at 390×844 with zero document-level horizontal overflow and zero unexpected browser/request errors. The focused offline outbox and operations reporting layouts were visually inspected after responsive transitions settled |
| Product-view browser acceptance | All messaging, social, and creative tabs, decision Operate/Policies/Evaluate views, revenue experiments/conversion feedback, and operations reporting rendered correctly. Portuguese `pt-PT` selection changed the document language and persisted across reload; public-demo messaging fields and save controls were disabled |
| Offline production browser acceptance | Device-local save/reload, explicit synchronization, conflict-only receipt refresh, retained conflict notice/draft, and unchanged original server ledger passed. The final fixture retained an unresolved NGN 13,000 draft, three immutable receipts, and one original NGN 12,500 server sale |
| Lifecycle production browser acceptance | Retention/legal hold, configured-storage export completion, same-person approval rejection, immediate normal-write blocking, cancellation, retention restoration, and normal-write recovery passed. A separate application regression verifies unavailable storage remains blocked without an object key or stored-file row |
| Revenue production browser acceptance | All six workflow tabs rendered against the isolated production runtime and seeded Nigerian ledger; inactive profiles show a deliberate activation state. Public-demo write actions are disabled or absent, mobile selector/status layout was visually inspected, and no external conversion-feedback request was made |
| Decision gateway browser acceptance | Seven use-case tabs, shadow-policy display, read-only demo policy controls, local-service zone/hour inputs, synthetic blocked-run provenance, ledger selection, evaluation workbench, and mobile navigation passed; no provider success was simulated |
| SEO measurement reconciliation | The API and browser both report 51,027 impressions, 1,852 clicks, 50 warehouse conversions, $1,929.60 revenue, $180 cost, $1,749.60 net contribution, and 972.0% ROI for the selected seeded range; the zero-cost project returns `null` ROI |
| Advanced SEO deterministic contracts | 11 tests passed for snippet/click/demand/position/low-history decay behavior, non-overlap validation, recurring-term keyword clusters, explicit structured-data limits, observed WebPage generation, rendered-only headings, crawler-log parsing, private/local URL rejection without fetch, missing CrUX data, and blocked WordPress configuration without fetch |
| Advanced SEO evidence integration | Authorized site/schedule persistence, non-duplicable claims, failed disallowed-target crawls, backlink/review/AI/digital-PR provenance, initial ready-review `in_progress` state, crawler-log imports, equivalent-period decay recommendations, independent CMS approval, and missing-configuration blocked submissions passed through the real router/database |
| Scheduler route acceptance | In application integration, missing `SEO_INTERNAL_TOKEN` returns 503, a wrong bearer returns 401, and the correct bearer returns completed/zero due claims. Against the running production server, an unauthenticated request returned 401 and the configured test token returned 200 with zero claims |
| Advanced SEO desktop browser acceptance | All six workspaces—Technical, Research, Authority & PR, Publishing, Local & AI, and Content refresh—rendered at 1440×1000 against the production server and PostgreSQL-compatible runtime. Expected headings/forms/evidence were present, mutating controls were disabled in the public demo, page details expanded, no document-level horizontal overflow occurred, and the final console had zero errors |
| Advanced SEO mobile browser acceptance | The same six workspaces passed at 390×844 with 44px tab targets, zero document-level horizontal overflow, zero overflowing forms, working internal tab scrolling, readable evidence/status layouts, disabled public-demo mutations, and zero console errors. Screenshots were visually inspected |
| Go ledger | Local Go tooling remains unavailable. Clean-runner run 46547444217 passed formatting/tidiness checks, `go test -mod=readonly ./...`, and vet with the committed `go.sum` at head `9b851f0fc58722f85480903a66231561a4fb269e` |
| Rust DataFusion query | Local Cargo/Rust tooling remains unavailable. Clean-runner run 46547444217 passed formatting, `cargo test --locked`, and strict Clippy with the committed `Cargo.lock` at head `9b851f0fc58722f85480903a66231561a4fb269e` |
| Deployment YAML/JSON | Parsed successfully |
| Deployment contracts | 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles checked |
| Credential scan | 369 text/source files scanned in the final tree; zero high-confidence GitHub-token, private-key, or AWS-access-key findings after excluding only the scanner's own private-key signature in `scripts/verify-deploy.py` |
| Production dependency audit | Zero known vulnerabilities in production dependencies |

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

## Revenue-assurance invariants verified

- Activity, contractual attribution, and incrementality are separate. A campaign ID or attributed sale does not establish that marketing caused the sale.
- Only an accepted immutable agreement, won permissioned enquiry, matching new customer, eligible channel/date/campaign, completed sale, and collected-payment evidence can produce a positive billable assessment.
- Prior completed sales override an incorrect `new` label. Unknown/existing customers, disallowed repeats, out-of-window sales, conflicting campaign IDs, pending/mismatched settlements, unconfirmed cash, and disputed assessments have no new statement eligibility.
- Fee inputs and outputs are integer minor units. Half-up rounding is deterministic; eligible revenue and assessed fees are non-negative. Taxes, refunds, chargebacks, pass-through charges, and optionally processing fees are explicit deductions under the signed rules.
- Recalculation uses the original agreement version. Existing statement lines cannot be updated or deleted. New documents contain only outstanding deltas; credit-only documents can have a negative net total without making an assessed fee negative.
- Statement issuance waits for the refund window and remains separate from assessment, import, reconciliation, and adjustment entry.
- Feedback preparation is idempotent and payload hashes contain no raw customer reference. Unconfigured delivery makes no provider request; configured Google Ads/Meta adapters record only actual request acceptance, never attribution verification, delivery, conversion modeling, or incrementality.
- Experiments preserve their declared minimum sample and stopping rule. Uncontrolled or under-sampled records conclude `insufficient_data`; sales cannot exceed enquiries; completed results are period/design-specific.
- Readiness economics and no-upfront-fee sustainability use entered assumptions, not forecasts. Advertising spend remains separate from platform success fees.
- All eleven current revenue-assurance tables have forced RLS and composite tenant relationships. Public demo and non-writer roles cannot mutate commercial or billing evidence.

## Jev evaluation invariants verified

- Baseline labels come only from completed provider decisions with accepted or overridden human review and a final route. Evaluation generation reads persisted evidence and makes no TypeSafe request.
- New decision runs preserve exact choice-option arrays and their SHA-256 order hash. Model pairs require identical recorded option order; option-order pairs require the same model and exact reversal of every choice list.
- Accuracy delta uses the paired baseline, not full-dataset accuracy. Calibration measures binary route correctness against final human routes; it is not conversion probability or a future-performance guarantee.
- Adding a case advances the dataset version. One immutable scored run is allowed per dataset version, and repeated generation returns the existing snapshot rather than duplicating it.
- Outcome links accept only same-tenant CRM/revenue records and preserve immutable source snapshots. Linked eligible revenue remains separated by currency and is manual observational evidence, not causal attribution, automatic CRM mutation, or incrementality.
- Synthetic browser decisions are explicitly marked as fixtures with no live provider acceptance or executed action. Browser metrics verify deterministic scoring and persistence, not real-world model quality or business outcomes.

## Advanced SEO invariants verified

- Crawl authorization is explicit and database-enforced; failed targets persist failed runs with errors, never successful empty audits. SSRF rejection occurs before fetch for local/private fixtures.
- The scheduler claim advances once and cannot be claimed again before its next due time. Configuration/authentication is checked before claims; the Temporal activity uses one attempt and the hourly schedule skips overlap.
- PageSpeed field absence remains `null`/unavailable; WordPress missing configuration makes no fetch and leaves target URL/publication timestamps absent. CMS status remains separate from live verification and URL Inspection.
- Review imports and ready responses retain `externalCallMade=false`; the ready workflow starts its recommendation `in_progress`. No review-provider publication occurs.
- Keyword grouping uses normalized recurring meaningful terms and does not infer volume, intent, difficulty, or traffic. Structured-data output explicitly disclaims full Schema.org/Google rich-result validation.
- Decay uses equivalent adjacent periods and minimum previous impressions. Snippet loss is CTR decline, position/demand diagnoses take precedence, low history returns `insufficient_data`, and stable pages create no recommendation.
- Browser fixtures used for visual acceptance were temporary, explicitly labeled synthetic preview evidence, and are not committed or presented as a live crawl/provider result.

## Not verified in this environment

- An all-green clean-runner workflow on the exact final release commit. Run 46547444217 passed application, Python, Go, Rust, and secret scan; rendered manifests failed on the reproduced offline-kubectl discovery error. The corrected 24-document offline check passes locally but still requires workflow-file publication and an observed rerun.
- Target-server PostgreSQL role, migration, function-grant, and forced-RLS acceptance.
- Live Temporal server workflow execution.
- Heavy Flink, Spark, Delta, Ray, and Sedona cluster execution.
- Live APISIX/Keycloak/open-appsec integration.
- Kubernetes server-side apply and vendor chart/operator reconciliation.
- Live Kimi model discovery/structured output and quota degradation.
- Live TypeSafe/Jev responses and model-alias resolution; credentialed tenant evaluation against real provider outcomes; operational savings or incremental downstream impact. Local calibration, option-order regression, and observational outcome links do not establish live provider acceptance, causality, or savings.
- Production object-storage upload/read/delete, lifecycle download, and purge acceptance. Configured acceptance storage and mocked storage boundaries do not certify the target production resource or partial-failure reconciliation.
- Cross-service tenant isolation across live gateway, Go, Rust, and Python deployments.
- Live Meta, Google Ads, TikTok, LinkedIn, GA4, Stripe, Shopify, CRM, SEO, media, enrichment, and outbound providers. Guided setup links and saved advertising drafts are not external-account or campaign acceptance.
- Provider advertising prices, eligibility, availability, minimums, taxes, billing currency, review times, audience reach, conversions, and actual spend. These must be checked or measured in the relevant official account; no universal benchmark is asserted.
- Live Paystack, Flutterwave, Stripe, POS, bank, MB Way, or Multibanco exports/synchronization beyond deterministic local CSV fixtures. Redacted real-export acceptance remains required.
- Jurisdiction-specific legal/tax acceptance of commercial agreements and invoices, real tenant success-fee billing/collection, and real-world profitability of the no-upfront-fee model. Local readiness arithmetic proves enforcement of entered assumptions, not business viability.
- Live Google, Meta, TikTok, or LinkedIn offline-conversion delivery. Google Ads and Meta have mocked configured delivery contracts; unconfigured providers remain blocked and no live acceptance, provider-report inclusion, attribution, or incrementality is claimed.
- Live authorized-site crawling, PageSpeed/CrUX, HTML renderer, SerpAPI organic/map, WordPress, Business Profile Performance, and URL Inspection acceptance. Mocked provider tests and temporary synthetic browser fixtures do not establish external success. No ranking, indexing, review publication, AI citation, traffic, or revenue outcome is claimed.
- Production crawler egress/connection-level address pinning, private scheduler ingress restrictions, target-role `claim_due_seo_audits()` execution, and live Temporal schedule/worker execution. Manifests and local authentication tests do not certify these deployment controls.
- Real-world incremental customer/revenue uplift. Controlled experiment persistence and insufficient-data handling do not substitute for an adequately powered tenant study.
- Live WhatsApp Cloud API sending, delivery, or read receipts. The simple launchpad handoff deliberately prepares only a `wa.me` link; the separate permissioned-messaging adapter has mocked acceptance and signed-event contracts but no live delivery acceptance.
- Mojaloop scheme-adapter callbacks, PKI, quoting, JWS, settlement, and TigerBeetle reconciliation.

CI is configured to execute application, Python, Go, Rust, PostgreSQL, deployment, and secret-scan checks on a clean runner. The observed release-candidate run establishes five passing jobs and one failed rendered-manifest job; neither CI configuration nor the locally corrected manifest check is represented as a complete clean-runner pass.

## Required production work

1. Provision a PostgreSQL `DATABASE_URL` for the hosted runtime and repeat migration, runtime-grant, transaction, and forced-RLS acceptance with the target server roles.
2. Publish the tested offline rendered-manifest workflow correction with a workflow-write-capable credential, then observe all six jobs passing on the exact final release commit. The application, Python, Go, Rust, and secret-scan passes from run 46547444217 remain valid only for that run's recorded head.
3. Reconcile every vendor profile with a pinned official chart/operator version and run server-side validation.
4. Use the prioritized P0/P1/P2 roadmap in `GRAPHED_GAP_ANALYSIS.md` to select and implement dedicated Graphed-comparable modules. Do not treat catalog entries as implementations or pursue features that would weaken consent, approval, tenant-isolation, provenance, or no-autonomous-execution boundaries.
5. Rehearse every implemented TypeSafe, Search Console, Firecrawl, Kimi, media, enrichment, outbound, Meta, and Google Ads adapter against real credentialed accounts; implement only the remaining catalog-only adapters with the same contract, idempotency, cost-capture, and failure-state discipline. Calibrate Jev per tenant in shadow mode and pin a versioned model before advisory use.
6. Rehearse launchpad imports with redacted real payment exports and independently reconcile source totals, fees, exceptions, and period boundaries in NGN or EUR. Do not enable a live payment or WhatsApp claim without a separately governed, tested adapter and real status evidence.
7. Obtain jurisdiction-specific commercial/legal/tax review and run a redacted real-tenant success-fee rehearsal, including agreement versions, new-customer evidence, collection, refund windows, statements, credit notes, disputes, audit retention, and actual invoice collection. Validate operating sustainability with real service costs rather than demo assumptions.
8. Rehearse advanced SEO against an authorized non-production site and credentialed provider accounts; verify lab/field separation, rendering, dated research observations, CMS acceptance/live verification/URL Inspection independently, review/import provenance, content-decay windows, scheduler token/network policy, due-claim behavior, and persistent failure states. Add connection-level address pinning and restrictive crawler egress before production crawling.
9. Execute the complete deployment acceptance checklist in `DEPLOYMENT.md`.

## Safety invariants for future changes

- Never claim sample data, validate-only actions, catalog entries, imported rows, link clicks, or blocked tools as live external success.
- Never auto-retry billed or side-effecting AI calls.
- Never let a Jev recommendation send, publish, clear rights, approve, execute, invent arithmetic, or bypass suppression and workspace policy.
- Never assign shared cost arbitrarily to a campaign, owner, channel, or region.
- Never trust a caller-supplied tenant header without verified identity and authorization.
- Never store creative files in source control, database blobs, or `localStorage`.
- Never weaken RLS, second-person review, tenant foreign keys, coarse-geo constraints, launchpad currency isolation, reference immutability, or the no-external-call handoff constraint to make a test pass.
- Never guarantee customers, revenue, profit, or uplift; never equate contractual attribution with incrementality; never bill unsupported, pending, refunded, duplicate, existing-customer, out-of-window, or disputed revenue.
- Never mutate accepted commercial terms or issued statement lines. Preserve minor-unit arithmetic, version history, positive adjustments, signed statement deltas, and deliberate issuance.
- Never turn prepared conversion feedback into a sent/accepted claim without actual provider-boundary evidence. Even accepted Google Ads/Meta responses do not prove attribution, provider-report inclusion, delivery, or incrementality. Preserve `insufficient_data` as a valid experiment outcome.
- Never conflate crawling, CMS acceptance, live-page verification, URL Inspection, indexing, ranking, citations, AI crawler hits, or traffic. Keep lab/field evidence separate, retain observation provenance, require authorization and tenant RLS, and leave missing provider evidence blocked/failed/unavailable rather than inventing a result.
