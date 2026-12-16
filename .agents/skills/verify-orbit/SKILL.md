---
name: verify-orbit
description: Drive Orbit, the local Next.js chat app, on a configurable loopback port and record proof. Use for /verify-orbit, to prove signup, sign-in, settings, or chat, to prove a click or layout in Chrome, or when a change needs a scripted user-path check.
---

# Verify Orbit

Orbit is a web app. The `drive` commands send the same HTTP requests the pages send. The `browse` command drives Chrome through Playwright. A passing HTTP check is not a click in Chrome, so prove a click or a layout with `browse`.

The database path is `process.cwd()/data/orbit.db`. Launch uses a sandbox cwd so a run does not open the repo `data/` directory.

`browse`, `drive dream`, and `drive public` use `/usr/bin/google-chrome` when it exists, as on CI. Otherwise they use Playwright's full Chromium with `channel: "chromium"`. Both run in new headless mode. Browser versions can differ.

If you don't have `/usr/bin/google-chrome`, run `npx playwright install chromium` first. The headless shell alone can't run these commands.

verify.mjs runs on Linux and macOS. It asks the OS about processes and sockets only through `process-lookup.mjs`: `/proc` on Linux, and `ps`, `lsof` and `sysctl` on macOS. `ORBIT_PROCESS_LOOKUP=ps` runs the macOS lookups on Linux, and `proc` forces `/proc`. On Linux that works only with the harness tests' stub app, because Linux lsof lists nothing for Next.js's `next-server (v…` process. Keep one value for every command against one `.verify` folder, because a start time recorded by one lookup does not match the other. See [ADR 0007](../../../docs/adr/0007-verify-orbit-on-macos.md).

Launch reads `ORBIT_VERIFY_PORT`, a whole number from 1 to 65535 outside the range the OS hands out for port 0 (`net.ipv4.ip_local_port_range` on Linux, `net.inet.ip.portrange.first` to `.last` on macOS), default `3210`, and sets auth to trust `127.0.0.1` and `localhost` on that port. One server at a time. If something else owns the selected port, launch stops and names that process. It does not kill it.

Run the commands from the repo root. To use another port, export it for the whole session.

```sh
export ORBIT_VERIFY_PORT=3230
```

Keep the same value for `launch`, `doctor`, `drive`, and `browse`. `cleanup` stops the recorded server on the port it was launched with. Run `cleanup` before changing the port.

## Launch

Done when the command prints `ready` and `signupOpen=yes` on an empty sandbox.

1. Run `npm run build` if `.next` is missing. `npm start` serves that build.
2. Run `node .agents/skills/verify-orbit/verify.mjs launch`.
3. The command symlinks the build into `.verify/sandbox`, creates an empty `.verify/sandbox/data`, and starts `npm start -- -p <port> -H 127.0.0.1` with that cwd and the selected port.
4. Ready means the server that launch started owns the listening socket and its `GET /api/setup` returns JSON with a boolean `signupOpen`. If two checkouts start on the same port, only the one whose server binds the port can report ready.

The server labels its sandbox containers with an owner: `ORBIT_SANDBOX_OWNER` if set, else a new `verify-<uuid>`. Launch records it as `sandboxOwner` in `.verify/server.json`, and `browse` hands it to the scenario and its fixture processes, so a scenario watches only this server's containers. Another Orbit process on the same Docker host cannot fail it. Two `browse` runs against one server share its owner, because the server makes the containers, so run one `browse` at a time per server.

A second launch in the same checkout waits for the first to finish starting the server. It reuses the sandbox server when the requested port, sandbox mode and any `ORBIT_SANDBOX_OWNER` match its recorded ones. A mismatch or unknown recorded mode exits with a cleanup instruction and leaves the server and data in place. Run `cleanup`, then launch with the intended `ORBIT_VERIFY_PORT` and `ORBIT_SANDBOX` values.

`launch --mock` also starts `scripts/qa/mock-provider.mjs` before the server, passes the server `ORBIT_ANTHROPIC_BASE_URL=http://127.0.0.1:<mock port>/v1`, then signs in as `verify@orbit.local`, adds a connection to the mock with `POST /api/connections`, and makes `mock-genui` at `low` the default model with `PUT /api/preferences/model`. The mock binds a free port that the OS picks and prints it on its first stdout line. Launch reads that line from the mock's own pipe and then writes `.verify/mock.json` once, with the pid, its start time, and the port. Every later command trusts the record only while that pid still has that start time. Two checkouts on one host share no mock port. Give each its own `ORBIT_VERIFY_PORT`. Done when it also prints `mock ready` and `connection kind=openai-compatible model=mock-genui keySet=yes`. A second launch reuses that connection. A browse scenario that needs the mock URL reads `mockUrl` from its context. With no mock running, that read fails the scenario and names `launch --mock`. That account blocks `drive signup` and `drive chat` on the same sandbox.

