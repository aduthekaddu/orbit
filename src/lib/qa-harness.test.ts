import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { processLookup, type ProcessLookup } from "../../.agents/skills/verify-orbit/process-lookup.mjs";
import { eventually as waitUntil } from "./eventually.mjs";

// These tests copy verify.mjs, ci-e2e.sh, the mocks, connect-provider.mjs and src/lib/sandbox/owner.mjs into a scratch checkout and run them.
// A stub app stands in for Orbit, so no build is needed. Reverting any of those scripts to fixed ports turns a test here red.
// verify.mjs imports owner.mjs and connect-provider.mjs, so a checkout that omits either fails every launch and cleanup that loads verify.mjs.

const repo = process.cwd();
// The helpers below ask this host's own lookups, so they work where the checkouts' verify.mjs does.
const host = processLookup();

const STUB_APP = `
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const port = Number(process.argv[process.argv.indexOf("-p") + 1]);
const putLog = path.join(process.cwd(), "..", "put.jsonl");
if (process.argv.includes("--pause-before-bind")) {
  await new Promise((resolve) => {
    const gate = fs.watch("../..", (_event, file) => {
      if (file !== "release-bind") return;
      gate.close();
      resolve();
    });
    fs.writeFileSync("../../before-bind", "");
  });
}
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/setup") return res.end(JSON.stringify({ signupOpen: true }));
      if (req.url === "/api/auth/sign-up/email") return res.end("{}");
      if (req.url === "/api/connections" && req.method === "GET") return res.end("[]");
      if (req.url === "/api/connections" && req.method === "POST") {
        const saved = JSON.parse(body);
        fs.appendFileSync(putLog, JSON.stringify(saved) + "\\n");
        res.statusCode = 201;
        return res.end(JSON.stringify({ id: "mock-connection", kind: saved.kind, label: saved.label, baseUrl: saved.baseUrl, keySet: true }));
      }
      if (req.url === "/api/preferences/model" && req.method === "PUT") return res.end(body);
      res.statusCode = 404;
      res.end("{}");
    });
  })
  .listen(port, "127.0.0.1");
`;

// Stands in for verify.mjs in the ci-e2e.sh tests. On launch it records the Ollama URL the script exported and whether it answers.
const STUB_VERIFY = `
import fs from "node:fs";
if (process.argv[2] === "launch") {
  const url = process.env.ORBIT_OLLAMA_URL;
  const answer = await fetch(url + "/qa/received").then((response) => response.status, (error) => error.cause?.code ?? error.message);
  fs.mkdirSync(".verify", { recursive: true });
  fs.appendFileSync(".verify/ollama-seen.txt", url + " " + answer + "\\n");
  if (process.env.STUB_HOLD) await new Promise(() => {});
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
if (process.argv[2] === "browse") {
  fs.appendFileSync(".verify/browsed.txt", process.argv[3] + "\\n");
  if (process.env.STUB_FAIL === process.argv[3]) process.exit(1);
}
`;

// Loaded with --import, this hides /proc from verify.mjs as on macOS, while ORBIT_PROCESS_LOOKUP=ps picks the macOS lookups.
// process.platform stays linux, because native modules such as better-sqlite3 load their binary by it.
const MACOS_HOST = `
import fs from "node:fs";
const underProc = (target) => /^\\/proc(\\/|$)/.test(String(target));
for (const name of ["readFileSync", "readlinkSync", "readdirSync", "statSync", "existsSync"]) {
  const original = fs[name];
  fs[name] = function (target, ...args) {
    if (!underProc(target)) return original.call(this, target, ...args);
    if (name === "existsSync") return false;
    throw Object.assign(new Error("ENOENT: no such file or directory, " + name + " '" + target + "'"), { code: "ENOENT" });
  };
}
`;

type Result = { code: number | null; out: string };
type TrackedChild = { child: ChildProcess; done: Promise<Result>; detached: boolean };

const checkouts: Checkout[] = [];
const spawned: TrackedChild[] = [];
const usedPorts = new Set<number>();

function run(command: string, args: string[], options: { cwd: string; env?: Record<string, string | undefined>; detached?: boolean }): TrackedChild {
  const env: Record<string, string | undefined> = { ...process.env, ...options.env };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const child = spawn(command, args, { cwd: options.cwd, env: env as NodeJS.ProcessEnv, detached: options.detached, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (out += chunk.toString()));
  const done = new Promise<Result>((resolve) => {
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      resolve({ code, out });
    };
    child.once("close", finish);
    child.once("error", (error) => {
      out += String(error);
      finish(null);
    });
  });
  const tracked: TrackedChild = { child, done, detached: Boolean(options.detached) };
  spawned.push(tracked);
  return tracked;
}

