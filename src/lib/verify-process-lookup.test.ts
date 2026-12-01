import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { lookupName, processLookup, type LookupName } from "../../.agents/skills/verify-orbit/process-lookup.mjs";
import { eventually } from "./eventually.mjs";

// The ps lookup is the one macOS uses. Linux runs it next to /proc, so both answer about the same process.
const names: LookupName[] = process.platform === "linux" ? ["proc", "ps"] : ["ps"];
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "orbit-lookup-")));
const marker = path.join(dir, "listener.mjs");
fs.writeFileSync(
  marker,
  `import http from "node:http";
const server = http.createServer((_req, res) => res.end("ok")).listen(0, "127.0.0.1", () => console.log(server.address().port));
`,
);

after(() => fs.rmSync(dir, { recursive: true, force: true }));

function withEnv<T>(changes: Record<string, string>, body: () => T): T {
  const saved = Object.fromEntries(Object.keys(changes).map((key) => [key, process.env[key]]));
  Object.assign(process.env, changes);
  try {
    return body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function lsofStub(label: string, script: string) {
  const bin = path.join(dir, `bin-${label}`);
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "lsof"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
}

test("the lookup follows the platform unless ORBIT_PROCESS_LOOKUP names one", () => {
  assert.equal(lookupName("linux", {}), "proc");
  assert.equal(lookupName("darwin", {}), "ps");
  assert.equal(lookupName("darwin", { ORBIT_PROCESS_LOOKUP: "" }), "ps");
  assert.equal(lookupName("linux", { ORBIT_PROCESS_LOOKUP: "ps" }), "ps");
  assert.equal(lookupName("darwin", { ORBIT_PROCESS_LOOKUP: "proc" }), "proc");
  assert.throws(() => lookupName("linux", { ORBIT_PROCESS_LOOKUP: "lsof" }), /must be proc or ps/);
});

test("each lookup names a running process's start time, group, cwd, argument and listening port, and nothing after it exits", async () => {
  const child = spawn(process.execPath, [marker], { cwd: dir, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise((resolve) => child.once("close", resolve));
  try {
    const port = await new Promise<number>((resolve) => child.stdout.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim()))));
    const pid = child.pid as number;
    for (const name of names) {
      const lookup = processLookup(name);
      assert.notEqual(lookup.startTime(pid), "", `${name} start time`);
      assert.equal(lookup.startTime(pid), lookup.startTime(pid), `${name} start time is stable`);
      assert.equal(lookup.group(pid), pid, `${name} group of a detached child`);
      assert.equal(lookup.cwd(pid), dir, `${name} cwd`);
      if (name === "proc") {
        assert.equal(lookup.hasArgument?.(pid, marker), true, "proc argument");
        assert.equal(lookup.hasArgument?.(pid, path.join(dir, "listener")), false, "proc part of an argument");
      } else {
        assert.equal(lookup.hasArgument, undefined, "ps cannot tell arguments apart, so it offers no argument match");
      }
      assert.deepEqual(lookup.listeners(port), [pid], `${name} listener`);
      assert.deepEqual(lookup.processes().find((entry) => entry.pid === pid), { pid, command: `${process.execPath} ${marker}`, cwd: dir }, `${name} processes`);
      const range = lookup.automaticPortRange();
      assert.ok(range && range[0] <= range[1], `${name} port range ${range}`);
    }
    if (names.length === 2) assert.deepEqual(processLookup("ps").automaticPortRange(), processLookup("proc").automaticPortRange());
    process.kill(pid, "SIGKILL");
    await exited;
    for (const name of names) {
      const lookup = processLookup(name);
      assert.equal(lookup.startTime(pid), "", `${name} start time after exit`);
      assert.equal(lookup.group(pid), null, `${name} group after exit`);
      assert.equal(lookup.cwd(pid), null, `${name} cwd after exit`);
      assert.equal(lookup.hasArgument?.(pid, marker) ?? null, null, `${name} argument after exit`);
      await eventually(() => lookup.listeners(port), (pids) => pids.length === 0, { timeoutMs: 5_000, what: `${name} listener after exit` });
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
});

test("each lookup refuses pids that cannot name a process", () => {
  for (const name of names) {
    const lookup = processLookup(name);
    for (const pid of [0, -1, 1.5, Number.NaN]) {
      assert.equal(lookup.startTime(pid), "", `${name} start time of ${pid}`);
      assert.equal(lookup.group(pid), null, `${name} group of ${pid}`);
      assert.equal(lookup.cwd(pid), null, `${name} cwd of ${pid}`);
      assert.equal(lookup.hasArgument?.(pid, marker) ?? null, null, `${name} argument of ${pid}`);
    }
  }
});

test("the ps lookup names one process the same way under any time zone", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: dir, stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("close", resolve));
  try {
    const pid = child.pid as number;
    const lookup = processLookup("ps");
    const started = ["America/Los_Angeles", "Asia/Tokyo", "UTC"].map((TZ) => withEnv({ TZ }, () => lookup.startTime(pid)));
    assert.notEqual(started[0], "");
    assert.deepEqual(started, [started[0], started[0], started[0]], "start time by time zone");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

test("each lookup names a working directory with non-ASCII characters as the path itself", async () => {
  const folder = path.join(dir, "café", "orbit");
  fs.mkdirSync(folder, { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: folder, stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("close", resolve));
  try {
    const pid = child.pid as number;
    for (const name of names) {
      const lookup = processLookup(name);
      await eventually(() => lookup.cwd(pid), (cwd) => cwd !== null, { timeoutMs: 5_000, what: `${name} cwd of a process in ${folder}` });
      assert.equal(lookup.cwd(pid), folder, `${name} cwd`);
      assert.equal(lookup.processes().find((entry) => entry.pid === pid)?.cwd, folder, `${name} processes`);
    }
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

test("the ps lookup reports an lsof failure as an error, and no match as an empty answer", () => {
  const lookup = processLookup("ps");
  const noMatch = lsofStub("quiet", "exit 1");
  const withStderr = lsofStub("noisy", 'echo "lsof: cannot read the process table" >&2\nexit 1');
  const broken = lsofStub("broken", "exit 2");
  const path0 = process.env.PATH ?? "";
  assert.deepEqual(withEnv({ PATH: `${noMatch}:${path0}` }, () => lookup.listeners(3299)), []);
  assert.equal(withEnv({ PATH: `${noMatch}:${path0}` }, () => lookup.cwd(process.pid)), null);
  for (const folder of [withStderr, broken]) {
    assert.throws(() => withEnv({ PATH: `${folder}:${path0}` }, () => lookup.listeners(3299)), /lsof/, `listeners under ${folder}`);
    assert.throws(() => withEnv({ PATH: `${folder}:${path0}` }, () => lookup.cwd(process.pid)), /lsof/, `cwd under ${folder}`);
  }
});
