#!/usr/bin/env bash
# Scans git history for secrets with gitleaks.
#
#   scripts/ci/gitleaks-gate.sh <base-sha> <head-sha>   pull requests: scan only the commits between the two, so a
#                                                       secret on another branch cannot fail this pull request
#   scripts/ci/gitleaks-gate.sh                         pushes and schedules: scan the history of every fetched ref
#
# A pull request scan also reads what each merge commit changed against the merge of its parents (git log --remerge-diff,
# git 2.36 or newer, which the pinned image has), so a secret typed only into a conflict resolution is seen, and what
# main brought in through the merge is not scanned again.
#
# Needs Docker and a checkout with the full history.
set -euo pipefail
cd "$(dirname "$0")/../.." || exit 1

image=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f

range=()
runtime=()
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
  # gitleaks also passes a range with no commits, so an empty one must fail here.
  if [ -z "$(git rev-list --max-count=1 "$1..$2")" ]; then
    echo "::error title=gitleaks::the range $1..$2 holds no commits to scan" >&2
    exit 2
  fi
  range=(--log-opts "--remerge-diff $1..$2")
  # --remerge-diff writes temporary objects. Without a writable object directory git fails, and gitleaks then reports
  # no leaks and exits 0. The checkout stays read-only: new objects go to a tmpfs, the checkout's are read as alternates.
  runtime=(--tmpfs /tmp/git-objects --env GIT_OBJECT_DIRECTORY=/tmp/git-objects --env GIT_ALTERNATE_OBJECT_DIRECTORIES=/repo/.git/objects)
fi

docker run --rm --volume "$PWD:/repo:ro" ${runtime[@]+"${runtime[@]}"} "$image" \
  detect --source /repo --config /repo/.gitleaks.toml --redact --no-banner --verbose ${range[@]+"${range[@]}"}
