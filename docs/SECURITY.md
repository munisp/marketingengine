# Security and tenancy

## Trust boundaries

- Browser and API clients are untrusted.
- APISIX verifies Keycloak OIDC and overwrites declared tenant headers from verified claims.
- The application verifies the JWT independently; a gateway header alone is not trusted.
- Workspace membership and role checks remain mandatory after authentication.
- Go and Rust services require body/header tenant agreement.
- PostgreSQL forced RLS is the final production data boundary.

## OIDC requirements

Use RS256, TLS discovery, exact issuer and audience validation, short access-token lifetimes, secure cookies, PKCE, and nonce for the browser flow. Service routes are bearer-only. APISIX `upstream_headers` uses the claim path `["workspace_id"]` and clears caller-supplied values first.

Each service token must be scoped to the intended workspace. A token without the required workspace claim cannot invoke tenant-bound Go/Rust operations.

## Database roles

The runtime role must be `NOINHERIT` where practical and must not have `BYPASSRLS`, superuser, or table-owner bypass rights. Grant only required table and sequence privileges. Set `app.workspace_id` transaction-locally. Kubecost quarantine additionally requires transaction-local `app.cost_allocator=on`.

Do not disable RLS to resolve a migration or permissions failure. Never use destructive `db:push --force` against user data.

## Controlled actions

- External mutations begin as validate-only proposals.
- Brand campaigns are read-only.
- Spend caps and allowed action types are checked before proposal.
- A reviewer must differ from the requester.
- Approved/executed states require a reviewer.
- Execution, failure, blocking, and rollback states are audited.
- Missing provider credentials produce `blocked`, never fabricated success.

## Secrets and AI

Kimi credentials, OIDC client secrets, database DSNs, object-storage credentials, Mojaloop PKI, and provider tokens are server-side secrets. Do not expose them through `VITE_` variables, browser logs, source control, issue reports, or generated documentation.

Kimi model IDs are discovered at runtime. The AI SDK calls the gateway from the backend with the application ID header. Quota/configuration failures must degrade visibly. AI and object-storage usage consume the owner's quota.

No automatic retry is applied to billed or side-effecting AI calls. Prompt content and authorization material are redacted from operational logs.

## Tenant credentials, OAuth, and signed webhooks

- Tenant access tokens, refresh tokens, API keys, app secrets, and webhook secrets are accepted only through server-side authenticated actions and stored as AES-256-GCM envelopes with random 96-bit IVs, authentication tags, and tenant/connection-bound additional authenticated data. `TENANT_CREDENTIAL_KEY` must encode exactly 32 bytes and stays outside the database/repository. Plaintext size is bounded, responses return metadata rather than secrets, and exports redact credential-like columns.
- This release supports one active decryption key/version, not a transparent multi-version keyring. Rotating `TENANT_CREDENTIAL_KEY_VERSION` without re-encrypting existing envelopes makes those credentials unavailable. Back up and restore the active key deliberately; do not log or place it in `VITE_` configuration.
- OAuth state is unguessable, expiring, single-use, and bound to tenant/connection/callback context. Google uses PKCE. Callback codes and provider tokens never become audit metadata or frontend state. Meta/Google client secrets remain server-only.
- Public Resend and WhatsApp routes verify signatures over the unmodified raw body before accepting events, apply a 256 KiB body limit, resolve tenant/connection/delivery claims through restricted database functions, and deduplicate external event IDs. Resend verification includes its signed timestamp window; WhatsApp verification uses HMAC-SHA256. The WhatsApp verification token protects only the challenge, not event payloads.
- Postiz API keys and OAuth access tokens use the same tenant/connection-bound credential envelopes and are sent only in the direct `Authorization` header. Cloud is pinned to its exact HTTPS `/public/v1` root; self-hosted roots reject non-HTTPS, embedded credentials, query strings, and fragments. Provider configuration and test evidence contain counts/metadata, never plaintext secrets.
- Postiz callback tokens are random, one-time-display secrets stored only as SHA-256 hashes with a short display prefix. The public route accepts at most 256 KiB, requires a JSON object, discovers only active token routing through a narrow security-definer hash lookup, and persists tenant-scoped receipts idempotently. Postiz payload signatures are not assumed; a callback is an untrusted hint and cannot create `published` state without separate API reconciliation. The private run-due route uses narrow security-definer functions to discover only bounded workspace/record identifiers, then performs every receipt reconciliation and post dispatch inside the mapped tenant's forced-RLS transaction.
- Postiz scheduling requires a tested connection, discovered active channel, future UTC time, approved rights-cleared creative where media is selected, and second-person approval. Provider settings and media are bounded, caller `__type` is stripped, workspace object bytes are read server-side, and exactly one schedule submission is allowed per local post with no automatic retry. Public REST/MCP exposes only redacted read tools and never provider settings, evidence, idempotency keys, or write capabilities.
- Public lead forms require strict validation, bounded payloads, rate/abuse controls, and keyed contact pseudonyms. Submission does not expose tenant data or infer blanket marketing consent. Signed provider status/reply events do not prove a customer, sale, revenue, or new marketing permission.

