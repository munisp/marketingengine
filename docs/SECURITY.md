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

## Network and runtime

Kubernetes workloads run as non-root with read-only root filesystems, dropped capabilities, no service-account token automount, explicit resource budgets, and default-deny ingress/egress. External HTTPS egress should be narrowed with an egress gateway or FQDN-aware policy.

Dapr components are scoped to named applications. Kafka uses SASL/TLS in the production profile; Redis uses authentication/TLS. Topic auto-creation is disabled.

## Security operations

Route gateway, application audit, Kubernetes audit, Dapr, Temporal, host, and network events to Wazuh/OpenSearch. Enrich alerts with OpenCTI where appropriate. Preserve tenant labels while redacting tokens, cookies, authorization headers, and prompt content. Cross-tenant attempts, OIDC attack patterns, Mojaloop signature failures, privileged containers, and unexpected egress are high-priority detections.

## Reporting a vulnerability

Do not open a public issue containing exploit details or credentials. Contact the repository owner privately, rotate exposed credentials immediately, and include a minimal reproduction with affected tenant boundaries.
