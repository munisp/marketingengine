# Video and Graphed traceability

## Research basis

The implementation review covered the public video at https://youtu.be/uJuxenfe-NU, its thirteen architecture/storyboard sheets, https://www.graphed.com/, and the official MIT-licensed `graphed-inc/marketing-skills` workflow documents.

Direct video-file/transcript access was unavailable during research, so metadata/captions and every storyboard sheet were inspected. No claim is made that unavailable spoken content was transcribed.

Status meanings:

- **Implemented:** a working local product path and persistence contract exist without requiring an external provider.
- **Runtime-dependent:** the dedicated module, source adapter, persistence, and mocked contract tests exist; a live run still needs real credentials and deployed infrastructure.
- **Adapter-bound:** the workflow/tool contract exists, but the external provider has no implemented source adapter and deliberately returns `blocked`.
- **Catalog only:** the workflow is represented, but there is no complete dedicated end-to-end product module.

A runtime-dependent status is not a claim of live provider acceptance. Mocked HTTP contracts verify request shape, response handling, governance, and provenance without representing an external account as connected.

## Video ideas and architecture diagrams

| Observed idea | Implementation | Status |
| --- | --- | --- |
| Warehouse-first analytics | Structured tenant-scoped analytics, normalized facts, saved warehouse queries | Implemented |
| Read warehouse, write ad APIs | Separate analytical reads and second-person, spend-capped Meta/Google Ads mutations with explicit write enablement | Runtime-dependent |
| Search-term analysis | Google Ads `search_term_view` read adapter, tenant-selected connection/campaign, and tool-run provenance | Runtime-dependent |
| Shared ad/swipe library | Tenant creative references, tags, rights notes, review metadata | Implemented |
| Five static-ad workflow | Kimi structured prompt requiring exactly five differentiated concepts and evidence boundaries | Runtime-dependent |
| UGC scripts, voice, avatar, transcription, editing | `/video` storyboard, independent rights review, Kie/ElevenLabs/fal/Tesseract runs, task refresh, and object-key outputs | Runtime-dependent |
| Human creator coordination | Brief, delivery, rights, review, creator-cost records | Implemented locally |
| Creative-director review persistence | Structured Kimi review workflow and creative review records | Runtime-dependent |
| Full-cost ROI | Spend, revenue, LTV, AI/media/creator/payment/infrastructure costs | Implemented |
| Multi-tenant measurement | Workspaces, memberships, campaign owners, transaction-scoped PostgreSQL RLS, tenant event keys | Implemented |

## Jev / TypeSafe decision recommendations

The second reviewed video, https://youtu.be/4mTLpuQpB80, motivates putting a bounded classifier before expensive generation and operational queues. Its demonstrations establish feasibility, not universal accuracy, latency, cost savings, revenue lift, or a safe autonomous trading/browser-control pattern. Current TypeSafe capabilities and limits are taken from official documentation; live TypeSafe acceptance remains credential-dependent.

| Recommended use case | Product implementation | Status |
| --- | --- | --- |
| Engager and inbound-lead triage | Suppression first; intent, urgency, risk, review Noul, and sales/support/nurture/clarify route; no send | Runtime-dependent |
| SEO routing and bounded content checks | Refresh/consolidate/rewrite/evidence/human routes with intent and evidence readiness; code retains Search Console and ROI arithmetic | Runtime-dependent |
| Video moments and storyboards | Supplied-moment hook, standalone clarity, risk, and short-form/storyboard/human route; no rights or production change | Runtime-dependent |
| Creative classification and pre-flight QA | Awareness, claim risk, format/copy evidence, and review route; no legal clearance | Runtime-dependent |
| Approval reviewer assistance | Evidence gap, risk, and reviewer-specialization route; approval/provider state remains unchanged | Runtime-dependent |
| Kimi routing and bounded verification | No-model/evidence/Kimi/clarify/specialist route plus a bounded output-check selection; no generation loop | Runtime-dependent |
| Local-service matching and instant quote | Jev service classification followed by code-owned eligibility, minimum hours, zone, urgency, and rate-card arithmetic | Runtime-dependent |
| Shadow then advisory operation | Per-tenant policies, confidence thresholds, run snapshots, model/usage/latency/cost provenance, human accept/override, and calibration metrics | Implemented locally; live provider runtime-dependent |

All decision runs are tenant-isolated and idempotent. No policy offers autonomous external execution. Mocked responses test request/response contracts and governance only.