function readRange(): [number, number] {
  return host.automaticPortRange() ?? [0, -1];
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

// verify.mjs refuses an app port inside the OS's automatic range, so the stub app needs a port outside it.
async function appPort(): Promise<number> {
  const [low, high] = readRange();
  const start = 3300 + Math.floor(Math.random() * 100);
  for (let port = start; port < start + 150; port += 1) {
    if (port >= low && port <= high) continue;
    if (usedPorts.has(port) || !(await canBind(port))) continue;
    usedPorts.add(port);
    return port;
  }
  throw new Error(`no free port outside ${low}-${high} from ${start}`);
}

function status(port: number, urlPath: string): Promise<number | string> {
  return new Promise((resolve) => {
    const request = http.get({ host: "127.0.0.1", port, path: urlPath, agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
}

async function eventually<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, what: string, ms = 5_000): Promise<T> {
  return waitUntil(read, accept, { timeoutMs: ms, intervalMs: 25, what });
}

function processesUnder(dir: string) {
  return host.processes().filter(({ pid, command, cwd }) => pid !== process.pid && (command.includes(dir) || cwd.startsWith(dir)));
}

function pidsUnder(dir: string): number[] {
  return processesUnder(dir).map(({ pid }) => pid);
}

function mockPidsUnder(dir: string): number[] {
  return processesUnder(dir).filter(({ command }) => command.includes("mock-provider.mjs")).map(({ pid }) => pid);
}

class Checkout {
  // The OS may spell the temporary directory through a link, as /var does on macOS. A process reports its cwd resolved.
  readonly dir: string;
  port = 0;

  readonly macos: boolean;
  readonly lookup: ProcessLookup;

  constructor(options: { stubVerify?: boolean; pauseBeforeBind?: boolean; macos?: boolean; prefix?: string } = {}) {
    this.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), options.prefix ?? "orbit-qa-checkout-")));
    this.macos = Boolean(options.macos);
    this.lookup = processLookup(this.macos ? "ps" : undefined);
    for (const file of [
      ".agents/skills/verify-orbit/verify.mjs",
      "scripts/qa/mock-provider.mjs",
      "scripts/qa/share-fixture.mjs",
      "scripts/qa/figure-replies.mjs",
      "scripts/qa/mock-ollama.mjs",
      "scripts/qa/connect-provider.mjs",
      "scripts/qa/ci-e2e.sh",
      "src/lib/sandbox/owner.mjs",
      ".agents/skills/verify-orbit/process-lookup.mjs",
    ]) {
      fs.mkdirSync(path.dirname(path.join(this.dir, file)), { recursive: true });
      fs.copyFileSync(path.join(repo, file), path.join(this.dir, file));
    }
    fs.cpSync(path.join(repo, "scripts/qa/fixtures"), path.join(this.dir, "scripts/qa/fixtures"), { recursive: true });
    fs.symlinkSync(path.join(repo, "node_modules"), path.join(this.dir, "node_modules"));
    fs.mkdirSync(path.join(this.dir, ".next"));
    fs.writeFileSync(path.join(this.dir, "stub-app.mjs"), STUB_APP);
    fs.writeFileSync(path.join(this.dir, "macos-host.mjs"), MACOS_HOST);
    const start = ["node", path.join(this.dir, "stub-app.mjs")];
    if (options.pauseBeforeBind) start.push("--pause-before-bind");
    fs.writeFileSync(path.join(this.dir, "package.json"), JSON.stringify({ scripts: { start: start.join(" ") } }));
    if (options.stubVerify) {
      fs.writeFileSync(path.join(this.dir, ".agents/skills/verify-orbit/verify.mjs"), STUB_VERIFY);
      fs.mkdirSync(path.join(this.dir, ".agents/skills/verify-orbit/scenarios"), { recursive: true });
      fs.writeFileSync(path.join(this.dir, ".agents/skills/verify-orbit/scenarios/one.mjs"), "");
    }
    checkouts.push(this);
  }

  async verify(args: string[], env: Record<string, string | undefined> = {}): Promise<Result> {
    this.port ||= await appPort();
    return this.verifyStarted(args, env).done;
  }

  verifyStarted(args: string[], env: Record<string, string | undefined> = {}) {
    const host = this.macos ? ["--import", path.join(this.dir, "macos-host.mjs")] : [];
    return run(process.execPath, [...host, path.join(this.dir, ".agents/skills/verify-orbit/verify.mjs"), ...args], {
      cwd: this.dir,
      env: { ORBIT_VERIFY_PORT: String(this.port), ORBIT_MOCK_BASE_URL: undefined, ...(this.macos ? { ORBIT_PROCESS_LOOKUP: "ps" } : {}), ...env },
    });
  }

  serverRecord(): { pid: number; port: number; startTime?: string; group?: number; listeners?: { pid: number; startTime: string }[] } | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, ".verify/server.json"), "utf8"));
    } catch {
      return null;
    }
  }

  record(): { pid: number; startTime: string; port: number } | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, ".verify/mock.json"), "utf8"));
    } catch {
      return null;
    }
  }

  savedBaseUrls(): string[] {
    try {
      return fs
        .readFileSync(path.join(this.dir, ".verify/put.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).baseUrl);
    } catch {
      return [];
    }
  }

  mockBase(env: Record<string, string | undefined> = {}): Promise<Result> {
    const script = "Promise.resolve().then(() => require(process.argv[1]).mockBase()).then(console.log, (e) => { console.error(e.message); process.exit(1); })";
    return run(process.execPath, ["-e", script, path.join(repo, "scripts/qa/genui-qa.cjs")], { cwd: this.dir, env: { ORBIT_MOCK_BASE_URL: undefined, ...env } }).done;
  }
}

function killPid(pid: number, group = false) {
  try {
    process.kill(group ? -pid : pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function stopProcessesUnder(dir: string) {
  const killed = new Map<number, string>();
  await eventually(
    () => {
      for (const pid of pidsUnder(dir)) {
        const started = host.startTime(pid);
        if (!started) continue;
        killed.set(pid, started);
        killPid(pid);
      }
      for (const [pid, started] of killed) {
        if (host.startTime(pid) !== started) killed.delete(pid);
      }
      const remaining = new Set(killed.keys());
      for (const pid of pidsUnder(dir)) {
        if (host.startTime(pid)) remaining.add(pid);
      }
      return [...remaining];
    },
    (remaining) => remaining.length === 0,
    `fixture processes under ${dir} stopped`,
  );
}

async function teardown(targets: Checkout[], children: TrackedChild[]) {
  const pendingChildren = new Map<number, string>();
  for (const { child, detached } of children) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    const started = host.startTime(child.pid);
    if (started) pendingChildren.set(child.pid, started);
    if (detached) killPid(child.pid, true);
    killPid(child.pid);
  }
  if (pendingChildren.size > 0) {
    await eventually(
      () => {
        for (const [pid, started] of pendingChildren) {
          if (host.startTime(pid) !== started) pendingChildren.delete(pid);
        }
        return [...pendingChildren.keys()];
      },
      (remaining) => remaining.length === 0,
      "tracked children stopped",
    );
  }
  for (const checkout of targets) {
    if (checkout.port && fs.existsSync(checkout.dir)) {
      await run(process.execPath, [path.join(checkout.dir, ".agents/skills/verify-orbit/verify.mjs"), "cleanup"], {
        cwd: checkout.dir,
        env: { ORBIT_VERIFY_PORT: String(checkout.port) },
      }).done.catch(() => {});
    }
    await stopProcessesUnder(checkout.dir);
  }
  await Promise.all(children.map((entry) => entry.done));
  for (const checkout of targets) {
    fs.rmSync(checkout.dir, { recursive: true, force: true });
  }
}

after(async () => {
  await teardown(checkouts, spawned);
});

test("browse uses system Chrome or Playwright's full Chromium in headless mode", async () => {
  const checkout = new Checkout();
  const launched = await checkout.verify(["launch"]);
  assert.equal(launched.code, 0, launched.out);
  const scenarios = path.join(checkout.dir, ".agents/skills/verify-orbit/scenarios");
  fs.mkdirSync(scenarios);
  fs.writeFileSync(path.join(scenarios, "browser.mjs"), `
    import fs from "node:fs";
    import { chromium } from "playwright";
    export const firstRun = true;
    const exists = fs.existsSync;
    fs.existsSync = file => file === "/usr/bin/google-chrome" ? process.env.SYSTEM_CHROME === "yes" : exists(file);
    chromium.executablePath = () => process.execPath;
    chromium.launch = options => {
      fs.writeFileSync("launch.json", JSON.stringify(options));
      process.exit(0);
    };
  `);
  for (const SYSTEM_CHROME of ["yes", "no"]) {
    const result = await checkout.verify(["browse", "browser"], { SYSTEM_CHROME });
    assert.equal(result.code, 0, result.out);
    const options = JSON.parse(fs.readFileSync(path.join(checkout.dir, "launch.json"), "utf8"));
    assert.deepEqual(options, SYSTEM_CHROME === "yes" ? { executablePath: "/usr/bin/google-chrome" } : { channel: "chromium" });
  }
});

test("two checkouts launching on one port report ready only for the server that owns it", async () => {
  const paused = new Checkout({ pauseBeforeBind: true });
  const contender = new Checkout();
  paused.port = contender.port = await appPort();

  const first = paused.verifyStarted(["launch"]);
  await eventually(() => fs.existsSync(path.join(paused.dir, "before-bind")), Boolean, "first server reached bind", 10_000);
  const second = await contender.verify(["launch"]);
  fs.writeFileSync(path.join(paused.dir, "release-bind"), "");

  const attempts = [
    { checkout: paused, result: await first.done },
    { checkout: contender, result: second },
  ];
  const output = attempts.map(({ result }) => `exit ${result.code}: ${result.out.trim()}`).join("\n");
  const winners = attempts.filter(({ result }) => result.code === 0);
  assert.equal(winners.length, 1, output);
  const [winner] = winners;
  assert.match(winner.result.out, /ready origin=/);
  const doctor = await winner.checkout.verify(["doctor"]);
  assert.equal(doctor.code, 0, doctor.out);
  const loser = attempts.find((attempt) => attempt !== winner);
  assert.ok(loser);
  assert.match(loser.result.out, /port .* in use/);
  assert.equal(fs.existsSync(path.join(loser.checkout.dir, ".verify/server.json")), false);
});

test("two checkouts that launch a mock at once each get their own mock, and cleanup stops it", async () => {
  const [a, b] = [new Checkout(), new Checkout()];
  const [first, second] = await Promise.all([a.verify(["launch", "--mock"]), b.verify(["launch", "--mock"])]);
  assert.equal(first.code, 0, first.out);
  assert.equal(second.code, 0, second.out);
  const ports = [a.record()?.port, b.record()?.port];
  assert.ok(ports[0] && ports[1], `records: ${ports}`);
  assert.notEqual(ports[0], ports[1]);
  for (const [checkout, port] of [[a, ports[0]], [b, ports[1]]] as const) {
    const base = `http://127.0.0.1:${port}/v1`;
    assert.deepEqual(checkout.savedBaseUrls(), [base]);
    assert.equal(await status(port, "/v1/models"), 200);
    const seen = await checkout.mockBase();
    assert.equal(seen.out.trim(), base, seen.out);
  }
  const [stopA, stopB] = await Promise.all([a.verify(["cleanup"]), b.verify(["cleanup"])]);
  assert.equal(stopA.code, 0, stopA.out);
  assert.equal(stopB.code, 0, stopB.out);
  for (const port of ports) assert.equal(await status(port as number, "/v1/models"), "ECONNREFUSED");
  assert.equal(a.record(), null);
});

// launch --mock starts the mock before Orbit, so Orbit gets the mock's Anthropic base URL. These launches start from nothing.
test("two launches in one checkout at once share one mock", async () => {
  const checkout = new Checkout();
  checkout.port = await appPort();
  const results = await Promise.all([checkout.verify(["launch", "--mock"]), checkout.verify(["launch", "--mock"])]);
  for (const result of results) assert.equal(result.code, 0, result.out);
  const port = checkout.record()?.port;
  assert.ok(port);
  assert.deepEqual(new Set(checkout.savedBaseUrls()), new Set([`http://127.0.0.1:${port}/v1`]));
  const mocks = mockPidsUnder(checkout.dir);
  assert.equal(mocks.length, 1, `mock providers: ${mocks}`);
});

test("three overlapping launches cannot reclaim a live mock record and orphan a provider", async () => {
  const checkout = new Checkout();
  checkout.port = await appPort();
  fs.mkdirSync(path.join(checkout.dir, ".verify"), { recursive: true });

  const hookPath = path.join(checkout.dir, "race-hook.mjs");
  fs.writeFileSync(
    hookPath,
    `import fs from "node:fs";
import path from "node:path";
const dir = process.env.RACE_DIR;
const mockJson = path.join(dir, ".verify", "mock.json");
const origRead = fs.readFileSync;
const origRename = fs.renameSync;
let pausedRead = false;
let pausedRename = false;
function waitFor(file, timeoutMs) {
  const buf = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file) && Date.now() < deadline) Atomics.wait(buf, 0, 0, 10);
}
fs.readFileSync = function (target, ...args) {
  let ok = false;
  let value;
  let caught;
  try {
    value = origRead.call(this, target, ...args);
    ok = true;
  } catch (error) {
    caught = error;
  }
  if (!pausedRead && String(target) === mockJson) {
    pausedRead = true;
    fs.writeFileSync(path.join(dir, ".verify", "a-read"), "");
    waitFor(path.join(dir, ".verify", "b-done"), 5_000);
  }
  if (ok) return value;
  throw caught;
};
fs.renameSync = function (from, to) {
  origRename.call(this, from, to);
  if (!pausedRename && String(from) === mockJson) {
    pausedRename = true;
    fs.writeFileSync(path.join(dir, ".verify", "a-moved"), "");
    waitFor(path.join(dir, ".verify", "c-done"), 5_000);
  }
};
`,
  );

  const aRead = path.join(checkout.dir, ".verify", "a-read");
  const bDone = path.join(checkout.dir, ".verify", "b-done");
  const aMoved = path.join(checkout.dir, ".verify", "a-moved");
  const cDone = path.join(checkout.dir, ".verify", "c-done");

  const a = run(process.execPath, ["--import", hookPath, path.join(checkout.dir, ".agents/skills/verify-orbit/verify.mjs"), "launch", "--mock"], {
    cwd: checkout.dir,
    env: { ORBIT_VERIFY_PORT: String(checkout.port), ORBIT_MOCK_BASE_URL: undefined, RACE_DIR: checkout.dir },
  });
  let aExited = false;
  a.done.then(() => {
    aExited = true;
  });

  await eventually(() => fs.existsSync(aRead), Boolean, "first launch read mock.json", 5_000);
  const b = checkout.verifyStarted(["launch", "--mock"]);
  // Unserialized launches let b publish while a is paused; serialized launches make b wait on a's lock.
  await Promise.race([b.done, new Promise((resolve) => setTimeout(resolve, 1_000))]);
  fs.writeFileSync(bDone, "");

  await eventually(() => aExited || fs.existsSync(aMoved), Boolean, "first launch finished or moved mock.json", 5_000);
  const c = checkout.verifyStarted(["launch", "--mock"]);
  await c.done;
  fs.writeFileSync(cDone, "");

  const results = await Promise.all([a.done, b.done, c.done]);
  for (const result of results) assert.equal(result.code, 0, result.out);

  const record = checkout.record();
  assert.ok(record?.port, `missing mock record: ${JSON.stringify(record)}`);
  const mockPids = () => mockPidsUnder(checkout.dir);
  assert.deepEqual(mockPids(), [record.pid], "only the recorded mock provider should run");
  assert.deepEqual(new Set(checkout.savedBaseUrls()), new Set([`http://127.0.0.1:${record.port}/v1`]));

  const stopped = await checkout.verify(["cleanup"]);
  assert.equal(stopped.code, 0, stopped.out);
  assert.deepEqual(mockPids(), [], "cleanup should stop every mock provider");
});

test("three overlapping launches over a stale mock record share one new mock", async () => {
  const checkout = new Checkout();
  checkout.port = await appPort();
  fs.mkdirSync(path.join(checkout.dir, ".verify"), { recursive: true });
  fs.writeFileSync(path.join(checkout.dir, ".verify/mock.json"), JSON.stringify({ pid: 1, startTime: "stale", port: 1 }));
  const results = await Promise.all([
    checkout.verify(["launch", "--mock"]),
    checkout.verify(["launch", "--mock"]),
    checkout.verify(["launch", "--mock"]),
  ]);
  for (const result of results) assert.equal(result.code, 0, result.out);
  const record = checkout.record();
  assert.ok(record?.port && record.startTime !== "stale");
  const mockPids = () => mockPidsUnder(checkout.dir);
  assert.deepEqual(mockPids(), [record.pid]);
  assert.deepEqual(new Set(checkout.savedBaseUrls()), new Set([`http://127.0.0.1:${record.port}/v1`]));
});

async function startLegacyMock(checkout: Checkout): Promise<{ pid: number; port: number; tracked: TrackedChild }> {
  const mockScript = path.join(checkout.dir, "scripts/qa/mock-provider.mjs");
  const tracked = run(process.execPath, [mockScript], { cwd: checkout.dir, detached: true });
  const port = await new Promise<number>((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("legacy mock printed no ready line")), 5_000);
    tracked.child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      const match = /^mock provider on http:\/\/127\.0\.0\.1:(\d+)\/v1 model=\S+$/.exec(buf.slice(0, nl));
      clearTimeout(timer);
      if (match) resolve(Number(match[1]));
      else reject(new Error(`unexpected legacy mock line: ${buf.slice(0, nl)}`));
    });
    tracked.done.then((res) => {
      clearTimeout(timer);
      reject(new Error(`legacy mock exited early (${res.code}): ${res.out}`));
    });
  });
  assert.ok(tracked.child.pid);
  return { pid: tracked.child.pid, port, tracked };
}

