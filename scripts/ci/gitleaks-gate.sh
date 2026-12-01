#!/usr/bin/env bash
# Scans git history for secrets with gitleaks.
#
#   scripts/ci/gitleaks-gate.sh head   pull requests and pushes: scan the history reachable from the checked-out
#                                      commit, plus each merge's diff against each parent. A fixture on another
#                                      branch does not fail this change.
#   scripts/ci/gitleaks-gate.sh all    weekly and manual runs: scan every ref, because a key pushed to any
#                                      branch is already exposed.
#
# Needs Docker. GITLEAKS_SOURCE names the repository to scan, default this checkout.
set -euo pipefail

image=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
source=${GITLEAKS_SOURCE:-$(cd "$(dirname "$0")/../.." && pwd)}

# A nonempty --log-opts replaces everything gitleaks passes to `git log -p -U0` after -U0, which by
# default is `--full-history --all --diff-filter=tuxdb`.
case "${1:-}" in
  head) log_opts=(--log-opts="--full-history --diff-merges=separate --diff-filter=tuxdb HEAD") ;;
  all) log_opts=() ;;
  *) echo "usage: $0 <head|all>" >&2; exit 2 ;;
esac

docker run --rm --volume "$source:/repo:ro" "$image" \
  detect --source /repo --config /repo/.gitleaks.toml --redact --no-banner --verbose ${log_opts[@]+"${log_opts[@]}"}