| Evaluation capability | Implementation | Acceptance boundary |
| --- | --- | --- |
| Versioned human-labeled datasets | Immutable cases snapshot accepted/overridden final human routes and reviewer identity | Pending decisions and blocked/failed runs are ineligible; labels are not model-generated |
| Calibration and route quality | Ten confidence bins, accuracy, Brier score, bounded log loss, and override rate | Binary route-correctness calibration, not conversion or revenue probability |
| Model and option-order regression | Same-state/threshold/question-set pairs; exact option-order evidence; accuracy delta, route flips, and confidence drift | Historical runs without order evidence cannot be paired; small samples do not establish universal rankings |
| Downstream measurement | Immutable manual links to same-tenant enquiry and revenue-assessment snapshots | Observational links only; no automatic CRM writing, causal attribution, or incrementality |
| Evaluation execution | Local scoring of persisted decisions with immutable run fingerprints | No provider call, autonomous action, live TypeSafe acceptance, or guaranteed future performance |

## Graphed workflow coverage

This table records the original workflow-oriented mapping. The [current Graphed feature comparison and gap analysis](GRAPHED_GAP_ANALYSIS.md), assessed on 2026-12-01 against official Graphed product, agent-setup, tools, MCP, skills, pricing, and legal pages, is the authoritative broader comparison. It covers 44 areas—including managed pipelines, CLI/MCP/SDK, the 263-tool router, runtime projects, managed Postgres/storage, plugins, Slack, ad-spy, AI visibility, tenancy, lifecycle, commercial models, and verification—and gives each gap a priority and next action.

| Graphed capability/workflow | Product mapping | Status |
| --- | --- | --- |
| Analytics dashboard | Multi-chart dashboards, schema discovery, inclusive periods, comparisons, published embeds | Implemented |
| Google Ads guardrails | Real search-term reads, read-only brand campaigns, spend caps, validate-only proposals, second-person review, explicit writer enablement | Runtime-dependent |
| Meta insights and budget/status actions | Daily insights adapter and approval-gated budget/pause/resume mutations | Runtime-dependent |
| Static ads | Brand evidence, five concepts, static format, review, cropping/assets through provider/storage boundaries | Kimi text and Kie media runtime-dependent |
| Feedback | Performance facts, creative notes, review scores, owner/campaign rollups | Implemented locally |
| Swipe/ad research | Swipe warehouse and `search.ad_library` | Local references implemented; current-ad retrieval adapter-bound |
| UGC studio / UGC video | Scripts, formats, independent rights approval, voice/avatar/transcription stages, task/output ledger | Runtime-dependent |
| AI video editor | Explicit source asset, configured motion-edit task, status refresh, and object-key output workflow | Runtime-dependent |
| Tesseract motion | Configured motion-edit service boundary for cleanup, retake and speaker-tracking instructions | Runtime-dependent |
| Post to video | `/video`: approved source, Kimi storyboard, human editing, rights review, production runs, completion checks | Runtime-dependent |
| SEO and AI SEO | `/seo`: Search Console sync, URL Inspection, Firecrawl research, Kimi briefs/drafts, editing, independent publication, plus Advanced SEO crawling, audits, evidence, research, publishing, local/AI, and decay workspaces | Runtime-dependent |
| SEO conversions, cost, revenue and ROI | Warehouse outcome import, idempotent content-cost events, project and portfolio unit economics | Implemented locally |
| Enrichment tables | `/growth`: permissioned manual/CSV records and restricted Apollo business enrichment | Runtime-dependent |
| LinkedIn engagers / post engagers | Permission-basis/source metadata, filterable archive, no uncontrolled scraping, suppression enforcement | Implemented locally; Apollo runtime-dependent |
| Outbound | `/growth`: draft, pending review, second-person approval, opt-out footer, idempotent Resend send, honest status | Runtime-dependent |
| Workflow directory | Every automation card links to a real product module rather than acting as a static success claim | Implemented |

## Advanced SEO completion work

