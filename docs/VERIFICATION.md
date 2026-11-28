# Verification status and limitations

## Verified locally

| Area | Result |
| --- | --- |
| Application lint | Passed |
| TypeScript project check | Passed |
| Application tests | 27 passed, including signed Keycloak/JWKS and five PostgreSQL schema/CRUD/RLS adapter tests |
| Python analytics/workflow tests | 10 passed |
| Python source compilation | Passed |
| Temporal workflow/schedule imports | Passed |
| Production build | Passed; route-level browser code splitting enabled |
| PostgreSQL migrations | All three applied to a real PostgreSQL WASM engine |
| PostgreSQL constraints/RLS | 12 checks passed; 22 tables with RLS enabled |
| Production PostgreSQL adapter | All 22 table/column mappings, CRUD, upsert, shared-cost, tenant-isolation, and allocator-quarantine tests passed against real migrations |
| Go ledger | Module resolution, formatting, tests, and vet passed; `go.sum` generated |
| Rust DataFusion query | Formatting, four tests, and strict Clippy passed on Rust 1.88; `Cargo.lock` generated |
| Deployment YAML/JSON | Parsed successfully |
| Deployment contracts | Gateway claims, workload security, Dapr scopes, vendor coverage, migrations checked |
| Credential scan | No embedded PAT/private-key material found in the project scan |
| Production dependency audit | Zero known vulnerabilities; development-only transitive advisories remain tracked by npm |

## Not verified in this environment

- Clean-runner GitHub CI execution for the verified Go and Rust suites.
- Live Temporal server workflow execution.
- Heavy Flink, Spark, Delta, Ray, and Sedona cluster execution.
- Live APISIX/Keycloak/open-appsec integration.
- Kubernetes server-side apply and vendor chart/operator reconciliation.
- Live Kimi model discovery/structured output and quota degradation.
- Real object-storage upload/read/delete.
- Full token-ingestion runtime and cross-service tenant-isolation suite.
- Live Meta, Google Ads, GA4, Stripe, Shopify, CRM, SEO, media, enrichment, and outbound providers.
- Mojaloop scheme-adapter callbacks, PKI, quoting, JWS, and settlement.

CI is configured to execute application, Python, Go, Rust, PostgreSQL, deployment, and secret-scan checks on a clean runner. A CI configuration is not itself a passing CI result.

## Required production work

1. Wire each production PostgreSQL caller through `withPostgresTenant`, preserve the hosted MySQL preview separately, and repeat RLS tests with the target server roles.
2. Observe the committed Go `go.sum` and Rust `Cargo.lock` suites passing on clean-runner CI.
3. Reconcile every vendor profile with a pinned official chart/operator version and run server-side validation.
4. Implement any dedicated Graphed modules still marked catalog-only in `TRACEABILITY.md`.
5. Build real credential adapters one provider at a time with contract tests, idempotency, cost capture, and explicit failure states.
6. Execute the complete deployment acceptance checklist in `DEPLOYMENT.md`.

## Safety invariants for future changes

- Never claim sample data, validate-only actions, catalog entries, or blocked tools as live external success.
- Never auto-retry billed or side-effecting AI calls.
- Never assign shared cost arbitrarily to a campaign, owner, channel, or region.
- Never trust a caller-supplied tenant header without verified identity and authorization.
- Never store creative files in source control, database blobs, or `localStorage`.
- Never weaken RLS, second-person review, tenant foreign keys, or coarse-geo constraints to make a test pass.
