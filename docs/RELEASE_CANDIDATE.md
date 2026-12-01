# Release candidate verification

## Scope

This release candidate preserves the verified application recovery commit `ed30e706d7cef8e882019148de0ab73c7fdee5cb` and adds release documentation only. Remote `main` and the immutable `backup/exact-ed30e70` recovery point are not overwritten.

The clean-runner workflow is exercised through a pull request targeting `backup/exact-ed30e70`, whose workflow already contains the `pull_request` trigger. This avoids requiring workflow-file write permission and does not treat CI configuration as a passing result.

## Evidence to record

The final release documentation must record the actual pull-request run URL/ID, tested commit SHA, and the application, Python, Go, Rust, rendered-manifest, and secret-scan job outcomes. Any failure must be fixed and followed by a new observed run on the final commit.

A clean-runner pass does not certify target PostgreSQL roles, live Temporal/Kubernetes/gateway/storage, external provider acceptance, payment or message delivery, or real-world customer/revenue uplift. Those remain separate acceptance items in `VERIFICATION.md`.

## Product comparison

The current Graphed comparison and prioritized roadmap are in `GRAPHED_GAP_ANALYSIS.md`. Full live Graphed parity is not claimed.