test("cleanup and launch --mock stop a live mock recorded in the previous pid-port format", async () => {
  const cleanupCheckout = new Checkout();
  const legacy = await startLegacyMock(cleanupCheckout);
  assert.equal(await status(legacy.port, "/v1/models"), 200);
  fs.mkdirSync(path.join(cleanupCheckout.dir, ".verify"), { recursive: true });
  fs.writeFileSync(path.join(cleanupCheckout.dir, ".verify/mock.json"), JSON.stringify({ pid: legacy.pid, port: legacy.port }));

  const cleaned = await cleanupCheckout.verify(["cleanup"]);
  assert.equal(cleaned.code, 0, cleaned.out);
  assert.equal(cleanupCheckout.record(), null);
  if (!host.hasArgument) {
    // ps joins arguments, so a record without a start time cannot be confirmed. Only the /proc lookup stops that mock.
    assert.match(cleaned.out, /cannot be confirmed as the mock provider\. Not killing it\./);
    assert.equal(await status(legacy.port, "/v1/models"), 200, "the unconfirmed mock is left running");
    return;
  }
  assert.equal(await status(legacy.port, "/v1/models"), "ECONNREFUSED", "cleanup stopped the legacy mock");
  await legacy.tracked.done;

  const launchCheckout = new Checkout();
  fs.mkdirSync(path.join(launchCheckout.dir, ".verify"), { recursive: true });
  const oldMock = await startLegacyMock(launchCheckout);
  assert.equal(await status(oldMock.port, "/v1/models"), 200);
  fs.writeFileSync(path.join(launchCheckout.dir, ".verify/mock.json"), JSON.stringify({ pid: oldMock.pid, port: oldMock.port }));

  const launched = await launchCheckout.verify(["launch", "--mock"]);
  assert.equal(launched.code, 0, launched.out);
  assert.equal(await status(oldMock.port, "/v1/models"), "ECONNREFUSED", "launch --mock stopped the legacy mock");
  await oldMock.tracked.done;
  const record = launchCheckout.record();
  assert.ok(record?.pid && record.startTime && record.port);
  const mockPids = mockPidsUnder(launchCheckout.dir);
  assert.deepEqual(mockPids, [record.pid]);
});

