#!/usr/bin/env bash
# Installs the Marketing Engine sign-in theme into the shared dev Keycloak and selects it for realm "marketing" only.
#   bash deploy/keycloak-theme/install.sh            (context defaults to kind-newwave-dev)
# Keycloak caches a theme in memory by name until it restarts, and restarting is not an option (the themes folder is an
# emptyDir shared with other apps' themes). So every install uses a new name, marketing-engine-v<VERSION>:
# bump VERSION on every change. Older marketing-engine-v* copies are removed once the realm points at the new one.
# The themes folder is wiped when Keycloak restarts: run this again afterwards.
set -euo pipefail
CTX="${KUBE_CONTEXT:-kind-newwave-dev}"; NS=keycloak; POD=keycloak-0; HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="marketing-engine-v$(tr -d '[:space:]' < "$HERE/VERSION")"
kc() { kubectl --context "$CTX" -n "$NS" "$@"; }
COPYFILE_DISABLE=1 tar --no-xattrs -C "$HERE" -cf - marketing-engine | kc exec -i "$POD" -c keycloak -- bash -c "
set -e; cd /opt/bitnami/keycloak/themes
if [ -d $NAME ]; then echo '$NAME is already installed and Keycloak may have cached it: bump VERSION first.' >&2; exit 1; fi
mkdir $NAME.tmp && tar -xf - -C $NAME.tmp --strip-components=1 && mv $NAME.tmp $NAME && echo \"installed $NAME (\$(find $NAME -type f | wc -l) files)\""
# --no-merge sends ONLY the theme fields. A plain `kcadm update -s` reads the realm back (secrets come back
# masked as **********) and writes all of it, which replaced the SMTP password with the mask on 2026-12-04.
# Keep comments out of the quoted command below: a double quote in it ends the command early.
kc exec "$POD" -c keycloak -- bash -c "
set -e; KC=/opt/bitnami/keycloak/bin/kcadm.sh; C='--config /tmp/kcadm.config'
\$KC config credentials \$C --server http://localhost:8080 --realm master --user \"\$KC_BOOTSTRAP_ADMIN_USERNAME\" --password \"\$(cat \"\$KC_BOOTSTRAP_ADMIN_PASSWORD_FILE\")\" >/dev/null
\$KC update realms/marketing \$C --no-merge -s loginTheme=$NAME -s emailTheme=$NAME
\$KC get realms/marketing \$C --fields loginTheme,emailTheme
cd /opt/bitnami/keycloak/themes && for old in marketing-engine marketing-engine-v*; do [ -d \"\$old\" ] && [ \"\$old\" != $NAME ] && rm -rf \"\$old\" && echo \"removed old \$old\"; done; true"
