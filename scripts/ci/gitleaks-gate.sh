#!/usr/bin/env bash
# Scans git history for secrets with gitleaks.
#
# Needs Docker.
set -euo pipefail
cd "$(dirname "$0")/../.." || exit 1

image=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f

docker run --rm --volume "$PWD:/repo:ro" "$image" \
  detect --source /repo --config /repo/.gitleaks.toml --redact --no-banner --verbose
