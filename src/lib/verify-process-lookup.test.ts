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
      assert.equal(lookup.hasArgument(pid, marker), true, `${name} argument`);
      assert.equal(lookup.hasArgument(pid, path.join(dir, "listener")), false, `${name} part of an argument`);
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
      assert.equal(lookup.hasArgument(pid, marker), null, `${name} argument after exit`);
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
      assert.equal(lookup.hasArgument(pid, marker), null, `${name} argument of ${pid}`);
    }
  }
});