| Requested gap | Product implementation | Status / remaining acceptance |
| --- | --- | --- |
| Full crawling and recurring technical audits | Authorized same-origin bounded crawler, 50-page/depth/byte budgets, completed/failed run history, issue upsert/resolution, hourly/daily/weekly schedules, transactional due claims, hourly Temporal dispatcher | Implemented locally; live target-site and Temporal acceptance required |
| Robots, sitemap, canonical, redirect, broken-link and hreflang validation | Per-page extraction and recurring findings, sitemap discovery/parsing, redirect chains, observed internal-link status, hreflang return-link checks; unsampled sitemap URLs stay `not crawled` | Implemented locally with stated sample limits |
| Structured data | JSON-LD parsing, `@context`/`@graph`/`@type` and selected required-field checks, factual WebPage JSON-LD generation/copy | Implemented; deliberately not full Schema.org, Microdata/RDFa, or rich-result validation |
| Web vitals, PageSpeed, mobile and real-user performance | Mobile/desktop PageSpeed lab adapter, CrUX field observations when returned, unavailable field state otherwise, explicit TBT/INP boundary | Runtime-dependent; no synthetic performance score |
| JavaScript rendering and server logs | Configured rendered-HTML comparison with hashes/text/token/headings/findings; bounded combined-log analysis for search and AI crawlers | Renderer/log access required; no indexing or citation inference |
| Competitor SERP and keyword discovery | Dated SerpAPI organic results by query/location/device, related searches, Search Console query input, transparent recurring-term clusters | Runtime-dependent; no inferred volume, difficulty, intent, or traffic |
| Backlinks, digital PR, anchors and referring domains | Bounded backlink CSV imports with source/target/anchor/rel/domain evidence, aggregate views, factual outreach-brief preparation | Imports/local briefs implemented; no placement or earned-link claim |
| CMS deployment, indexing requests and post-publication verification | Independently approved WordPress submission, external ID/link acceptance, live-page title/content verification, separate Search Console URL Inspection | Runtime-dependent; no generic indexing request or guaranteed indexing |
| Local map grids, reviews and Business Profile | Coordinate-specific SerpAPI map observations, provider-ID review imports, response drafts/manual-posting state, Business Profile daily-metric reads | Runtime/import-dependent; no review publication or market-wide rank claim |
| AI answers, LLM citations and AI crawlers | Exact prompt/answer/cited-URL imports and separate crawler-log aggregation | Evidence workflows implemented; no training, answer-inclusion, referral, or traffic inference |
| Content decay and scheduled refreshes | Adjacent equal-length Search Console comparisons, minimum history, deterministic demand/position/snippet/click diagnoses, recommendation lifecycle, reassessment after crawls | Implemented locally; diagnostic rather than causal attribution |

## Small-business market launchpad

The Nigerian launch recommendation and its expansion to Portuguese premium transportation are implemented as a reusable catalog and product workflow rather than country-specific pages.

| Requested capability | Product implementation | Status |
| --- | --- | --- |
| Practical Nigerian SME launch path | Ten guided categories covering trades, services, commerce, hospitality, education, agencies, and logistics; NGN sales and local payment CSVs | Implemented locally |
| High-end Portuguese transportation | Detailed premium/executive transport playbook for airport, hourly, roadshow, event, hotel/concierge, venue, and corporate work; EUR booking and settlement ledger | Implemented locally |
| Ten practical categories in Portugal | Premium transport, tours, guest hospitality, restaurants/cafés, beauty/wellbeing, trades, renovation, real estate/relocation, professional training, and specialist local products | Implemented locally |
| Zero-marketing-experience workflow | Country/category selection, one-step activation, persistent setup checklist, starter offer, audience, channels, ordered campaign actions, enquiry script, follow-up, sale fields, safeguards, and print playbook | Implemented |
| External-account setup from scratch | Two to six relevant guides per category covering Google, WhatsApp, Meta/Instagram, TikTok, LinkedIn, YouTube, website/measurement, and email; official links, prerequisites, ordered persistent actions, best practices, mistakes, and measurement boundaries | Implemented locally; external account ownership remains user-managed |
| Advertisement planning | Relevant Google, Meta, TikTok, and LinkedIn draft plans with objectives, prerequisites, targeting, creative, timing, capacity, destination, user-entered budget/duration/contribution, planned-spend arithmetic, and break-even sales | Implemented locally as drafts; no campaign creation or spend |
| Permission-based mailing-list growth | Customer, enquiry, event, partnership, referral, and useful-resource capture guidance; source/permission/opt-out retention; direct navigation to the existing permissioned Growth workspace | Implemented locally; adding a contact does not prove consent or send email |
| Measurable completed sales | Manual/CSV completed-sale entry, campaign labels, pending amounts, imported fees, matched net settlements, mismatch/orphan exceptions, and selected-period totals | Implemented locally |
| Local payment/POS reconciliation | Exact tenant/profile-scoped references, integer minor units, same-currency `gross = net + fee`, idempotent imports, and changed-detail conflicts | Implemented locally |
| WhatsApp customer handoff | Permission-confirmed, editable message preview, locally generated `wa.me` URL, and click-only usage record | Implemented locally; no delivery integration |
| Low-bandwidth use | Persistent per-profile lite mode, limited response rows, text-first presentation, stale caching, no focus refresh, deliberate refresh, and lazy route bundle | Implemented |
| Easy country/category additions | Shared `MarketBlueprint`/`DomainBlueprint` catalog consumed by APIs, UI, CSV templates, ledgers, and measurement | Implemented |
| Honest commercial claims | Curated—not statistically ranked—categories; no guaranteed customers, uplift, revenue, or profit; separate attribution and settlement definitions | Enforced in product copy/tests |

