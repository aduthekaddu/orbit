#!/usr/bin/env bash
# Runs one verify-orbit suite the way CI does.
#
#   scripts/qa/ci-e2e.sh core     sign up, sign in, and add a provider connection over HTTP
#   scripts/qa/ci-e2e.sh browse   every mock-provider browser scenario, sandbox off
#   scripts/qa/ci-e2e.sh browse 1/2   the first of two shards of the browse suite. CI runs each shard as its own job.
#   scripts/qa/ci-e2e.sh sandbox  every sandbox scenario, sandbox on, with real Docker
#
# Run it after `npm run build`, with ORBIT_VERIFY_PORT free on 127.0.0.1 (default 3210).
# Set ORBIT_VERIFY_PORT=3230 to use another port. The mock providers pick their own free ports,
# so two runs on one host need only different ORBIT_VERIFY_PORT values, each outside the OS's
# automatic port range. The browse and sandbox suites find their scenarios by name, so a new
# scenario runs in CI without an edit.
# A shard takes every Nth browse scenario in name order, so the shards stay even as the suite grows,
# and the last shard also runs launch-mode.
# Scenarios that need a real provider (`*-real`) are skipped. Every scenario runs even when an
# earlier one fails, and the script exits 1 if any failed.

# start_mock_ollama uses coproc, which needs Bash 4 or later. macOS ships Bash 3.2 as bash and sh.
# This check is plain POSIX sh, so it runs under any of them before the script starts anything.
if [ "${BASH_VERSINFO:-0}" -lt 4 ]; then
  echo "scripts/qa/ci-e2e.sh needs Bash 4 or later. This shell is ${BASH_VERSION:-not Bash}. On macOS, install a newer Bash, for example with brew install bash, and put it first on PATH." >&2
  exit 2
fi
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1

# The arguments are checked before anything starts.
suite=${1:-}
usage() {
  echo "usage: $0 core|browse|sandbox, or $0 browse <shard>/<shards>, for example browse 1/2" >&2
  exit 2
}

