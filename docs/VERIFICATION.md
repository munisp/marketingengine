# Verification status and limitations

## Verified locally

| Area | Result |
| --- | --- |
| Application lint | Passed |
| TypeScript project check | Passed |
| Application tests | 62 passed across eleven files: 16 PostgreSQL application integration tests, six advertising-provider contract tests, six SEO/growth-provider contract tests, three media-provider contract tests, three TypeSafe provider contract tests, one deterministic decision-quote test, five PostgreSQL schema/CRUD/RLS adapter tests, four signed Keycloak/JWKS tests, eight analytics contract tests, seven CSV contract tests, and three workspace-cost contract tests |
| Python analytics/workflow tests | 10 passed |
| Python source compilation | Passed |
| Temporal workflow/schedule imports | Passed |
| Production build | Passed; route-level browser code splitting and bundled `dist/boot.js` enabled |
| PostgreSQL migrations | All eight applied to a real PostgreSQL WASM engine |
| PostgreSQL constraints/RLS | 30 checks passed, including runtime grants, growth-workflow constraints, independent review, decision policy/run/quote constraints, cross-tenant isolation, 0–100 creative-score boundaries, shared costs, coarse geography, and allocator-only quarantine; all 32 tables have RLS enabled and forced |
| PostgreSQL application integration | 16 passed through the node-postgres wire protocol with a non-superuser, non-`BYPASSRLS` runtime role; covers identity conversion, onboarding audit, tenant-bound tRPC, nested savepoints, scoped ingestion, published embeds, full demo bootstrap, analytics, SEO/video/outbound governance, provider provenance, single-claim approval execution, seven governed decision workflows, suppression, idempotency, human override, and deterministic quotes |
| TypeSafe decision contracts | Missing credentials produce zero-fetch blocked runs; mocked Choice/Score/Noul responses validate across all seven workflows; unknown choices are rejected; one deliberate request persists resolved model, tokens, latency, calculated cost, and external-call provenance; idempotent sequential reuse, concurrent pre-request claiming, and approval non-execution are verified. No live TypeSafe response was available |
| Advertising provenance regression | A successful Google campaign lookup returning no budget resource records `failed` with `externalCallMade: true`, sends no mutation, preserves the local budget, and persists the same provenance in the audit log |
| Isolated production runtime | Passed with only the copied `dist/` bundle and `package.json`, with no adjacent `node_modules`; health, readiness, application shell, tRPC ping, and full demo bootstrap returned success against PostgreSQL |
| Desktop browser acceptance | All 15 application/login routes rendered against the isolated PostgreSQL runtime; filtering, CSV download, 16 workflow links, provider-read controls, SEO/video/growth archives, and the Jev gateway passed with zero console, page, or HTTP errors |
| Mobile browser acceptance | The same 15 routes at 390×844 passed with navigation, zero horizontal overflow, and zero console/page errors |
| Decision gateway browser acceptance | Seven use-case tabs, shadow-policy display, read-only demo policy controls, local-service zone/hour inputs, synthetic blocked-run provenance, ledger selection, and mobile navigation passed; no provider success was simulated |
| SEO measurement reconciliation | The API and browser both report 51,027 impressions, 1,852 clicks, 50 warehouse conversions, $1,929.60 revenue, $180 cost, $1,749.60 net contribution, and 972.0% ROI for the selected seeded range; the zero-cost project returns `null` ROI |
| Go ledger | Module resolution, formatting, module-tidiness comparison, tests, and vet passed with the committed `go.sum` |
| Rust DataFusion query | Formatting, four tests, and strict Clippy passed on Rust 1.88 with the committed `Cargo.lock` |
| Deployment YAML/JSON | Parsed successfully |
| Deployment contracts | 24 YAML files, five APISIX routes, four application workloads, and 16 vendor profiles checked |
| Credential scan | 275 text/source files scanned in the final tree; zero high-confidence GitHub-token, private-key, or AWS-access-key findings after excluding only the scanner's own private-key signature |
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
- Live TypeSafe/Jev responses, model-alias resolution, tenant calibration, option-order sensitivity, operational savings, and downstream outcome measurement.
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
5. Rehearse every implemented TypeSafe, Search Console, Firecrawl, Kimi, media, enrichment, outbound, Meta, and Google Ads adapter against real credentialed accounts; implement only the remaining catalog-only adapters with the same contract, idempotency, cost-capture, and failure-state discipline. Calibrate Jev per tenant in shadow mode and pin a versioned model before advisory use.
6. Execute the complete deployment acceptance checklist in `DEPLOYMENT.md`.

## Safety invariants for future changes

- Never claim sample data, validate-only actions, catalog entries, or blocked tools as live external success.
- Never auto-retry billed or side-effecting AI calls.
- Never let a Jev recommendation send, publish, clear rights, approve, execute, invent arithmetic, or bypass suppression and workspace policy.
- Never assign shared cost arbitrarily to a campaign, owner, channel, or region.
- Never trust a caller-supplied tenant header without verified identity and authorization.
- Never store creative files in source control, database blobs, or `localStorage`.
- Never weaken RLS, second-person review, tenant foreign keys, or coarse-geo constraints to make a test pass.