Nigerian categories are plumbing, electrical/power, cleaning/facilities, moving/relocation, fashion/beauty, restaurants/hospitality, education/schools, marketing/creative agencies, retail/social commerce, and logistics/delivery. Portuguese categories are premium transport, tours/experiences, guest hospitality, restaurants/cafés/catering, beauty/wellbeing, home trades, renovation/maintenance, real estate/relocation, professional services/training, and local products/specialist retail.

The premium-transport workflow keeps quoted, confirmed, completed, cancelled/refunded, and settled states conceptually separate. Only completed sales enter the offline-sales ledger. Operators must verify availability, flight details, licensing, insurance, driver/vehicle standards, waiting/parking/toll boundaries, changes, and cancellation terms themselves. Passenger and trip details are minimized; the playbook does not authorize public exposure of customer evidence.

## Small-business revenue model and industry-practice recommendations

The platform's commercial goal is implemented as an evidence workflow, not a promise that software automatically creates demand.

| Requested capability / recommendation | Product implementation | Status / remaining acceptance |
| --- | --- | --- |
| No upfront fee; percentage of generated revenue | Versioned commercial agreements charge an agreed percentage only of eligible, platform-attributed revenue actually collected; advertising spend remains separate | Implemented locally; legal/tax and real billing acceptance required |
| Honest acquisition claims | High-intent demand capture, selective demand creation, response ownership, referrals, permissioned retention, capacity and collected-contribution guidance; explicit no-guarantee language | Implemented |
| Enquiry-to-sale evidence | Accepted rule version, permissioned enquiry, won qualification, completed sale, collected payment, settlement reconciliation, adjustments, statement | Implemented locally |
| New-customer revenue only | Stable customer references, pre-enquiry sale detection, unknown/existing exclusions, and agreement-controlled repeat-purchase treatment | Implemented locally |
| Precise eligible-revenue rules | Eligible channels, inclusive attribution window, campaign consistency, matched non-cash collection, explicit cash confirmation, processing-fee option, and refund/chargeback/tax/pass-through deductions | Implemented locally |
| Deterministic success fees | Integer minor units, bounded basis points, half-up rounding, exact per-line explanation, and immutable original agreement version | Implemented |
| Sustainable operations | Response owner/hours, fulfilment capacity, contribution per sale, expected eligible revenue, monthly platform service cost, and acceptance-blocking economics gates | Implemented as planning arithmetic; not a viability forecast |
| Tenant statements and corrections | Deliberate post-refund-window issuance, immutable lines, duplicate-billing prevention, signed net totals, charge/credit deltas, disputes, CSV line export | Implemented locally |
| Advertising conversion feedback | Verified-eligibility filter, privacy confirmation, payload hash, dual deduplication, source-preserved click IDs, and tenant-owned Google Ads/Meta delivery adapters | Preparation and mocked delivery contracts implemented; unconfigured providers remain blocked and live provider acceptance/reconciliation is still required |
| Incrementality testing | Hypothesis, baseline/comparison, dates, stopping rule, minimum sample, controlled-design confirmation, insufficient-data outcomes, and period-specific result notes | Implemented locally; no real-world uplift claim |

Industry practice is encoded as a sequence: agree commercial credit rules before acquisition; prioritize high-intent demand where suitable; ensure a named person responds during staffed hours; use demand creation selectively rather than promising universal performance; earn referrals and retention permission; optimize collected customer contribution rather than clicks alone; test causal questions separately with an adequate controlled design.

## Scheduled reporting and operational evidence