test("cleanup drops a foreign leftover mock record without killing the process, and still stops the server", async () => {
  const checkout = new Checkout();
  const started = await checkout.verify(["launch"]);
  const decoy = run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: checkout.dir, detached: true });
  assert.ok(decoy.child.pid);
  try {
    assert.equal(started.code, 0, started.out);
    fs.writeFileSync(path.join(checkout.dir, ".verify/mock.json"), JSON.stringify({ pid: decoy.child.pid, port: 3299 }));
    const cleaned = await checkout.verify(["cleanup"]);
    assert.equal(cleaned.code, 0, cleaned.out);
    assert.match(cleaned.out, /not the mock provider|cannot be confirmed as the mock provider/i);
    assert.match(cleaned.out, /cleanup done/i);
    assert.notEqual(host.startTime(decoy.child.pid), "", "decoy process stays alive");
    assert.equal(checkout.record(), null, "leftover record is dropped");
    assert.equal(fs.existsSync(path.join(checkout.dir, ".verify/server.json")), false, "server record is removed");
    assert.equal(fs.existsSync(path.join(checkout.dir, ".verify/sandbox")), false, "sandbox is removed");
  } finally {
    killPid(decoy.child.pid, true);
    await decoy.done;
  }

  const afterExit = await checkout.verify(["cleanup"]);
  assert.equal(afterExit.code, 0, afterExit.out);
  assert.equal(checkout.record(), null);
});

