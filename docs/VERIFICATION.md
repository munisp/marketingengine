# Verification status and limitations

## Verified locally

| Area | Result |
| --- | --- |
| Application lint | Passed |
| TypeScript project check | Passed |
| Application tests | 33 passed across six files: six PostgreSQL application integration tests, five PostgreSQL schema/CRUD/RLS adapter tests, four signed Keycloak/JWKS tests, eight analytics contract tests, seven CSV contract tests, and three workspace-cost contract tests |
| Python analytics/workflow tests | 10 passed |
| Python source compilation | Passed |
| Temporal workflow/schedule imports | Passed |
| Production build | Passed; route-level browser code splitting and bundled `dist/boot.js` enabled |
| PostgreSQL migrations | All five applied to a real PostgreSQL WASM engine |
| PostgreSQL constraints/RLS | 16 checks passed, including runtime grants, 0–100 creative-score boundaries, tenant isolation, shared costs, approval separation, coarse geography, and allocator-only quarantine; 22 tables have RLS enabled |
| PostgreSQL application integration | Passed through the node-postgres wire protocol with a non-superuser, non-`BYPASSRLS` runtime role; covers identity type conversion, atomic onboarding audit, tenant-bound tRPC, nested savepoints, scoped REST ingestion, token usage, published embeds, full demo bootstrap, and analytics |
| Isolated production runtime | Passed with only the copied `dist/` bundle and `package.json`, with no adjacent `node_modules`; health, readiness, application shell, tRPC ping, and full demo bootstrap returned success against PostgreSQL |
| Browser acceptance | All 11 application/login routes rendered against the isolated PostgreSQL runtime; 7-day filtering, CSV download, and mobile navigation passed; no horizontal page overflow, console errors, page exceptions, or HTTP errors |
| Go ledger | Offline module resolution, formatting, module-tidiness comparison, tests, and vet passed with the committed `go.sum` |
| Rust DataFusion query | Formatting, four tests, and strict Clippy passed on Rust 1.88 with the committed `Cargo.lock` |
| Deployment YAML/JSON | Parsed successfully |
| Deployment contracts | 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles checked |
| Credential scan | No embedded PAT/private-key material found in the project scan |
| Production dependency audit | Zero known vulnerabilities; development-only transitive advisories remain tracked by npm |

The isolated runtime and browser checks exercise the real production bundle, HTTP routes, SQL migrations, node-postgres driver, and restricted role. PGlite provides the local PostgreSQL wire-protocol server; these checks do not replace acceptance on the target PostgreSQL server or cluster.

## Not verified in this environment

- Clean-runner GitHub CI execution for the verified application, Python, Go, and Rust suites.
- Target-server PostgreSQL role, migration, function-grant, and forced-RLS acceptance.
- Live Temporal server workflow execution.
- Heavy Flink, Spark, Delta, Ray, and Sedona cluster execution.
- Live APISIX/Keycloak/open-appsec integration.
- Kubernetes server-side apply and vendor chart/operator reconciliation.
- Live Kimi model discovery/structured output and quota degradation.
- Real object-storage upload/read/delete.
- Cross-service tenant isolation across live gateway, Go, Rust, and Python deployments.
- Live Meta, Google Ads, GA4, Stripe, Shopify, CRM, SEO, media, enrichment, and outbound providers.
- Mojaloop scheme-adapter callbacks, PKI, quoting, JWS, settlement, and TigerBeetle reconciliation.

CI is configured to execute application, Python, Go, Rust, PostgreSQL, deployment, and secret-scan checks on a clean runner. A CI configuration is not itself a passing CI result.

## Required production work

1. Provision a PostgreSQL `DATABASE_URL` for the hosted runtime and repeat migration, runtime-grant, transaction, and forced-RLS acceptance with the target server roles.
2. Observe the committed application, Python, Go, and Rust suites passing on clean-runner CI.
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