| Requested capability | Product implementation | Status / remaining acceptance |
| --- | --- | --- |
| Recurring performance and revenue reports | `performance_report` jobs reuse the existing automation ledger and bounded five-minute Temporal general dispatcher; manual generation uses the same executor | Implemented locally; live Temporal service acceptance required |
| Durable downloadable output | Bounded Markdown aggregates, server-side object upload, independent metadata/byte read-back, size/SHA-256 checks, object-key-only persistence, and authenticated short-lived downloads | Implemented with application test doubles and browser storage stand-in; live object storage not accepted |
| Data freshness and quota honesty | Current/stale/no-source states from source timestamps, configurable thresholds, bounded source rows, explicit oversized-source failure, per-currency totals, and no invented zero outcomes | Implemented locally |
| Report notifications | Per-user report-ready/stale/failure preferences, persistent in-app evidence, optional tenant-Resend email, one attempt per report/recipient/channel, and separate provider acceptance | Implemented locally; no live Resend acceptance or delivery claimed |
| Evidence retention | Immutable ready output and terminal delivery records, protected against direct deletion, with audit-compatible object metadata | Implemented locally; lifecycle purge preserves these records and report/evidence objects |
| Honest business interpretation | Explicit separation of platform attribution, eligible collected revenue, incrementality, no-source rows, and stale evidence | Enforced in generated content and product UI |

## Acquisition, messaging, closure, and lifecycle completion

| Requested capability | Product implementation | Status / remaining acceptance |
| --- | --- | --- |
| Acquisition and CRM | Origin-bound public forms/touchpoints, lead ownership/stages/activities/recycling, revenue links, and privacy-reviewed HubSpot synchronization | Implemented locally with synthetic integration fixtures; live public-form abuse and HubSpot acceptance remain required |
| Approved creative/campaign deployment | Immutable creative snapshots/hashes, second-person approval, tenant-owned credentials, one-attempt Meta/Google deployment, and separate provider read-back | Implemented with provider contracts; no live advertising acceptance claimed |
| Revenue closure | Stripe sales/settlement normalization, immutable statement collections, Resend statement delivery, Stripe Checkout links, and paid-state evidence constraints | Implemented locally; checkout/email acceptance is not payment/delivery and live reconciliation remains required |
| Permissioned lifecycle messaging | Email/WhatsApp contacts, lists, segments, templates, campaigns, sequences, approvals, suppression, signed webhooks, and provider event evidence | Implemented with mocked contracts and database integration; no live send/delivery/read/reply acceptance claimed |
| Social publishing | Facebook Page drafts/schedules, independent approval, one-attempt publishing, read-back, and bounded comments | Implemented locally; post/comment evidence does not create engagement, consent, leads, sales, or revenue |
| Final media evidence | Final-video object key, SHA-256, byte size, duration, and read-back constraints before completion | Implemented locally; real storage/transcoding/provider acceptance remains required |
| Controlled revenue experiments | Keyed pseudonymous assignment/event hashes, immutable allocations/assignments/exposures, exposure evidence, and insufficient-data outcomes | Implemented locally; concurrency and adequately powered live studies remain acceptance work |
| Interface localization | English and European Portuguese exact-message translations, local preference, document language, attributes, and `Intl` formatting | Implemented and visually accepted; specialist/provider/tenant content may intentionally remain English |
| Offline sales | Bounded browser-only drafts, explicit SHA-256/idempotent synchronization, advisory-lock serialization, immutable receipts, and unresolved conflicts | Implemented with real PostgreSQL integration; browser save/reload/sync/receipt-refresh/conflict preservation and focused mobile outbox accepted with synthetic fixtures |
| Workspace lifecycle | Redacted bounded exports, short-lived downloads, retention/legal hold, closure write blocking, second-person offboarding/purge, credential/token shutdown, and evidence-preserving purge | Implemented with synthetic tenant integration; retention/legal hold, export outcomes, approval rejection, write blocking, cancellation, and restoration browser-accepted. Production object cleanup and second-person browser approval remain environment acceptance work |

## Measurement boundaries