function stillRuns(tracked: TrackedChild) {
  return tracked.child.exitCode === null && tracked.child.signalCode === null;
}

async function launchDoctorCleanup(checkout: Checkout) {
  const launched = await checkout.verify(["launch", "--mock"]);
  assert.equal(launched.code, 0, launched.out);
  assert.match(launched.out, /ready origin=/);
  assert.match(launched.out, /mock ready/);
  const server = checkout.serverRecord();
  assert.ok(server?.startTime, "server.json records the start time");
  assert.equal(server.startTime, checkout.lookup.startTime(server.pid), "the recorded start time is the lookup's");
  assert.equal(server.group, server.pid, "server.json records the process group");
  assert.ok(server.listeners?.length, "server.json records the listeners that served the port");
  for (const listener of server.listeners) assert.equal(listener.startTime, checkout.lookup.startTime(listener.pid));
  const doctor = await checkout.verify(["doctor"]);
  assert.equal(doctor.code, 0, doctor.out);
  assert.match(doctor.out, /doctor ok/);
  const mockPort = checkout.record()?.port;
  assert.ok(mockPort, "the mock record names a port");
  const cleaned = await checkout.verify(["cleanup"]);
  assert.equal(cleaned.code, 0, cleaned.out);
  assert.equal(await status(checkout.port, "/api/setup"), "ECONNREFUSED", "cleanup stopped the server");
  assert.equal(await status(mockPort, "/v1/models"), "ECONNREFUSED", "cleanup stopped the mock");
  assert.equal(checkout.record(), null);
}

test("launch --mock, doctor and cleanup record and use the server's start time, group and listeners", async () => {
  await launchDoctorCleanup(new Checkout());
});

test("on a macOS host, launch --mock, doctor and cleanup find and stop the server and mock they started", async () => {
  await launchDoctorCleanup(new Checkout({ macos: true }));
});

test("on a macOS host, a checkout path with non-ASCII characters still finds and stops the server", async () => {
  await launchDoctorCleanup(new Checkout({ macos: true, prefix: "orbit-qa-café-" }));
});

test("a checkout under a linked temporary directory is named by its resolved path", () => {
  const real = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-qa-real-"));
  const link = `${real}-link`;
  fs.symlinkSync(real, link);
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = link;
  try {
    const checkout = new Checkout();
    assert.equal(checkout.dir, fs.realpathSync(checkout.dir), "dir is already resolved");
    assert.equal(path.dirname(checkout.dir), real);
  } finally {
    fs.rmSync(real, { recursive: true, force: true });
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    fs.unlinkSync(link);
  }
});

test("on a macOS host, launch names the process that holds the port and leaves it running", async () => {
  const checkout = new Checkout({ macos: true });
  checkout.port = await appPort();
  const holder = run(process.execPath, ["-e", `require("node:http").createServer((_req, res) => res.end("held")).listen(${checkout.port}, "127.0.0.1")`], { cwd: os.tmpdir() });
  try {
    await eventually(() => status(checkout.port, "/"), (code) => code === 200, "the holder listens");
    const launched = await checkout.verify(["launch"]);
    assert.equal(launched.code, 1, launched.out);
    assert.match(launched.out, new RegExp(`port ${checkout.port} is in use by pid ${holder.child.pid} `));
    assert.equal(await status(checkout.port, "/"), 200, "the holder still serves");
    assert.equal(fs.existsSync(path.join(checkout.dir, ".verify/server.json")), false);
  } finally {
    holder.child.kill("SIGKILL");
    await holder.done;
  }
});

test("on a macOS host, cleanup leaves running a foreign process that stale records name", async () => {
  const checkout = new Checkout({ macos: true });
  checkout.port = await appPort();
  const decoy = run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: os.tmpdir() });
  assert.ok(decoy.child.pid);
  try {
    fs.mkdirSync(path.join(checkout.dir, ".verify"), { recursive: true });
    fs.writeFileSync(path.join(checkout.dir, ".verify/server.json"), JSON.stringify({ pid: decoy.child.pid, port: checkout.port }));
    fs.writeFileSync(path.join(checkout.dir, ".verify/mock.json"), JSON.stringify({ pid: decoy.child.pid, port: 3299 }));
    const cleaned = await checkout.verify(["cleanup"]);
    assert.equal(cleaned.code, 1, cleaned.out);
    assert.match(cleaned.out, /pid \d+ has no start time on record, so it cannot be confirmed as the mock provider\. Not killing it\./);
    assert.match(cleaned.out, /server\.json has no start time for pid \d+, so it cannot be confirmed as the sandbox server\. Not killing it\./);
    assert.equal(stillRuns(decoy), true, "the foreign process still runs");
  } finally {
    decoy.child.kill("SIGKILL");
    await decoy.done;
  }
});

const SLEEPER = "setInterval(() => {}, 1000)";

function lookupVariants() {
  return [false, true].map((macos) => ({ macos, label: macos ? " on a macOS host" : "" }));
}

