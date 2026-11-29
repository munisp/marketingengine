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

## Files and creative rights

Store creative objects in object storage, not the repository, database blobs, or `localStorage`. Persist object keys rather than expiring URLs. File records enforce workspace and owner checks and a 25 MB limit. Approved/published creative states require rights clearance.

## Geography and enrichment

Sedona accepts only country/region aggregates and administrative polygons. Reject coordinates, H3 cells, customer keys, IP addresses, and user-supplied geometry. Lead enrichment must use permitted business records and configured providers; provider cost belongs in the operating-cost ledger.

## Commercial and revenue evidence

- All nine revenue-assurance tables enable and force tenant RLS. Composite tenant foreign keys prevent linking another tenant's profile, agreement, campaign, enquiry, sale, settlement, assessment, or statement. Public demo and viewer/analyst roles are read-only.
- Stable customer and enquiry references are internal pseudonymous identifiers, not permission to collect sensitive identity data. Store only the minimum evidence needed for qualification and reconciliation; do not place sensitive customer notes in statements, feedback, or audit metadata.
- Accepted agreement terms and issued statement lines are immutable at database level. Adjustments are positive, deduplicated evidence records that trigger recalculation; operators must not rewrite financial history through direct SQL.
- Success-fee calculations are deterministic application code, not AI output. Disputes exclude assessments from new statements until resolved. Statement status and audit history must be retained under the tenant's legal, tax, retention, and access policies.
- Conversion feedback requires a privacy review and verified eligible assessment. Payloads are SHA-256-identified without raw customer references. Current rows are always `blocked`, `externalCallMade=false`, and `providerAccepted=false`; no network request occurs. Any future provider adapter requires a new consent, data-minimization, egress, idempotency, retention, and live-response review.
- Experiment evidence supports only its declared design and period. Controlled-design confirmation and minimum sample constraints prevent an under-sampled or uncontrolled comparison from becoming a completed causal claim.

## Advanced SEO and crawler boundary

- Only an authorized workspace writer can register a site, and the database requires explicit crawl authorization. Public demo and read-only roles cannot run audits, import evidence, change findings, prepare deployments, or synchronize providers.
- Crawler URLs are restricted to HTTP/HTTPS, standard ports, no embedded credentials, and public resolved addresses. Every manual redirect is revalidated; localhost, private, loopback, link-local, reserved, multicast, and disallowed ranges are rejected. Redirect, origin, depth, page-count, response-time, and streaming-byte limits bound work. DNS prevalidation alone is not absolute rebinding defense: add connection-level address pinning and restrictive egress before production use.
- The scheduler token is server-only, shared only by the application and Temporal worker, compared with length-checked timing-safe comparison, and never exposed through `VITE_` configuration. Missing token configuration returns 503; missing/wrong bearer credentials return 401 before any database claim. Keep `/api/internal/seo/run-due` off public gateway routes.
- All seven advanced SEO tables enable and force RLS with composite tenant relationships. Due jobs are claimed transactionally and each audit re-enters its tenant transaction. Provider errors are credential-safe and deliberately not auto-retried.
- Imported logs, backlinks, reviews, and AI answers are untrusted evidence. Enforce line/row/byte bounds and remove cookies, authorization values, personal data, and sensitive query content before import. `externalCallMade=false` and source references distinguish imports from live provider observations.
- CMS publication requires an independent reviewer and approved project. Submitted/published/verified states have database evidence constraints; verified deployments require live-page evidence. URL Inspection stores provider evidence only and never becomes generic indexing acceptance. Review responses remain local drafts/manual-posting preparation.

## Network and runtime

Kubernetes workloads run as non-root with read-only root filesystems, dropped capabilities, no service-account token automount, explicit resource budgets, and default-deny ingress/egress. External HTTPS egress should be narrowed with an egress gateway or FQDN-aware policy.

Dapr components are scoped to named applications. Kafka uses SASL/TLS in the production profile; Redis uses authentication/TLS. Topic auto-creation is disabled.

## Security operations

Route gateway, application audit, Kubernetes audit, Dapr, Temporal, host, and network events to Wazuh/OpenSearch. Enrich alerts with OpenCTI where appropriate. Preserve tenant labels while redacting tokens, cookies, authorization headers, and prompt content. Cross-tenant attempts, OIDC attack patterns, Mojaloop signature failures, privileged containers, and unexpected egress are high-priority detections.

## Reporting a vulnerability

Do not open a public issue containing exploit details or credentials. Contact the repository owner privately, rotate exposed credentials immediately, and include a minimal reproduction with affected tenant boundaries.