## Files and creative rights

Store creative objects in object storage, not the repository, database blobs, or `localStorage`. Persist object keys rather than expiring URLs. File records enforce workspace and owner checks and a 25 MB limit. Approved/published creative states require rights clearance.

## Geography and enrichment

Sedona accepts only country/region aggregates and administrative polygons. Reject coordinates, H3 cells, customer keys, IP addresses, and user-supplied geometry. Lead enrichment must use permitted business records and configured providers; provider cost belongs in the operating-cost ledger.

## Commercial and revenue evidence

- All nine revenue-assurance tables enable and force tenant RLS. Composite tenant foreign keys prevent linking another tenant's profile, agreement, campaign, enquiry, sale, settlement, assessment, or statement. Public demo and viewer/analyst roles are read-only.
- Stable customer and enquiry references are internal pseudonymous identifiers, not permission to collect sensitive identity data. Store only the minimum evidence needed for qualification and reconciliation; do not place sensitive customer notes in statements, feedback, or audit metadata.
- Accepted agreement terms and issued statement lines are immutable at database level. Adjustments are positive, deduplicated evidence records that trigger recalculation; operators must not rewrite financial history through direct SQL.
- Success-fee calculations are deterministic application code, not AI output. Disputes exclude assessments from new statements until resolved. Statement status and audit history must be retained under the tenant's legal, tax, retention, and access policies.
- Conversion feedback requires a privacy review and verified eligible assessment. Payloads are SHA-256-identified without raw customer references in local evidence. Missing configuration or an unaccepted adapter remains blocked with no external call. A configured provider delivery is deliberate, deduplicated, and records actual request-boundary evidence; provider event acceptance does not verify attribution, delivery, a sale, or incrementality and is never automatically retried after an ambiguous response.
- Experiment evidence supports only its declared design and period. Controlled-design confirmation and minimum sample constraints prevent an under-sampled or uncontrolled comparison from becoming a completed causal claim. Subject/event evidence uses server-side keyed hashes and pseudonymous references; raw subject identifiers do not belong in assignment evidence, audit payloads, browser storage, or logs.

## Advanced SEO and crawler boundary

- Only an authorized workspace writer can register a site, and the database requires explicit crawl authorization. Public demo and read-only roles cannot run audits, import evidence, change findings, prepare deployments, or synchronize providers.
- Crawler URLs are restricted to HTTP/HTTPS, standard ports, no embedded credentials, and public resolved addresses. Every manual redirect is revalidated; localhost, private, loopback, link-local, reserved, multicast, and disallowed ranges are rejected. Redirect, origin, depth, page-count, response-time, and streaming-byte limits bound work. DNS prevalidation alone is not absolute rebinding defense: add connection-level address pinning and restrictive egress before production use.
- The scheduler token is server-only, shared only by the application and Temporal worker, compared with length-checked timing-safe comparison, and never exposed through `VITE_` configuration. Missing token configuration returns 503; missing/wrong bearer credentials return 401 before any database claim. Keep `/api/internal/seo/run-due` off public gateway routes.
- All seven advanced SEO tables enable and force RLS with composite tenant relationships. Due jobs are claimed transactionally and each audit re-enters its tenant transaction. Provider errors are credential-safe and deliberately not auto-retried.
- Imported logs, backlinks, reviews, and AI answers are untrusted evidence. Enforce line/row/byte bounds and remove cookies, authorization values, personal data, and sensitive query content before import. `externalCallMade=false` and source references distinguish imports from live provider observations.
- CMS publication requires an independent reviewer and approved project. Submitted/published/verified states have database evidence constraints; verified deployments require live-page evidence. URL Inspection stores provider evidence only and never becomes generic indexing acceptance. Review responses remain local drafts/manual-posting preparation.

## Scheduled reports and delivery evidence