for (const { macos, label } of lookupVariants()) {
  test(`cleanup leaves running a process that holds the recorded pid but not the recorded start time${label}`, async () => {
    const checkout = new Checkout({ macos });
    checkout.port = await appPort();
    const sandbox = path.join(checkout.dir, ".verify/sandbox");
    fs.mkdirSync(sandbox, { recursive: true });
    const decoy = run(process.execPath, ["-e", SLEEPER], { cwd: sandbox, detached: true });
    const pid = decoy.child.pid as number;
    try {
      await eventually(() => checkout.lookup.cwd(pid), (cwd) => cwd === sandbox, "the decoy runs in the sandbox");
      fs.writeFileSync(path.join(checkout.dir, ".verify/server.json"), JSON.stringify({ pid, group: pid, startTime: "an earlier launch", port: checkout.port, sandbox }));
      const cleaned = await checkout.verify(["cleanup"]);
      assert.equal(cleaned.code, 1, cleaned.out);
      assert.match(cleaned.out, /pid \d+ is not the sandbox server\. Not killing it\./);
      assert.equal(stillRuns(decoy), true, "the process in the sandbox survives");
      assert.equal(fs.existsSync(sandbox), true, "the sandbox stays");
    } finally {
      killPid(pid, true);
      await decoy.done;
    }
  });

  test(`cleanup leaves running a listener that only shares the recorded group number${label}`, async () => {
    const checkout = new Checkout({ macos });
    checkout.port = await appPort();
    const sandbox = path.join(checkout.dir, ".verify/sandbox");
    fs.mkdirSync(sandbox, { recursive: true });
    const listen = `require("node:http").createServer((_req, res) => res.end("held")).listen(${checkout.port}, "127.0.0.1")`;
    // The shell leads a group and exits. Its group number lives on while the listener runs.
    const leader = run("sh", ["-c", `${JSON.stringify(process.execPath)} -e '${listen}' >/dev/null 2>&1 & echo $!`], { cwd: sandbox, detached: true });
    const group = leader.child.pid as number;
    const listener = Number((await leader.done).out.trim());
    try {
      await eventually(() => status(checkout.port, "/"), (code) => code === 200, "the listener serves");
      assert.equal(checkout.lookup.group(listener), group);
      for (const listeners of [undefined, [{ pid: listener, startTime: "an earlier launch" }]]) {
        fs.writeFileSync(path.join(checkout.dir, ".verify/server.json"), JSON.stringify({ pid: group, group, startTime: "an earlier launch", listeners, port: checkout.port, sandbox }));
        const cleaned = await checkout.verify(["cleanup"]);
        assert.equal(cleaned.code, 1, cleaned.out);
        assert.match(cleaned.out, /Not killing it/);
        assert.equal(await status(checkout.port, "/"), 200, "the listener still serves");
        assert.equal(fs.existsSync(sandbox), true, "the sandbox stays");
      }
    } finally {
      killPid(listener);
    }
  });

  test(`cleanup stops the server's listener after its leader exits, and keeps the sandbox when lsof cannot answer${label}`, async () => {
    const checkout = new Checkout({ macos });
    const launched = await checkout.verify(["launch"]);
    assert.equal(launched.code, 0, launched.out);
    const record = checkout.serverRecord();
    assert.ok(record);
    process.kill(record.pid, "SIGKILL");
    await eventually(() => checkout.lookup.startTime(record.pid), (started) => started === "", "the leader exited");
    assert.equal(await status(checkout.port, "/api/setup"), 200, "the listener outlives its leader");

    if (macos) {
      const bin = path.join(checkout.dir, "broken-bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "lsof"), '#!/bin/sh\necho "lsof: cannot read the process table" >&2\nexit 1\n', { mode: 0o755 });
      const blind = await checkout.verify(["cleanup"], { PATH: `${bin}:${process.env.PATH}` });
      assert.equal(blind.code, 1, blind.out);
      assert.match(blind.out, /lsof/);
      assert.equal(fs.existsSync(path.join(checkout.dir, ".verify/sandbox")), true, "the sandbox stays");
      assert.equal(await status(checkout.port, "/api/setup"), 200, "the listener still serves");
    }

    const cleaned = await checkout.verify(["cleanup"]);
    assert.equal(cleaned.code, 0, cleaned.out);
    assert.equal(await status(checkout.port, "/api/setup"), "ECONNREFUSED", "cleanup stopped the listener");
    assert.equal(fs.existsSync(path.join(checkout.dir, ".verify/sandbox")), false);
  });

  test(`cleanup does not take a shell job that only mentions the mock script for the mock${label}`, async () => {
    const checkout = new Checkout({ macos });
    checkout.port = await appPort();
    const mockScript = path.join(checkout.dir, "scripts/qa/mock-provider.mjs");
    const job = run("sh", ["-c", `sleep 60; : # ${mockScript}`], { cwd: checkout.dir, detached: true });
    const pid = job.child.pid as number;
    try {
      await eventually(() => checkout.lookup.startTime(pid), Boolean, "the job runs");
      fs.mkdirSync(path.join(checkout.dir, ".verify"), { recursive: true });
      fs.writeFileSync(path.join(checkout.dir, ".verify/mock.json"), JSON.stringify({ pid, port: 3299 }));
      const cleaned = await checkout.verify(["cleanup"]);
      assert.match(cleaned.out, /Not killing it/);
      assert.equal(stillRuns(job), true, "the shell job survives");
    } finally {
      killPid(pid, true);
      await job.done;
    }
  });
}

test("a launch stopped while its mock starts leaves no mock without a record", async () => {
  const checkout = new Checkout();
  const started = await checkout.verify(["launch"]);
  assert.equal(started.code, 0, started.out);
  const launch = checkout.verifyStarted(["launch", "--mock"]);
  await eventually(() => fs.existsSync(path.join(checkout.dir, ".verify/mock.log")), Boolean, "mock.log appears", 10_000);
  launch.child.kill("SIGTERM");
  await launch.done;
  const mockProcesses = () => mockPidsUnder(checkout.dir);
  const record = checkout.record();
  if (record) {
    assert.deepEqual(mockProcesses(), [record.pid], "the recorded mock is the only one");
  } else {
    await eventually(mockProcesses, (pids) => pids.length === 0, "mock providers without a record");
  }
});

for (const macos of [false, true]) {
  test(`cleanup treats a zombie named in the mock record as stopped${macos ? " on a macOS host" : ""}`, async () => {
    const checkout = new Checkout({ macos });
    const parent = run("sh", ["-c", "sleep 60 & echo $!; exec sleep 60"], { cwd: checkout.dir });
    try {
      const child = await new Promise<number>((resolve) => {
        parent.child.stdout?.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
      });
      const startTime = await eventually(() => checkout.lookup.startTime(child), Boolean, "the child runs");
      // The parent execs sleep, which never reaps its child, so the killed child stays a zombie.
      process.kill(child, "SIGKILL");
      const exists = () => {
        try {
          process.kill(child, 0);
          return true;
        } catch {
          return false;
        }
      };
      await eventually(() => checkout.lookup.startTime(child) === "" && exists(), Boolean, "the child is a zombie");
      fs.mkdirSync(path.join(checkout.dir, ".verify"), { recursive: true });
      fs.writeFileSync(path.join(checkout.dir, ".verify/mock.json"), JSON.stringify({ pid: child, startTime, port: 1 }));
      const started = Date.now();
      const result = await checkout.verify(["cleanup"]);
      assert.equal(result.code, 0, result.out);
      assert.ok(Date.now() - started < 4_000, `cleanup took ${Date.now() - started} ms`);
      assert.equal(checkout.record(), null);
    } finally {
      parent.child.kill("SIGKILL");
      await parent.done;
    }
  });
}

test("genui-qa reads the mock port from the record and refuses a record that nothing answers", async () => {
  const checkout = new Checkout();
  fs.mkdirSync(path.join(checkout.dir, ".verify"), { recursive: true });

  const none = await checkout.mockBase();
  assert.equal(none.code, 1);
  assert.match(none.out, /launch --mock/);

  const override = await checkout.mockBase({ ORBIT_MOCK_BASE_URL: "http://127.0.0.1:1/v1" });
  assert.equal(override.out.trim(), "http://127.0.0.1:1/v1");

  const closed = await new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
  fs.writeFileSync(path.join(checkout.dir, ".verify/mock.json"), JSON.stringify({ pid: 1, startTime: "1", port: closed }));
  const stale = await checkout.mockBase();
  assert.equal(stale.code, 1, stale.out);
  assert.match(stale.out, /does not answer/);
});

function ciRun(checkout: Checkout, env: Record<string, string> = {}, detached = false) {
  return run("bash", [path.join(checkout.dir, "scripts/qa/ci-e2e.sh"), "browse"], { cwd: checkout.dir, env: { ORBIT_VERIFY_PORT: "3230", ...env }, detached });
}

function ciBrowse(checkout: Checkout, shard?: string, env: Record<string, string> = {}) {
  const args = shard === undefined ? ["browse"] : ["browse", shard];
  return run("bash", [path.join(checkout.dir, "scripts/qa/ci-e2e.sh"), ...args], { cwd: checkout.dir, env: { ORBIT_VERIFY_PORT: "3230", ...env } }).done;
}

// A checkout whose scenario folder holds every kind of name the browse suite sorts: plain ones, sandbox ones it leaves to
// the sandbox suite, ones that need a real provider or their own launch, and the two it runs by hand.
function browseCheckout(): Checkout {
  const checkout = new Checkout({ stubVerify: true });
  for (const name of ["alpha", "bravo", "charlie", "delta", "echo", "settings-sandbox", "sandbox", "sandbox-files", "sandbox-failure", "chat-real", "launch-mode", "signup-early"]) {
    fs.writeFileSync(path.join(checkout.dir, ".agents/skills/verify-orbit/scenarios", `${name}.mjs`), "");
  }
  return checkout;
}

function browsed(checkout: Checkout): string[] {
  return fs.readFileSync(path.join(checkout.dir, ".verify/browsed.txt"), "utf8").trim().split("\n");
}

function ollamaSeen(checkout: Checkout): { url: string; answer: string } | null {
  try {
    const record = fs.readFileSync(path.join(checkout.dir, ".verify/ollama-seen.txt"), "utf8");
    if (!record.endsWith("\n")) return null;
    const [url, answer] = record.trim().split(" ");
    return url && answer ? { url, answer } : null;
  } catch {
    return null;
  }
}

test("mock Ollama readiness requires a complete record", () => {
  const checkout = new Checkout();
  const dir = path.join(checkout.dir, ".verify");
  fs.mkdirSync(dir);
  const seenFile = path.join(dir, "ollama-seen.txt");
  const url = "http://127.0.0.1:12345";

  fs.writeFileSync(seenFile, "");
  assert.equal(ollamaSeen(checkout), null, "an empty file is not ready");
  fs.appendFileSync(seenFile, url + " 200");
  assert.equal(ollamaSeen(checkout), null, "an unterminated record is not ready");
  fs.appendFileSync(seenFile, "\n");
  assert.deepEqual(ollamaSeen(checkout), { url, answer: "200" });
});

test("two ci-e2e.sh runs at once each start a mock Ollama on their own port and stop it", async () => {
  const [a, b] = [new Checkout({ stubVerify: true }), new Checkout({ stubVerify: true })];
  const [first, second] = await Promise.all([ciRun(a).done, ciRun(b).done]);
  assert.equal(first.code, 0, first.out);
  assert.equal(second.code, 0, second.out);
  const [seenA, seenB] = [ollamaSeen(a), ollamaSeen(b)];
  assert.ok(seenA && seenB, "both runs reached verify launch");
  assert.notEqual(seenA.url, seenB.url);
  assert.equal(seenA.answer, "200");
  assert.equal(seenB.answer, "200");
  for (const seen of [seenA, seenB]) {
    const port = Number(new URL(seen.url).port);
    await eventually(() => status(port, "/qa/received"), (code) => code === "ECONNREFUSED", `mock Ollama on ${port} stopped`);
  }
});

test("the browse shards of ci-e2e.sh together run each browse scenario once", async () => {
  const [whole, first, second] = [browseCheckout(), browseCheckout(), browseCheckout()];
  const results = await Promise.all([ciBrowse(whole), ciBrowse(first, "1/2"), ciBrowse(second, "2/2")]);
  for (const result of results) assert.equal(result.code, 0, result.out);
  const every = ["alpha", "bravo", "charlie", "delta", "echo", "one", "settings-sandbox", "launch-mode"];
  assert.deepEqual(browsed(whole), every, "with no shard the suite runs every browse scenario");
  assert.deepEqual(browsed(first), ["alpha", "charlie", "echo", "settings-sandbox"], "the first shard runs every second scenario from the first");
  assert.deepEqual(browsed(second), ["bravo", "delta", "one", "launch-mode"], "the second shard runs the others, then launch-mode");
});

test("a browse shard of ci-e2e.sh with a failing scenario runs the rest and exits 1", async () => {
  const [first, second] = [browseCheckout(), browseCheckout()];
  const [early, last] = await Promise.all([ciBrowse(first, "1/2", { STUB_FAIL: "alpha" }), ciBrowse(second, "2/2", { STUB_FAIL: "launch-mode" })]);
  assert.equal(early.code, 1, early.out);
  assert.match(early.out, /Failed in the browse 1\/2 suite:\n {2}verify browse alpha\n/);
  assert.deepEqual(browsed(first), ["alpha", "charlie", "echo", "settings-sandbox"], "the scenarios after the failed one still run");
  assert.equal(last.code, 1, last.out);
  assert.match(last.out, /Failed in the browse 2\/2 suite:\n {2}verify browse launch-mode\n/);
});

test("ci-e2e.sh refuses a shard it cannot run before it starts anything", async () => {
  // 9223372036854775808 is one past the largest integer Bash arithmetic holds: unchecked, it wraps to a negative shard.
  for (const args of [["browse", "3/2"], ["browse", "0/2"], ["browse", "half"], ["browse", "9223372036854775808/2"], ["browse", "1/2", "2/2"], ["core", "1/2"], ["sandbox", "1/2"]]) {
    const checkout = new Checkout({ stubVerify: true });
    const result = await run("bash", [path.join(checkout.dir, "scripts/qa/ci-e2e.sh"), ...args], { cwd: checkout.dir, env: { ORBIT_VERIFY_PORT: "3230" } }).done;
    assert.equal(result.code, 2, `${args.join(" ")}: ${result.out}`);
    assert.match(result.out, /usage:/);
    assert.equal(fs.existsSync(path.join(checkout.dir, ".verify")), false, `${args.join(" ")}: nothing ran`);
  }
});

// macOS ships Bash 3.2 as bash and sh, which has no coproc. sh can be Bash 5 elsewhere, so the test names its own interpreter:
// dash where there is one, otherwise a stub that runs the script as a Bash that reports version 3.2.
function oldShell(dir: string): string[] {
  const dash = ["/bin/dash", "/usr/bin/dash"].find((candidate) => fs.existsSync(candidate));
  if (dash) return [dash];
  const stub = path.join(dir, "old-bash");
  fs.writeFileSync(
    stub,
    '#!/bin/sh\nscript=$1\nshift\nsed "s/BASH_VERSINFO/OLD_BASH_VERSINFO/g; s/BASH_VERSION/OLD_BASH_VERSION/g" "$script" | OLD_BASH_VERSINFO=3 OLD_BASH_VERSION=3.2.57 sh -s -- "$@"\n',
    { mode: 0o755 },
  );
  return [stub];
}

test("ci-e2e.sh stops with a clear message before it starts anything under a shell that is not Bash 4 or later", async () => {
  const checkout = new Checkout({ stubVerify: true });
  const [shell, ...shellArgs] = oldShell(checkout.dir);
  const result = await run(shell as string, [...shellArgs, path.join(checkout.dir, "scripts/qa/ci-e2e.sh"), "browse"], { cwd: checkout.dir, env: { ORBIT_VERIFY_PORT: "3230" } }).done;
  assert.equal(result.code, 2, result.out);
  assert.match(result.out, /needs Bash 4 or later/);
  assert.equal(fs.existsSync(path.join(checkout.dir, ".verify")), false, "nothing ran");
});

test("ci-e2e.sh stops its mock Ollama when it is interrupted or terminated", async () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const checkout = new Checkout({ stubVerify: true });
    const ci = ciRun(checkout, { STUB_HOLD: "1" }, true);
    const seen = await eventually(() => ollamaSeen(checkout), Boolean, "verify launch ran", 10_000);
    assert.ok(seen);
    process.kill(-(ci.child.pid as number), signal);
    const result = await ci.done;
    assert.notEqual(result.code, 0, `${signal}: ${result.out}`);
    const port = Number(new URL(seen.url).port);
    await eventually(() => status(port, "/qa/received"), (code) => code === "ECONNREFUSED", `${signal}: mock Ollama on ${port} stopped`);
  }
});

