# Video and Graphed traceability

## Research basis

The implementation review covered the public video at https://youtu.be/uJuxenfe-NU, its thirteen architecture/storyboard sheets, https://www.graphed.com/, and the official MIT-licensed `graphed-inc/marketing-skills` workflow documents.

Direct video-file/transcript access was unavailable during research, so metadata/captions and every storyboard sheet were inspected. No claim is made that unavailable spoken content was transcribed.

Status meanings:

- **Implemented:** a working local product path and persistence contract exist.
- **Runtime-dependent:** the local workflow exists but needs live AI/storage credentials for an end-to-end run.
- **Adapter-bound:** the workflow/tool contract exists; the external provider deliberately returns `blocked` until a real adapter and credentials are configured.
- **Catalog only:** the workflow is represented, but there is no complete dedicated end-to-end product module.

## Video ideas and architecture diagrams

| Observed idea | Implementation | Status |
| --- | --- | --- |
| Warehouse-first analytics | Structured tenant-scoped analytics, normalized facts, saved warehouse queries | Implemented |
| Read warehouse, write ad APIs | Separate analytical reads and validate-only/approval-gated mutation proposals | Implemented locally |
| Search-term analysis | Google Ads search-term tool contract and campaign governance | Adapter-bound |
| Shared ad/swipe library | Tenant creative references, tags, rights notes, review metadata | Implemented |
| Five static-ad workflow | Kimi structured prompt requiring exactly five differentiated concepts and evidence boundaries | Runtime-dependent |
| UGC scripts, voice, avatar, transcription, editing | Dedicated creative formats plus Kie/ElevenLabs/FAL/Tesseract tool contracts and run ledger | Adapter-bound |
| Human creator coordination | Brief, delivery, rights, review, creator-cost records | Implemented locally |
| Creative-director review persistence | Structured Kimi review workflow and creative review records | Runtime-dependent |
| Full-cost ROI | Spend, revenue, LTV, AI/media/creator/payment/infrastructure costs | Implemented |
| Multi-tenant measurement | Workspaces, memberships, campaign owners, RLS migrations, tenant event keys | Implemented; web Postgres cutover pending |

## Graphed workflow coverage

| Graphed capability/workflow | Product mapping | Status |
| --- | --- | --- |
| Analytics dashboard | Multi-chart dashboards, schema discovery, inclusive periods, comparisons, published embeds | Implemented |
| Google Ads guardrails | Search-term contract, read-only brand campaigns, spend caps, validate-only mutations, second-person review | Local controls implemented; live API adapter-bound |
| Static ads | Brand evidence, five concepts, static format, review, cropping/assets through provider/storage boundaries | Kimi text runtime-dependent; media adapter-bound |
| Feedback | Performance facts, creative notes, review scores, owner/campaign rollups | Implemented locally |
| Swipe/ad research | Swipe warehouse and `search.ad_library` | Local references implemented; current-ad retrieval adapter-bound |
| UGC studio / UGC video | Scripts, formats, voice/avatar/transcription stages, rights and review | Adapter-bound |
| AI video editor | Explicit source/run/provider workflow and tool-run ledger | Adapter-bound |
| Tesseract motion | Silence removal, speaker tracking, retake/motion-edit tool contract | Adapter-bound |
| Post to video | Approved-content-to-storyboard workflow definition | Catalog only |
| SEO and AI SEO | Search Console connector, query/page research, human-review workflow | Connector adapter-bound; dedicated SEO studio not complete |
| Enrichment tables | Permissioned provider-routed enrichment contracts and visible costs | Adapter-bound |
| LinkedIn engagers / post engagers | Permitted engager research workflow definitions | Catalog/adapter-bound; no complete dedicated module |
| Outbound | Approved email tool contract; no uncontrolled send | Adapter-bound |

## Parity conclusion

The repository implements the core warehouse, governance, multi-tenancy, creative-review, dashboard, and full-cost ROI foundations. It does **not** claim full live Graphed parity. Dedicated post-to-video, SEO, and engager modules remain incomplete, and every credential-bound media/ad/enrichment/outbound integration requires real implementation and acceptance tests before parity can be claimed.

A catalog entry is not represented as a successful provider integration. This distinction is intentional and part of the product contract.