## Doctor

Run `node .agents/skills/verify-orbit/verify.mjs doctor` before a drive when anything looks wrong.

Done when it prints `doctor ok`. That means the recorded pid is alive with its recorded start time and group, its cwd is `.verify/sandbox`, a process in its process group is listening on `127.0.0.1` at the selected port, and `GET /api/setup` returns `signupOpen`.

## Drive

The helper is the harness. Prefer the commands below over ad hoc curls. Page checks look for the visible label text `Create account`, `Sign in`, and `Ask anything`.

- Signup. `node .agents/skills/verify-orbit/verify.mjs drive signup`
- Sign in. `node .agents/skills/verify-orbit/verify.mjs drive signin`
- Settings. `node .agents/skills/verify-orbit/verify.mjs drive settings`
- Chat. `node .agents/skills/verify-orbit/verify.mjs drive chat`
- Dreaming. `node .agents/skills/verify-orbit/verify.mjs drive dream`
- Public URL. `node .agents/skills/verify-orbit/verify.mjs drive public`. Launch with `ORBIT_PUBLIC_URL` set. See `features/public.md`.
- Browser. `node .agents/skills/verify-orbit/verify.mjs browse <scenario>`. See `features/browse.md` and the [feature map](features/README.md). Sandbox recipes are in [Code sandbox](features/sandbox.md). The model picker recipe, with its real Anthropic run, is in [Model picker](features/model-picker.md).

Feature recipes live in `features/`. Read `features/README.md` first. Drive one feature from that map. A proof that uses a different entry point does not cover the ones you skipped.

`drive chat` runs `scripts/smoke.ts` with cwd `.verify/sandbox` and `ORBIT_QA_ORIGIN` set to the sandbox origin. Run on its own, smoke calls `http://127.0.0.1:3210`. It needs `ORBIT_BASE_URL` and `ORBIT_API_KEY` in the environment, and reads `ORBIT_MODEL` when set (default `deepseek-v4.1-flash`). Smoke adds a connection from them, or reuses one with that base URL, and makes that model the default. The helper redacts those values in its output. If they are missing, the command fails before any provider call.

## Seed a member for the accounts scenario

Run `node .agents/skills/verify-orbit/verify.mjs seed-member` after `launch --mock`. The command verifies the sandbox server and admin before it inserts the synthetic member into the sandbox database. It is safe to run twice. See [Account isolation](features/accounts.md).

## Evidence

Each drive writes `.verify/evidence/<feature>/summary.txt`. Each browse run writes `.verify/evidence/<scenario>/summary.txt` with its `PASS` and `FAIL` lines, plus one PNG per screenshot. Signup records the statuses, the redirect, the chat list count, and the `user` and `chats` row counts. Signin records the statuses and the redirect location. Settings records each connection request's status and the key-leak checks. Chat records the smoke exit code and the redacted log. No file records cookies or key values.

A proof shows the request and the state after it. For signup, that is the page text, the signup status, the redirect to a draft at `/c/<id>?new`, the provider form on that draft, `GET /api/chats` with no chats, a logged-out 401, 1 `user` row and 0 `chats` rows, and a second signup status 403. A final screen with no prior action is not proof.

The settings drive uses the fake key `test-key-not-real` against the mock provider, because adding a connection lists its models first. It starts the mock when none runs. It checks that no response has an `apiKey` field or that key, and that `orbit.db` and its WAL file do not hold it.

## Cleanup

Run `node .agents/skills/verify-orbit/verify.mjs cleanup`.

Done when the sandbox pid is gone, the mock provider is gone, `.verify/sandbox` is gone, and `.verify/evidence/` is still there. Cleanup signals the process groups started by launch. It does not kill by process name. It signals the server's group only while the recorded pid runs with its recorded start time and group and `.verify/sandbox` as its cwd, or after that pid exited while a listener recorded at launch (same pid, start time and group, cwd `.verify/sandbox`) still holds the recorded port. If the recorded pid is not the sandbox server, a process it did not record holds the port, or a lookup fails or cannot tell, cleanup refuses to kill it and keeps the sandbox. A `server.json` from an older verify.mjs has no start time, so stop that server yourself.

Run cleanup after a failed drive too, so the port is free. Then confirm the evidence file is still on disk.

## Helpers

`node .agents/skills/verify-orbit/verify.mjs` with one of `launch [--mock]`, `doctor`, `seed-member`, `cleanup`, `drive` plus `signup`, `signin`, `settings`, `chat`, `dream`, or `public`, or `browse` plus a scenario name.

The script is the only helper. Browse scenarios live in `scenarios/`. Feature files name these commands and the visible result.