- Search Console supplies impressions, clicks, and position. Position is aggregated as an impression-weighted average.
- Warehouse outcome rows supply conversions and revenue; Search Console is not treated as a conversion system.
- Content ROI is `(revenue − cost) / cost`; zero-cost ROI is `null`, not infinity or zero.
- The SEO opportunity score is a transparent prioritization heuristic, not a traffic or revenue forecast. Advanced keyword clusters are shared-term research triage only and carry no inferred volume, difficulty, intent, or value.
- Crawl completion covers only the recorded bounded sample. Sitemap discovery is not crawling, CMS acceptance is not live-page verification, URL Inspection is not indexing acceptance, and no generic indexing request is made.
- Lighthouse lab metrics and CrUX field metrics are not interchangeable. Total Blocking Time is not INP; missing field data stays unavailable. Renderer output and crawler hits do not prove indexing, citations, answer inclusion, training use, or traffic.
- SERP and map positions apply only to their recorded query/location/device/grid/time. Imported backlinks, reviews, AI answers, and performance rows are source-labelled observations, not provider acceptance or guaranteed future outcomes. Review responses are never published by this release.
- Content-decay reasons are deterministic diagnostic labels over equivalent periods, not causal attribution. Low history returns `insufficient_data`, and stable pages create no refresh recommendation.
- Meta and Google reads return provider data to the tool ledger without silently overwriting local warehouse facts.
- Provider writes update the local campaign registry only after provider acceptance.
- Jev route confidence is not a conversion probability, revenue forecast, legal clearance, or approval. Decision cost is calculated from persisted usage and the configured input-token price; actual operational savings and downstream tenant outcomes require separate measurement.
- Local-service quotes are deterministic estimates from the application's rate card, not provider-accepted bookings or Jev-generated prices.
- Launchpad recorded sales are gross completed-sale entries, not settled cash, profit, incremental revenue, or proof of marketing-caused demand. Campaign linkage is an attribution label only.
- Matched settlements are imported net amounts whose exact reference and `net + fee` arithmetic match a sale. They do not prove a live provider connection. Pending, mismatched, unmatched, and fee measures remain separate.
- NGN and EUR ledgers never convert or combine currencies. Launchpad rows do not modify existing `revenueEvents` or executive analytics, avoiding double counting.
- Sales and settlement measures use the selected reporting period; checklist progress and handoff counts are all-time. Core setup and external-account setup retain separate completion measures. Lite-mode row limits do not alter those totals.
- A saved advertising plan is local draft state only. It does not connect an external account, create a campaign, authorize payment, spend money, or generate customers. Actual provider spend remains unknown unless separately imported or measured.
- Planned spend is exactly `daily budget × duration days`. Break-even completed sales are `ceil(planned spend / contribution per completed sale)` when positive contribution is supplied. These are user-assumption calculations, not platform price quotations or conversion, sales, revenue, or profit forecasts.
- Mailing-list growth is permission-based. Buying, renting, scraping, harvesting, or exchanging lists is prohibited; a public email address or social follow is not blanket marketing consent. Contact creation alone proves neither consent nor delivery.
- Prepared WhatsApp links and link clicks are workflow usage only. They are not leads, sent/delivered/read messages, bookings, customers, or revenue.
- The 20 categories are curated operational starting points, not a proven market-size ranking or demand forecast. Any uplift claim needs a baseline and equivalent-period comparison.
- A platform-attributed sale is a contractual credit classification under an accepted agreement, not proof of incrementality. New/existing/repeat, channel, window, campaign, collection, adjustment, and dispute rules determine billing eligibility independently of causal claims.
- Success fees use eligible collected minor-unit revenue after explicit deductions. Pending/mismatched non-cash settlements and unconfirmed cash are not collected evidence. Existing statement lines never change; corrections appear as later credit or charge deltas.
- Projected readiness fees and platform contribution are arithmetic from operator-entered revenue and cost assumptions. They are not customer, revenue, profit, or platform-viability forecasts.
- Blocked conversion-feedback rows prove local payload preparation and deduplication only. Accepted Google Ads/Meta rows prove only the recorded provider response to one deliberate request; neither state proves attribution, ad-report inclusion, incrementality, or a new sale. Human reconciliation is not automated provider read-back.
- An experiment with inadequate counts or an uncontrolled design concludes `insufficient_data`. A completed controlled result applies to its recorded period/design and does not guarantee future uplift.

## Parity conclusion

The repository now has dedicated SEO/AI SEO and Advanced SEO, post-to-video/media, engager/enrichment, and approval-gated outbound modules, plus source adapters for Search Console, Firecrawl, PageSpeed, a configured HTML renderer, SerpAPI, WordPress, Google Business Profile Performance, Apollo, Resend, Kie, ElevenLabs, fal, Tesseract motion editing, Meta Ads, and Google Ads. Their mocked contracts and tenant/governance tests are part of the application suite.

Full live Graphed parity is still **not claimed**. Live accounts and production object storage have not been accepted in this environment; some catalog providers and current-ad retrieval remain adapter-bound; external API versions and permissions must be validated against each operator's account. A source adapter, catalog entry, queued task, or synthetic demo record is never represented as successful external execution.