test("teardown awaits tracked children and detached fixture processes before removing checkout directories", async () => {
  const checkout = new Checkout();
  let trackedSettled = false;
  const tracked = run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: checkout.dir });
  tracked.done.then(() => {
    trackedSettled = true;
  });

  const launcher = run(
    process.execPath,
    [
      "-e",
      `const { spawn } = require("node:child_process");
const worker = spawn(process.execPath, ["-e", 'const http = require("node:http"); const server = http.createServer((_req, res) => res.end("ok")); server.listen(0, "127.0.0.1", () => console.log(process.pid + " " + server.address().port));'], { cwd: process.cwd(), detached: true, stdio: ["ignore", "pipe", "ignore"] });
let buf = "";
worker.stdout.on("data", (chunk) => {
  buf += chunk.toString();
  const nl = buf.indexOf("\\n");
  if (nl === -1) return;
  process.stdout.write(buf.slice(0, nl + 1));
  worker.stdout.destroy();
  worker.unref();
  process.exit(0);
});`,
    ],
    { cwd: checkout.dir },
  );
  const launched = await launcher.done;
  assert.equal(launched.code, 0, launched.out);
  const [detachedPid, detachedPort] = launched.out.trim().split(" ").map(Number);
  assert.ok(detachedPid > 0 && detachedPort > 0, `unexpected launcher output: ${launched.out}`);
  assert.equal(await status(detachedPort, "/"), 200);

  await teardown([checkout], [tracked]);

  assert.equal(trackedSettled, true, "tracked child done promise settled before teardown returned");
  assert.equal(tracked.child.signalCode, "SIGKILL");
  assert.equal(host.startTime(detachedPid), "", "detached fixture process stopped before teardown returned");
  assert.deepEqual(pidsUnder(checkout.dir), []);
  assert.equal(await status(detachedPort, "/"), "ECONNREFUSED");
  assert.equal(fs.existsSync(checkout.dir), false);
});