- All three reporting tables enable and force tenant RLS. Composite keys bind report output to the tenant/job/run and deliveries to the tenant/report/recipient. Workspace readers can list metadata, but only a ready report with matching storage evidence can mint a download URL. Public-demo and read-only roles cannot mutate schedules or preferences.
- Report content can contain commercially sensitive spend, revenue, CRM-count, and fee aggregates. Generate it only inside the tenant transaction, keep bytes in server-side object storage, and persist only the object key, checksum, size, source summary, and evidence. Never place report bytes or persistent signed URLs in PostgreSQL, source control, browser storage, notification text, or audit payloads.
- Ready state requires independent metadata and byte read-back with the generated size and SHA-256. Database triggers protect ready output and terminal delivery evidence from modification and direct deletion. The audited workspace lifecycle preserves report/evidence objects and their database records during eligible-record purge; legal holds block purge, and retained evidence is not described as complete erasure.
- Per-user preferences authorize only the selected notification channels; they are not proof of delivery. In-app `recorded` means the workspace notification persisted without an external request. Resend `accepted` requires external-call evidence and a provider ID but still does not establish inbox delivery, opening, or clicking. Do not automatically retry a send after an ambiguous response.
- Object-storage and Resend credentials remain server-side. Download URLs are minted only on authenticated request and are never persisted. Notification failures must not destroy or relabel verified report evidence.

## Jev evaluation evidence

- All five evaluation tables enable and force tenant RLS, and every decision/dataset/run/result/outcome relationship is tenant-composite. Workspace readers can inspect evidence; only writers can define datasets, add reviewed cases, score versions, or link outcomes. Only workspace administrators can archive datasets.
- Evaluation labels come from persisted human accepted/overridden dispositions, never a proposed model conclusion. Cases, scored runs, per-case results, and outcome snapshots reject update and deletion at the database boundary. New evidence requires a new dataset version or evaluation run.
- Exact option-order evidence prevents unrecorded historical orderings from being presented as controlled comparisons. Model/order pairs also require matching tenant, state hash, use case, question-set version, and confidence threshold. Scoring existing records makes no provider request and cannot execute a recommended route.
- Outcome links expose only actual same-tenant CRM/revenue records to authorized workspace users. Manual links require a limitation note and remain observational; do not convert them into causal attribution, marketing consent, automatic CRM mutations, or cross-currency revenue totals. Retention/offboarding must reconcile these immutable records through an audited workflow.

## Offline drafts and workspace lifecycle

- Offline sale drafts are browser-local, workspace/profile-namespaced, bounded, and visibly unsynced. They are not server persistence, backup, financial evidence, or report input. Never store provider credentials, sensitive customer notes, report bytes, media, or persistent signed URLs in that browser outbox.
- Offline synchronization requires an authenticated active-workspace writer and an explicit user action. A SHA-256 payload hash binds each client draft ID, a tenant/draft transaction advisory lock serializes retries, and identical retries return immutable receipts. Changed payload IDs and ledger conflicts never overwrite existing financial facts; corrections receive a new draft ID. Receipt updates/deletes are rejected by database triggers and no provider request occurs.
- Workspace exports execute under tenant RLS, redact credential-like columns, stop above row/byte limits instead of truncating, and store bytes only in server-side object storage. Export/download actions are audited. Signed URLs are short-lived, issued only on explicit authenticated request, and never persisted.
- Requesting closure immediately blocks ordinary writes. Messaging/social dispatch and read-back independently require an active workspace. Offboarding and purge require separate second-person owner/admin approval; offboarding revokes credentials/tokens and disables queued work without pretending external provider resources were deleted.
- Legal hold blocks purge. Eligible objects are deduplicated and deleted before tenant-bound database deletion, while report/evidence objects and financial/reporting/evaluation/synchronization/audit/dependency records remain preserved. The result exposes actual blocked and retained tables. Never bypass immutable triggers, describe retention hold as complete erasure, or automatically repeat an ambiguous side-effecting provider call while reconciling partial object deletion.

## Network and runtime

Kubernetes workloads run as non-root with read-only root filesystems, dropped capabilities, no service-account token automount, explicit resource budgets, and default-deny ingress/egress. External HTTPS egress should be narrowed with an egress gateway or FQDN-aware policy.

Dapr components are scoped to named applications. Kafka uses SASL/TLS in the production profile; Redis uses authentication/TLS. Topic auto-creation is disabled.

## Security operations

Route gateway, application audit, Kubernetes audit, Dapr, Temporal, host, and network events to Wazuh/OpenSearch. Enrich alerts with OpenCTI where appropriate. Preserve tenant labels while redacting tokens, cookies, authorization headers, and prompt content. Cross-tenant attempts, OIDC attack patterns, Mojaloop signature failures, privileged containers, and unexpected egress are high-priority detections.

## Reporting a vulnerability

Do not open a public issue containing exploit details or credentials. Contact the repository owner privately, rotate exposed credentials immediately, and include a minimal reproduction with affected tenant boundaries.
