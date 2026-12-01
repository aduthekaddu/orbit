#!/usr/bin/env bash
# Scans git history for secrets with gitleaks.
#
#   scripts/ci/gitleaks-gate.sh head   pull requests and pushes: scan the history reachable from the checked-out
#                                      commit, plus each merge's diff against each parent. A fixture on another
#                                      branch does not fail this change.
#   scripts/ci/gitleaks-gate.sh all    weekly and manual runs: scan every ref and each merge's diff against each
#                                      parent, because a key pushed to any branch is already exposed.
#
# Needs Docker. GITLEAKS_SOURCE names the repository to scan, default this checkout.
set -euo pipefail

image=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
source=${GITLEAKS_SOURCE:-$(cd "$(dirname "$0")/../.." && pwd)}

# A nonempty --log-opts replaces everything gitleaks passes to `git log -p -U0` after -U0, which by
# default is `--full-history --all --diff-filter=tuxdb`. The default shows no merge diffs, so a key that
# only a conflict resolution adds is missed; --diff-merges=separate shows each merge against each parent.
# --diff-filter=uxdb leaves out unmerged, unknown, deleted, and broken files, but keeps type changes, so a
# symlink that becomes a regular file is scanned. The trailing `--` ends the revision list, so a file named
# HEAD cannot make git treat the revision as ambiguous.
case "${1:-}" in
  head) log_opts="--full-history --diff-merges=separate --diff-filter=uxdb HEAD --" ;;
  all) log_opts="--full-history --diff-merges=separate --diff-filter=uxdb --all --" ;;
  *) echo "usage: $0 <head|all>" >&2; exit 2 ;;
esac

log=$(mktemp)
plain=$(mktemp)
trap 'rm -f "$log" "$plain"' EXIT

status=0
docker run --rm --volume "$source:/repo:ro" "$image" \
  detect --source /repo --config /repo/.gitleaks.toml --redact --no-banner --verbose --log-opts="$log_opts" \
  2>&1 | tee "$log" || status=${PIPESTATUS[0]}
[ "$status" -eq 0 ] || exit "$status"

# gitleaks v8.30.1 exits 0 when `git log` fails. It logs each line git wrote to stderr as
# `ERR [git] <line>` (sources/git.go listenForStdErr), then `ERR error="stderr is not empty"`, ignores that
# error (detect/detect.go DetectSource), and prints `INF 0 commits scanned.` and `INF no leaks found`.
# Treat a git error, or any count of scanned commits other than a positive one, as a failed scan.
esc=$(printf '\033')
sed "s/${esc}\[[0-9;]*m//g" "$log" >"$plain"
if grep -Eq '(^|[[:space:]])ERR[[:space:]]+\[git\]|failed to scan Git repository' "$plain"; then
  echo "gitleaks-gate: git failed while gitleaks read the history, so the scan is incomplete." >&2
  exit 1
fi
if ! grep -Eq '(^|[[:space:]])INF[[:space:]]+[1-9][0-9]*[[:space:]]+commits scanned\.[[:space:]]*$' "$plain"; then
  echo "gitleaks-gate: gitleaks did not report a positive count of scanned commits, so nothing was checked." >&2
  exit 1
fi
