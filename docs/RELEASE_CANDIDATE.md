# Release candidate verification

## Scope

This release candidate preserves the verified application recovery commit `ed30e706d7cef8e882019148de0ab73c7fdee5cb` and adds release documentation; the separately tested workflow correction remains local until workflow-file write permission is available. Remote `main` and the immutable `backup/exact-ed30e70` recovery point are not overwritten.

The clean-runner workflow is exercised through [pull request #2](https://github.com/munisp/marketingengine/pull/2), which targets `backup/exact-ed30e70` and reuses its existing `pull_request` trigger. This path does not merge the pull request, close the recovery issue, delete branches, or alter remote `main`.

## Current local Postiz increment — 2026-12-01

The current `release/clean-runner-graphed-analysis` work adds tenant-owned Postiz Cloud/self-hosted credentials, discovered channels/settings, independently approved one-attempt scheduled publishing, server-side rights-cleared media upload, idempotent callback receipts with separate API reconciliation, staged provider analytics, and three additional read-only REST/MCP tools. Local verification passed 183 application tests across 25 files, 64 PostgreSQL application integration tests, 175 direct PostgreSQL checks across 28 migrations, 108 forced-RLS tables, lint, TypeScript, deployment contracts, and the production build.

Writable Operations and all five Social tabs also passed desktop/mobile production-browser acceptance with synthetic local identity, PGlite, and a fixture credential. Credential saving remained encrypted/action-required and made no provider request. These results do not establish live Postiz account discovery, media acceptance, scheduling, publication, webhook delivery, analytics, target PostgreSQL/storage/identity/scheduler acceptance, or production readiness.

No clean-runner result exists for this Postiz increment yet. The older run below remains evidence only for its recorded head; it must not be attributed to the current final commit.

## Observed clean-runner evidence — 2026-12-01

- **Run:** [46549771119](https://github.com/munisp/marketingengine/actions/runs/46549771119)
- **Tested head:** `2c5d9145e13d951ad56965ee3a702378e5554bfc`
- **Base:** `ed30e706d7cef8e882019148de0ab73c7fdee5cb`
- **Event:** `pull_request`

The same five-pass/one-failure outcome was first observed in [run 46547444217](https://github.com/munisp/marketingengine/actions/runs/46547444217) at `9b851f0fc58722f85480903a66231561a4fb269e` and again in [run 46549248829](https://github.com/munisp/marketingengine/actions/runs/46549248829) at `8c687ed0d8c774c1e66097950a6d5e78f1f82804`. Run 46549542372 was cancelled after its Python and rendered-manifest jobs completed; it is not used as release evidence.

| Job                | Result | Evidence                                                                                                           |
| ------------------ | ------ | ------------------------------------------------------------------------------------------------------------------ |
| Application        | Passed | npm clean install, ESLint, TypeScript, 160 application tests, direct PostgreSQL verification, and production build |
| Python             | Passed | 21 tests, source compilation, Temporal imports, and deployment contracts                                           |
| Go ledger          | Passed | formatting, module tidiness, tests, and vet                                                                        |
| Rust query         | Passed | formatting, locked tests, and strict Clippy                                                                        |
| Secret scan        | Passed | Gitleaks                                                                                                           |
| Rendered manifests | Failed | The workflow's offline kubectl command attempted API-server discovery without a cluster                            |

The failed job used `kubectl apply --dry-run=client --validate=false`. The exact command was reproduced locally and failed with API discovery errors. Kustomize itself rendered successfully. The corrected offline check uses Kustomize plus structural YAML validation and passed locally on **24 rendered Kubernetes documents**. Server-side Kubernetes validation remains a separate production acceptance requirement.

The workflow correction could not be published with the current GitHub integration because workflow-file updates require additional workflow-write permission. The release therefore has **five passing clean-runner jobs and one failed job**, not an all-green CI claim. The remaining release action is to publish the tested workflow correction and observe a new all-green run on the exact final commit.

A future clean-runner pass will not certify target PostgreSQL roles, live Temporal/Kubernetes/gateway/storage, external provider acceptance, payment or message delivery, or real-world customer/revenue uplift. Those remain separate acceptance items in `VERIFICATION.md`.

## Product comparison

The current 44-area Graphed comparison and prioritized roadmap are in `GRAPHED_GAP_ANALYSIS.md`. Full live Graphed parity is not claimed.