shard=1
shards=1
label=$suite
case $suite in
  browse)
    [ $# -le 2 ] || usage
    if [ $# -eq 2 ]; then
      # At most four digits each, so neither number can pass the range Bash arithmetic holds and wrap.
      [[ $2 =~ ^([1-9][0-9]{0,3})/([1-9][0-9]{0,3})$ ]] || usage
      shard=${BASH_REMATCH[1]}
      shards=${BASH_REMATCH[2]}
      ((shard <= shards)) || usage
      label="browse $2"
    fi
    ;;
  core | sandbox) [ $# -eq 1 ] || usage ;;
  *) usage ;;
esac

export ORBIT_VERIFY_PORT="${ORBIT_VERIFY_PORT:-3210}"
# Every server and fixture this suite starts labels its sandbox containers with this owner, so the
# leftover check at the end sees only this suite's containers.
export ORBIT_SANDBOX_OWNER="${ORBIT_SANDBOX_OWNER:-ci-e2e-$(node -p 'crypto.randomUUID()')}"

scenarios_dir=.agents/skills/verify-orbit/scenarios
failures=()

verify() { node .agents/skills/verify-orbit/verify.mjs "$@"; }

# `verify cleanup` deletes the server log, and a launch overwrites it. Copy the logs into the
# evidence folder first, so a failed run still has them.
log_count=0
save_logs() {
  local file
  for file in .verify/server.log .verify/mock.log; do
    [ -f "$file" ] || continue
    log_count=$((log_count + 1))
    mkdir -p .verify/evidence/logs
    cp "$file" ".verify/evidence/logs/$log_count-$(basename "$file")"
  done
}
# The mock binds port 0 and prints `mock-ollama port=<n>` as its first stdout line. The coprocess pipe
# carries that line from this child only, and bash sets MOCK_OLLAMA_PID before any trap can run.
start_mock_ollama() {
  mkdir -p .verify
  coproc MOCK_OLLAMA { exec node scripts/qa/mock-ollama.mjs 2> .verify/mock-ollama.log; }
  local line=""
  if ! read -r -t 10 line <&"${MOCK_OLLAMA[0]:-}" || [[ ! $line =~ ^mock-ollama\ port=([0-9]+)$ ]]; then
    echo "mock ollama did not report a port: ${line:-no line}. Log: .verify/mock-ollama.log" >&2
    return 1
  fi
  export ORBIT_OLLAMA_URL="http://127.0.0.1:${BASH_REMATCH[1]}"
}
stop_mock_ollama() {
  local pid=${MOCK_OLLAMA_PID:-}
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
}

cleanup_server() {
  save_logs
  verify cleanup
  stop_mock_ollama
}

die() {
  failures+=("$*")
  exit 1
}

check() {
  echo "::group::$*"
  if "$@"; then
    echo "::endgroup::"
  else
    echo "::endgroup::"
    echo "::error title=verify-orbit::failed: $*"
    failures+=("$*")
  fi
}

# Byte order, so every machine lists the scenarios in the same order and the shards of one run never overlap or leave a gap.
scenario_names() {
  local file LC_ALL=C
  for file in "$scenarios_dir"/*.mjs; do
    basename "$file" .mjs
  done
}

# Real-provider scenarios, the invalid Docker endpoint (needs its own launch), the launch
# mode check, and the core checks that need no account or no connection stay out of the generic loops.
is_special() {
  case $1 in
    *-real | sandbox-failure | launch-mode | signup-early | connection-add-error) return 0 ;;
    *) return 1 ;;
  esac
}

is_sandbox() {
  case $1 in
    sandbox | sandbox-* | settings-sandbox) return 0 ;;
    *) return 1 ;;
  esac
}

finish() {
  cleanup_server > /dev/null 2>&1 || true
  if ((${#failures[@]} > 0)); then
    echo
    echo "Failed in the $label suite:"
    printf '  %s\n' "${failures[@]}"
    exit 1
  fi
  echo "The $label suite passed."
}
trap finish EXIT

# verify refuses a bad ORBIT_VERIFY_PORT here, before any mock takes a port.
save_logs
verify cleanup || die "verify cleanup"

case $suite in
  core)
    verify launch || die "verify launch"
    verify doctor || die "verify doctor"
    # Its refused signup leaves the instance on its first run, so drive signup still works after it.
    check verify browse signup-early
    check verify drive signup
    check verify drive signin
    check verify browse connection-add-error
    check node scripts/qa/response-headers.mjs
    # The fourth sign-in can hit the rate limit. The Settings drive honors Retry-After.
    check verify drive settings
    ;;
  browse)
    start_mock_ollama || die "mock ollama"
    verify launch --mock || die "verify launch --mock"
    verify doctor || die "verify doctor"
    position=0
    for name in $(scenario_names); do
      is_special "$name" && continue
      is_sandbox "$name" && [ "$name" != settings-sandbox ] && continue
      position=$((position + 1))
      ((position % shards == shard % shards)) || continue
      check verify browse "$name"
    done
    if ((shard == shards)); then check verify browse launch-mode; fi
    ;;
  sandbox)
    ORBIT_SANDBOX=on verify launch --mock || die "launch with the sandbox on"
    verify doctor || die "verify doctor"
    for name in $(scenario_names); do
      is_special "$name" && continue
      is_sandbox "$name" || continue
      check verify browse "$name"
    done
    check node scripts/qa/sandbox-fixture-isolation.mjs
    # The sweep removes a container a run leaked once it is a minute old, before the leftover check
    # below can see it. A removal for this suite's owner in this server's log is that leak;
    # removals of another process's stale containers are ignored.
    if ! scripts/qa/sandbox-sweep-log.sh .verify/server.log; then
      echo "::error title=verify-orbit::the sandbox sweep removed a leftover container during the suite"
      failures+=("the sandbox sweep removed a leftover container")
    fi
    cleanup_server
    ORBIT_SANDBOX=on DOCKER_HOST=tcp://not-the-local-proxy:2375 verify launch --mock || die "launch with an invalid Docker endpoint"
    check verify browse sandbox-failure
    cleanup_server
    check node scripts/qa/sandbox-leftovers.mjs
    ;;
esac
