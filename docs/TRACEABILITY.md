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

## Graphed workflow coverage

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
| SEO and AI SEO | `/seo`: Search Console sync, URL Inspection, Firecrawl research, Kimi briefs/drafts, editing, independent publication | Runtime-dependent |
| SEO conversions, cost, revenue and ROI | Warehouse outcome import, idempotent content-cost events, project and portfolio unit economics | Implemented locally |
| Enrichment tables | `/growth`: permissioned manual/CSV records and restricted Apollo business enrichment | Runtime-dependent |
| LinkedIn engagers / post engagers | Permission-basis/source metadata, filterable archive, no uncontrolled scraping, suppression enforcement | Implemented locally; Apollo runtime-dependent |
| Outbound | `/growth`: draft, pending review, second-person approval, opt-out footer, idempotent Resend send, honest status | Runtime-dependent |
| Workflow directory | Every automation card links to a real product module rather than acting as a static success claim | Implemented |

## Measurement boundaries

- Search Console supplies impressions, clicks, and position. Position is aggregated as an impression-weighted average.
- Warehouse outcome rows supply conversions and revenue; Search Console is not treated as a conversion system.
- Content ROI is `(revenue − cost) / cost`; zero-cost ROI is `null`, not infinity or zero.
- The SEO opportunity score is a transparent prioritization heuristic, not a traffic or revenue forecast.
- Meta and Google reads return provider data to the tool ledger without silently overwriting local warehouse facts.
- Provider writes update the local campaign registry only after provider acceptance.
- Jev route confidence is not a conversion probability, revenue forecast, legal clearance, or approval. Decision cost is calculated from persisted usage and the configured input-token price; actual operational savings and downstream tenant outcomes require separate measurement.
- Local-service quotes are deterministic estimates from the application's rate card, not provider-accepted bookings or Jev-generated prices.

## Parity conclusion

The repository now has dedicated SEO/AI SEO, post-to-video/media, engager/enrichment, and approval-gated outbound modules, plus source adapters for Search Console, Firecrawl, Apollo, Resend, Kie, ElevenLabs, fal, Tesseract motion editing, Meta Ads, and Google Ads. Their mocked contracts and tenant/governance tests are part of the application suite.

Full live Graphed parity is still **not claimed**. Live accounts and production object storage have not been accepted in this environment; some catalog providers and current-ad retrieval remain adapter-bound; external API versions and permissions must be validated against each operator's account. A source adapter, catalog entry, queued task, or synthetic demo record is never represented as successful external execution.
