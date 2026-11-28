#!/usr/bin/env python3
"""Static contracts for deployment files; does not claim cluster execution."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import yaml

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"


def documents(path: Path) -> list[dict]:
    return [item for item in yaml.safe_load_all(path.read_text()) if item]


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


yaml_files = sorted(DEPLOY.rglob("*.yaml"))
for path in yaml_files:
    require(any(doc is not None for doc in yaml.safe_load_all(path.read_text())), f"Empty YAML: {path}")

schema = json.loads((DEPLOY / "events/marketing-facts-v1.schema.json").read_text())
jsonschema.Draft202012Validator.check_schema(schema)
realm = json.loads((DEPLOY / "keycloak/marketing-realm.json").read_text())
require(realm["sslRequired"] == "external", "Keycloak must require TLS outside localhost")
require(not realm["registrationAllowed"], "Public realm registration must be disabled")

adc = documents(DEPLOY / "apisix/adc.yaml")[0]
routes = {route["id"]: route for route in adc["routes"]}
require({"marketing-web", "marketing-ledger", "marketing-mojaloop", "marketing-query"} <= routes.keys(), "Missing gateway routes")
for route_id in ("marketing-web", "marketing-ledger", "marketing-mojaloop", "marketing-query"):
    oidc = routes[route_id]["plugins"]["openid-connect"]
    require(oidc["ssl_verify"] is True, f"OIDC TLS verification disabled: {route_id}")
    require(oidc["accept_unsupported_alg"] is False, f"Unsupported JWT algorithms accepted: {route_id}")
    require(oidc["client_secret"] == "$ENV://OIDC_CLIENT_SECRET", f"Literal OIDC secret: {route_id}")
    require(oidc["claim_validator"]["audience"]["match_with_client_id"] is True, f"Audience not enforced: {route_id}")
    require(oidc["upstream_headers"] == [{"header": "X-Workspace-ID", "path": ["workspace_id"]}], f"Workspace claim not verified: {route_id}")
for route_id in ("marketing-ledger", "marketing-mojaloop", "marketing-query"):
    require(routes[route_id]["plugins"]["openid-connect"]["bearer_only"] is True, f"Service route allows browser flow: {route_id}")

application = documents(DEPLOY / "kubernetes/application.yaml")
deployments = [item for item in application if item.get("kind") == "Deployment"]
require({item["metadata"]["name"] for item in deployments} == {
    "marketing-web", "marketing-ledger", "marketing-query", "marketing-temporal-worker"
}, "Unexpected application workloads")
for deployment in deployments:
    pod = deployment["spec"]["template"]["spec"]
    require(pod["automountServiceAccountToken"] is False, f"Service token mounted: {deployment['metadata']['name']}")
    require(pod["securityContext"]["runAsNonRoot"] is True, f"Root workload: {deployment['metadata']['name']}")
    for container in pod["containers"]:
        security = container["securityContext"]
        require(security["allowPrivilegeEscalation"] is False, "Privilege escalation enabled")
        require(security["readOnlyRootFilesystem"] is True, "Writable root filesystem")
        require(security["capabilities"]["drop"] == ["ALL"], "Linux capabilities not dropped")
        require(container["resources"]["requests"] and container["resources"]["limits"], "Resource budgets missing")

network = documents(DEPLOY / "kubernetes/network-policies.yaml")
require(any(item["metadata"]["name"] == "default-deny" and set(item["spec"]["policyTypes"]) == {"Ingress", "Egress"} for item in network), "Default-deny policy missing")

components = documents(DEPLOY / "dapr/components.yaml")
require({item["spec"]["type"] for item in components} == {"pubsub.kafka", "state.redis"}, "Dapr Kafka/Redis components missing")
for component in components:
    require(component["spec"].get("scopes"), f"Unscoped Dapr component: {component['metadata']['name']}")

required_vendors = {
    "clickhouse", "fluvio", "kafka", "keycloak", "kubecost", "lakehouse",
    "mojaloop", "openappsec-apisix", "opencti", "opensearch", "postgresql",
    "redis", "security-operations", "temporal", "tigerbeetle", "wazuh",
}
actual_vendors = {path.name.removesuffix("-values.yaml") for path in (DEPLOY / "vendors").glob("*-values.yaml")}
require(required_vendors <= actual_vendors, f"Missing vendor configurations: {sorted(required_vendors - actual_vendors)}")

clickhouse = (DEPLOY / "clickhouse/001_analytics.sql").read_text()
require(clickhouse.count("ReplacingMergeTree(updated_at)") >= 2, "ClickHouse deduplication engines missing")
for migration in (DEPLOY / "postgres/migrations").glob("*.sql"):
    require("BEGIN;" in migration.read_text() and "COMMIT;" in migration.read_text(), f"Non-transactional migration: {migration}")

kustomization = documents(DEPLOY / "kubernetes/kustomization.yaml")[0]
for resource in kustomization["resources"]:
    require((DEPLOY / "kubernetes" / resource).resolve().exists(), f"Missing kustomize resource: {resource}")

for path in DEPLOY.rglob("*"):
    if path.is_file() and path.suffix in {".yaml", ".json", ".sql"}:
        content = path.read_text()
        require("github_pat_" not in content and "-----BEGIN PRIVATE KEY-----" not in content, f"Credential material found: {path}")

print(f"Deployment verification passed: {len(yaml_files)} YAML files, {len(routes)} APISIX routes, {len(deployments)} workloads, {len(required_vendors)} vendor profiles")
