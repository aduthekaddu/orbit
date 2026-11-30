Doc ID: orbit/adr-0007
Status: Proposed

# 0007. Run verify-orbit natively on macOS behind one process-lookup module

## Context and problem

`AGENTS.md` asks for a live verify-orbit check for every behavior change. `.agents/skills/verify-orbit/verify.mjs` decides which processes it started, and which it may signal, from facts about processes and sockets: a process's start time, working directory, command line and process group, the process that listens on a port, and the range of ports the OS hands out for port 0. It read every one of these from Linux `/proc`.

macOS has no `/proc`. On a Mac, `launch` could not see the start time of the server it had just started, so it reported `server pid … exited before it was ready` ([#257](https://github.com/aduthekaddu/orbit/issues/257)). The same commands reached `ready` when the lookups used macOS `ps` and `lsof`. The owner works on a Mac. CI runs only on Ubuntu ([ADR 0003](0003-ci-on-github-hosted-runners.md)).

`scripts/qa/ci-e2e.sh` uses `coproc`, which Bash 4 added. macOS ships Bash 3.2 as `bash` and `sh`, so two of its shell fixtures in `src/lib/qa-harness.test.ts` failed there.

## Decision

Support macOS natively.

`.agents/skills/verify-orbit/process-lookup.mjs` holds every operating-system lookup verify-orbit makes, in two implementations with one interface: `startTime`, `group`, `cwd`, `hasArgument`, `listeners`, `automaticPortRange` and `processes`.

- `proc` reads `/proc`, as before.
- `ps` runs `ps`, `lsof` and `sysctl`.

Linux uses `proc` and every other platform uses `ps`. `ORBIT_PROCESS_LOOKUP=proc` or `ps` picks one by hand. Linux has `ps`, `lsof` and `sysctl` too, so tests and CI run the macOS implementation on Linux. The `ps` implementation uses only options and fields that the macOS man pages and Linux procps and lsof both define:

- `ps -o stat=,pgid=,lstart= -p <pid>`. `stat` is the state, and a leading `Z` marks a zombie. `pgid` is the process group. `lstart` is the start time to the second. It is run with `LC_ALL=C` and compared as text, never parsed, so its exact layout does not matter.
- `ps -ww -o command= -p <pid>` is the full argument list. ps joins the arguments with spaces, so an argument matches only between spaces or at either end.
- `lsof -a -w -p <pid> -d cwd -Fn` is the working directory. `-a` joins the selections. Without it lsof lists every process.
- `lsof -w -nP -iTCP@127.0.0.1:<port> -sTCP:LISTEN -Fp` lists the processes listening on 127.0.0.1 at the port, as `/proc/net/tcp` did.
- `sysctl -n net.inet.ip.portrange.first net.inet.ip.portrange.last` is the macOS port range, with `net.ipv4.ip_local_port_range` as the Linux name.

ps and lsof exit 1 when nothing matches, and the lookup reads that as no answer. Any other failure, such as a missing program, stops the command with an error.

Launch, doctor and cleanup share one ownership rule. `server.json` names this checkout's server only while the recorded pid runs and its cwd is `.verify/sandbox`. The server serves the port only while a listener on it is in the recorded pid's process group. Cleanup signals that group only when the server is ours, or when the recorded pid has exited and a listener on the recorded port is still in its group. A process group keeps its id while any member runs, so no other process can hold that id then. A lookup that cannot answer gives no cwd or no group, so the rule says no and nothing gets signalled. The mock rule is unchanged: `mock.json` names the mock only while its pid has the recorded start time.

`scripts/qa/ci-e2e.sh` keeps `coproc` and needs Bash 4 or later first on `PATH`. Its first lines are plain POSIX sh. Under an older Bash or another shell, they print `needs Bash 4 or later` and exit 2 before anything starts. `CONTRIBUTING.md` states the requirement.

`src/lib/qa-harness.test.ts` uses the same module for its own process lookups and cleanup.

## Alternatives and why rejected

- Declare Linux the only supported host and fail early elsewhere. Rejected because the owner verifies on a Mac, and #257 showed that `ps` and `lsof` reach readiness there.
- Replace `coproc` with a named pipe and a background job. Rejected for now. No Bash 3.2 was available on the Linux host that built this change, so the replacement could not be tested where it matters. A Bash 4 that comes first on `PATH` is one install on a Mac.

## Consequences

- verify-orbit and the harness tests run on macOS with the system `ps`, `lsof` and `sysctl`. No extra tool is needed except a newer Bash for `scripts/qa/ci-e2e.sh`.
- CI cannot run a real Mac. The macOS lookups run on Linux in CI, which proves the commands, flags and parsing, but not macOS's own output. The owner owes one real Mac run of `launch --mock`, `doctor`, a drive and `cleanup`.
- On Linux, lsof 4.95 (Ubuntu 24.04, as on CI) lists nothing for a process whose command name holds an unclosed `(`. Next.js names its server process `next-server (v16.4.6)`, which the kernel cuts to `next-server (v1`. So `ORBIT_PROCESS_LOOKUP=ps` on Linux cannot see a real Orbit server's listener, and `launch` times out. The harness tests use a stub app with a plain name, so CI still runs every `ps` lookup. macOS lsof reads process names through libproc instead of parsing `/proc`, and #257 reports `ready` on a Mac with `ps` and `lsof`.
- On macOS, `launch` now refuses an `ORBIT_VERIFY_PORT` inside the automatic port range, as it already did on Linux.
- A start time from one lookup does not match the other. Use the same `ORBIT_PROCESS_LOOKUP` for every command against one `.verify` folder. A mismatch makes cleanup drop the mock record and leave that mock running. It never signals a process it cannot match.
- `lstart` counts whole seconds. A process that got the same pid within the same second as the recorded one would match. Linux `/proc` counts clock ticks, so it narrows that window further.

## Evidence

- [#257](https://github.com/aduthekaddu/orbit/issues/257) and its comment about Bash 3.2.
- `src/lib/qa-harness.test.ts` runs launch, doctor and cleanup with `/proc` hidden and `ORBIT_PROCESS_LOOKUP=ps`, plus a held port and stale records that name a foreign process. `src/lib/verify-process-lookup.test.ts` checks that both lookups give the same answers about one live process on Linux.
