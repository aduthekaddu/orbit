#!/usr/bin/env bash
# Scans git history for secrets with gitleaks.
#
#   scripts/ci/gitleaks-gate.sh <base-sha> <head-sha>   pull requests: scan only the commits between the two, so a
#                                                       secret on another branch cannot fail this pull request
#   scripts/ci/gitleaks-gate.sh                         pushes and schedules: scan the history of every fetched ref
#
# Needs Docker and a checkout with the full history.
set -euo pipefail
cd "$(dirname "$0")/../.." || exit 1

image=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f

range=()
if [ "$#" -ne 0 ]; then
  if [ "$#" -ne 2 ] || ! [[ $1 =~ ^[0-9a-f]{40}$ && $2 =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error title=gitleaks::expects a base and a head commit hash, or nothing" >&2
    exit 2
  fi
  # gitleaks counts a range it cannot read as zero commits and passes, so a commit the checkout lacks must fail here.
  for sha in "$1" "$2"; do
    if ! git cat-file -e "$sha^{commit}" 2> /dev/null; then
      echo "::error title=gitleaks::commit $sha is not in the checkout" >&2
      exit 2
    fi
  done
  range=(--log-opts "$1..$2")
fi

docker run --rm --volume "$PWD:/repo:ro" "$image" \
  detect --source /repo --config /repo/.gitleaks.toml --redact --no-banner --verbose ${range[@]+"${range[@]}"}
