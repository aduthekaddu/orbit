#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { hashPassword } from "better-auth/crypto";
import { ownerFromEnv, parseSandboxOwner } from "../../../src/lib/sandbox/owner.mjs";
import { connectProvider } from "../../../scripts/qa/connect-provider.mjs";
import { processLookup } from "./process-lookup.mjs";

const lookup = selectLookup();
const PORT = parsePort(process.env.ORBIT_VERIFY_PORT);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MOCK_MODEL = "mock-genui";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../../..");
const verifyDir = path.join(repoRoot, ".verify");
const sandbox = path.join(verifyDir, "sandbox");
const statePath = path.join(verifyDir, "server.json");
const logPath = path.join(verifyDir, "server.log");
const serverLockPath = path.join(verifyDir, "server.lock.db");
const mockStatePath = path.join(verifyDir, "mock.json");
const mockLogPath = path.join(verifyDir, "mock.log");
const mockLockPath = path.join(verifyDir, "mock.lock.db");
const mockScript = path.join(repoRoot, "scripts/qa/mock-provider.mjs");
const scenarioDir = path.join(scriptDir, "scenarios");
const evidenceRoot = path.join(verifyDir, "evidence");

const VERIFY_EMAIL = "verify@orbit.local";
const VERIFY_PASSWORD = "orbit-verify-pass";
const MEMBER_EMAIL = "member@orbit.local";
const MEMBER_PASSWORD = "orbit-member-pass";
const FAKE_KEY = "test-key-not-real";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function selectLookup() {
  try {
    return processLookup();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function parsePort(value) {
  if (value === undefined || value === "") return 3210;
  const port = /^\d+$/.test(value) ? Number(value) : 0;
  if (port < 1 || port > 65535) fail(`ORBIT_VERIFY_PORT must be a whole number from 1 to 65535. Got "${value}".`);
  // The mocks bind port 0, and the OS picks those ports from this range. A port outside it is never handed out.
  const [low, high] = lookup.automaticPortRange() ?? [0, -1];
  if (port >= low && port <= high) {
    fail(`ORBIT_VERIFY_PORT=${port} is inside the range ${low}-${high} that the OS hands to any program asking for a free port, so a mock could take it before Orbit binds it. Pick a port outside that range, such as 3230.`);
  }
  return port;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A process group can end between the check that it runs and the signal.
function killGroup(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

// A launch killed mid-write leaves a truncated file. Treat it as no state so cleanup still runs.
function readState(file = statePath) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function cwdOf(pid) {
  return lookup.cwd(pid) ?? "unknown";
}

// server.json holds the identity of the launch: the server's pid, start time and process group, and once the server is
// ready, each listener that served the port, by pid and start time. Launch, doctor and cleanup use two rules, and a lookup
// that cannot tell gives no start time, group or cwd, so the answer is no.
// The server is ours while the recorded pid runs with the recorded start time and group, and its cwd is the sandbox.
function ownServer(state) {
  return Boolean(state?.startTime) && validPid(state.group)
    && lookup.startTime(state.pid) === state.startTime && lookup.group(state.pid) === state.group && lookup.cwd(state.pid) === sandbox;
}

// After the server's leader exits, a process group keeps its number while any member runs, but the number can be reused
// once all have exited. So a listener is ours only when it is a recorded listener with its recorded start time, in the recorded group, with the sandbox as cwd.
function ownListeners(state, port = state.port) {
  const recorded = Array.isArray(state.listeners) ? state.listeners : [];
  if (!validPid(state.group) || recorded.length === 0) return [];
  return lookup.listeners(port).filter((pid) => {
    const known = recorded.find((entry) => entry?.pid === pid);
    return Boolean(known?.startTime) && lookup.startTime(pid) === known.startTime && lookup.group(pid) === state.group && lookup.cwd(pid) === sandbox;
  });
}

function notOurServer(state) {
  return state.startTime
    ? `pid ${state.pid} is not the sandbox server. Not killing it.`
    : `server.json has no start time for pid ${state.pid}, so it cannot be confirmed as the sandbox server. Not killing it.`;
}

// npm starts Next.js in its process group, so the server serves the port when a listener on it is in that group.
function serving(serverPid, port = PORT, listeners = lookup.listeners(port)) {
  return validPid(serverPid) && listeners.some((pid) => lookup.group(pid) === serverPid);
}

function linkIntoSandbox(name) {
  const source = path.join(repoRoot, name);
  if (!fs.existsSync(source)) return;
  fs.symlinkSync(source, path.join(sandbox, name));
}

function makeSandbox() {
  fs.mkdirSync(verifyDir, { recursive: true });
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(path.join(sandbox, "data"), { recursive: true });
  for (const name of ["package.json", "package-lock.json", "node_modules", ".next", "drizzle", "next.config.ts", "public"]) {
    linkIntoSandbox(name);
  }
}

function redact(text) {
  let out = text;
  for (const value of [process.env.ORBIT_API_KEY, process.env.BETTER_AUTH_SECRET, VERIFY_PASSWORD, MEMBER_PASSWORD, FAKE_KEY]) {
    if (value) out = out.split(value).join("[redacted]");
  }
  return out.replace(/(\/(?:invite|s)\/)[a-zA-Z0-9_-]{43}(?![a-zA-Z0-9_-])/g, "$1[redacted]");
}

async function request(urlPath, { method = "GET", json, cookies, redirect = "manual" } = {}) {
  const headers = new Headers();
  headers.set("origin", ORIGIN);
  if (json !== undefined) headers.set("content-type", "application/json");
  if (cookies && cookies.size > 0) {
    headers.set("cookie", [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; "));
  }
  const response = await fetch(`${ORIGIN}${urlPath}`, {
    method,
    headers,
    body: json !== undefined ? JSON.stringify(json) : undefined,
    redirect,
  });
  if (cookies && typeof response.headers.getSetCookie === "function") {
    for (const entry of response.headers.getSetCookie()) {
      const pair = entry.split(";")[0] ?? "";
      const index = pair.indexOf("=");
      if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
  return {
    status: response.status,
    location: response.headers.get("location"),
    retryAfter: Number(response.headers.get("x-retry-after")) || 0,
    text: await response.text(),
  };
}

function portInUse(pid) {
  return `port ${PORT} is in use by pid ${pid} cwd ${cwdOf(pid)}. Stop that server before launch.`;
}

async function waitReady(serverPid) {
  const deadline = Date.now() + 45_000;
  let last = "the server has not bound the port";
  while (Date.now() < deadline) {
    const listeners = lookup.listeners(PORT);
    if (!lookup.startTime(serverPid)) {
      const [listener] = listeners;
      throw new Error(listener ? portInUse(listener) : `server pid ${serverPid} exited before it was ready. Log: ${logPath}`);
    }
    // Only the launched server's own listener can make this launch ready.
    if (serving(serverPid, PORT, listeners)) {
      try {
        const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
        // The sandbox server listens on loopback, so plain http is intended.
        const response = await fetch(`${ORIGIN}/api/setup`, { signal }); // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request
        const text = await response.text();
        if (response.ok) {
          const body = JSON.parse(text);
          if (typeof body.signupOpen === "boolean" && serving(serverPid)) return body;
        }
        last = `status ${response.status}`;
      } catch (error) {
        last = error instanceof Error ? error.name : "fetch failed";
      }
    }
    await sleep(250);
  }
  throw new Error(`GET /api/setup did not report signupOpen within 45s. Last result: ${last}. Log: ${logPath}`);
}

function assertOurServer() {
  const state = readState();
  if (!ownServer(state) || !serving(state.pid)) {
    fail(`sandbox server is not up on ${ORIGIN}. Run launch, then doctor.`);
  }
}

// launch --mock passes the mock's Anthropic base URL, so Anthropic connections in the sandbox never reach the real API.
async function launchServer(anthropicBaseUrl = "") {
  const state = readState();
  if (ownServer(state)) {
    if (state.port !== PORT) {
      fail(`port mismatch. Running=${state.port} requested=${PORT}. Run node .agents/skills/verify-orbit/verify.mjs cleanup, then launch again with ORBIT_VERIFY_PORT=${PORT}, or set ORBIT_VERIFY_PORT=${state.port} to keep using the running server.`);
    }
    const sandboxEnabled = process.env.ORBIT_SANDBOX === "on";
    if (state.sandboxEnabled !== sandboxEnabled) {
      const runningMode = typeof state.sandboxEnabled === "boolean" ? state.sandboxEnabled ? "on" : "off" : "unknown";
      fail(`sandbox mode mismatch. Running=${runningMode} requested=${sandboxEnabled ? "on" : "off"}. Run node .agents/skills/verify-orbit/verify.mjs cleanup, then launch again with ORBIT_SANDBOX=${sandboxEnabled ? "on" : "off"}.`);
    }
    const ollamaUrl = process.env.ORBIT_OLLAMA_URL ?? "";
    if ((state.ollamaUrl ?? "") !== ollamaUrl) {
      fail(`ollama url mismatch. Run node .agents/skills/verify-orbit/verify.mjs cleanup, then launch again.`);
    }
    if ((state.publicUrl ?? "") !== publicUrlEnv()) {
      fail(`public url mismatch. Run node .agents/skills/verify-orbit/verify.mjs cleanup, then launch again.`);
    }
    if (anthropicBaseUrl && (state.anthropicBaseUrl ?? "") !== anthropicBaseUrl) {
      fail(`anthropic base url mismatch. Running=${state.anthropicBaseUrl || "none"} requested=${anthropicBaseUrl}. Run node .agents/skills/verify-orbit/verify.mjs cleanup, then launch --mock again.`);
    }
    const owner = ownerFromEnv();
    if (!state.sandboxOwner || owner && state.sandboxOwner !== owner) {
      fail(`sandbox owner mismatch. Running=${state.sandboxOwner ?? "unknown"} requested=${owner ?? "any"}. Run node .agents/skills/verify-orbit/verify.mjs cleanup, then launch again.`);
    }
    await waitReady(state.pid);
    console.log(`already running pid=${state.pid} origin=${ORIGIN}`);
  } else {
    await startServer(anthropicBaseUrl);
  }
}

function publicUrlEnv() {
  return process.env.ORBIT_PUBLIC_URL?.trim() ?? "";
}

async function startServer(anthropicBaseUrl) {
  const listeners = lookup.listeners(PORT);
  if (listeners.length > 0) {
    fail(portInUse(listeners[0]));
  }
  if (!fs.existsSync(path.join(repoRoot, ".next"))) {
    fail("missing .next. Run npm run build in the repo before launch.");
  }
  makeSandbox();
  const logFd = fs.openSync(logPath, "w");
  const sandboxEnabled = process.env.ORBIT_SANDBOX === "on";
  // Scenarios and leftover checks find this server's sandbox containers by this owner.
  const sandboxOwner = ownerFromEnv() ?? parseSandboxOwner(`verify-${crypto.randomUUID()}`);
  const child = spawn("npm", ["start", "--", "-p", String(PORT), "-H", "127.0.0.1"], {
    cwd: sandbox,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      USER: process.env.USER ?? "",
      LANG: process.env.LANG || "C.UTF-8",
      TMPDIR: process.env.TMPDIR || "/tmp",
      NODE_ENV: "production",
      BETTER_AUTH_URL: ORIGIN,
      ORBIT_TRUSTED_ORIGINS: `${ORIGIN},http://localhost:${PORT}`,
      ORBIT_SANDBOX: sandboxEnabled ? "on" : "off",
      ORBIT_SANDBOX_OWNER: sandboxOwner,
      ORBIT_GITHUB_MCP_FIXTURE: "1",
      DOCKER_HOST: process.env.DOCKER_HOST ?? "unix:///var/run/docker.sock",
      ...(process.env.ORBIT_OLLAMA_URL ? { ORBIT_OLLAMA_URL: process.env.ORBIT_OLLAMA_URL } : {}),
      ...(publicUrlEnv() ? { ORBIT_PUBLIC_URL: publicUrlEnv() } : {}),
      ...(anthropicBaseUrl ? { ORBIT_ANTHROPIC_BASE_URL: anthropicBaseUrl, ORBIT_PROVIDER_FIXTURE: "1" } : {}),
    },
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  fs.closeSync(logFd);
  await once(child, "spawn");
  child.unref();
  try {
    // The child leads its own process group, because it is spawned detached.
    const record = { pid: child.pid, group: child.pid, startTime: lookup.startTime(child.pid), port: PORT, sandbox, origin: ORIGIN, sandboxEnabled, sandboxOwner, ollamaUrl: process.env.ORBIT_OLLAMA_URL ?? "", publicUrl: publicUrlEnv(), anthropicBaseUrl };
    fs.writeFileSync(statePath, JSON.stringify(record, null, 2));
    const ready = await waitReady(child.pid);
    const listeners = lookup.listeners(PORT).filter((pid) => lookup.group(pid) === child.pid).map((pid) => ({ pid, startTime: lookup.startTime(pid) })).filter((entry) => entry.startTime);
    const draft = `${statePath}.${process.pid}.tmp`;
    fs.writeFileSync(draft, JSON.stringify({ ...record, listeners }, null, 2));
    fs.renameSync(draft, statePath);
    console.log(`ready origin=${ORIGIN} pid=${child.pid} signupOpen=${ready.signupOpen ? "yes" : "no"}`);
  } catch (error) {
    killGroup(child.pid, "SIGTERM");
    if (!lookup.startTime(child.pid)) fs.rmSync(statePath, { force: true });
    throw error;
  }
}

function validPid(pid) {
  return Number.isInteger(pid) && pid > 0;
}

// Previous verify.mjs versions wrote { pid, port } without startTime. Verify the live process is this checkout's mock
// before stopping it, and bind its current start time so wait and SIGKILL cannot hit a recycled pid.
function legacyMock(state) {
  if (!state || state.startTime || !validPid(state.pid)) return { status: "none" };
  const started = lookup.startTime(state.pid);
  if (!started) return { status: "none" };
  // Only a lookup that keeps arguments apart can tell the mock from a command line that mentions its script.
  if (!lookup.hasArgument) return { status: "unconfirmed", pid: state.pid };
  const isMock = lookup.hasArgument(state.pid, mockScript);
  if (isMock === null || lookup.startTime(state.pid) !== started) return { status: "none" };
  if (!isMock) return { status: "foreign", pid: state.pid };
  return { status: "running", mock: { pid: state.pid, startTime: started, port: state.port } };
}

async function stopRunningMock(mock) {
  if (!isRunning(mock)) return;
  killGroup(mock.pid, "SIGTERM");
  const deadline = Date.now() + 5_000;
  while (isRunning(mock) && Date.now() < deadline) await sleep(100);
  if (isRunning(mock)) {
    killGroup(mock.pid, "SIGKILL");
    const killDeadline = Date.now() + 2_000;
    while (isRunning(mock) && Date.now() < killDeadline) await sleep(50);
  }
  if (isRunning(mock)) {
    throw new Error(`mock provider pid ${mock.pid} did not stop.`);
  }
}

// mock.json is published once, with pid, start time and port together. It names our mock only while that process runs.
function isRunning(mock) {
  return Boolean(mock?.startTime) && lookup.startTime(mock.pid) === mock.startTime;
}

function runningMock() {
  const mock = readState(mockStatePath);
  return isRunning(mock) ? mock : null;
}

function mockUrl() {
  const mock = runningMock();
  if (!mock) throw new Error("no mock provider runs for this checkout. Run node .agents/skills/verify-orbit/verify.mjs launch --mock.");
  return `http://127.0.0.1:${mock.port}/v1`;
}

// The mock's first stdout line names the port it bound. Read it from this child's own pipe.
function readyLine(child, pattern, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const finish = (error, match) => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("close", onClose);
      child.off("error", onError);
      if (error) reject(error);
      else resolve(match);
    };
    const onData = (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end === -1) return;
      const line = buffer.slice(0, end);
      const match = pattern.exec(line);
      finish(match ? null : new Error(`first line was "${line}"`), match);
    };
    const onClose = (code) => finish(new Error(`closed its output (exit ${code ?? "on a signal"}) before its ready line`));
    const onError = (error) => finish(error);
    const timer = setTimeout(() => finish(new Error(`printed no ready line within ${timeoutMs} ms`)), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", onData);
    child.once("close", onClose);
    child.once("error", onError);
  });
}

function isSqliteBusy(error) {
  const code = error?.code;
  return code === "SQLITE_BUSY" || code === "SQLITE_BUSY_SNAPSHOT" || /database is locked/i.test(String(error?.message ?? error));
}

// The OS owns SQLite's exclusive lock, so a killed holder releases it when the process exits.
async function withLock(lockPath, run, timeoutMs = 30_000) {
  fs.mkdirSync(verifyDir, { recursive: true });
  const sqlite = new Database(lockPath);
  const deadline = Date.now() + timeoutMs;
  try {
    sqlite.pragma("busy_timeout = 0");
    for (;;) {
      try {
        sqlite.exec("BEGIN EXCLUSIVE");
        break;
      } catch (error) {
        if (!isSqliteBusy(error)) throw error;
        if (Date.now() >= deadline) throw new Error(`timed out waiting for lock at ${lockPath}`);
        await sleep(25);
      }
    }
    try {
      return await run();
    } finally {
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // Already closed or ended.
      }
    }
  } finally {
    sqlite.close();
  }
}

async function spawnMock() {
  let child = null;
  const draft = `${mockStatePath}.${process.pid}`;
  const stopChild = () => {
    if (child) killGroup(child.pid, "SIGTERM");
  };
  // The mock is detached, so a signal to this process does not reach it. Until its record is published, stop it here.
  const onSignal = (signal) => {
    stopChild();
    fs.rmSync(draft, { force: true });
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const logFd = fs.openSync(mockLogPath, "a");
    child = spawn(process.execPath, [mockScript], {
      env: { PATH: process.env.PATH ?? "", MOCK_MODEL },
      detached: true,
      stdio: ["ignore", "pipe", logFd],
    });
    fs.closeSync(logFd);
    const match = await readyLine(child, /^mock provider on http:\/\/127\.0\.0\.1:(\d+)\/v1 model=\S+$/, 10_000).catch((error) => {
      throw new Error(`mock provider ${error.message}`);
    });
    // The mock's later stdout lines go nowhere. Its requests are in .verify/mock-requests.jsonl.
    child.stdout.destroy();
    child.unref();
    const mock = { pid: child.pid, startTime: lookup.startTime(child.pid), port: Number(match[1]) };
    if (!mock.startTime) throw new Error("mock provider exited right after printing its port");
    // Write to a sibling draft, then rename into place so readers only ever see a complete record.
    fs.writeFileSync(draft, JSON.stringify(mock, null, 2));
    fs.renameSync(draft, mockStatePath);
    child = null;
    console.log(`mock ready pid=${mock.pid} base=http://127.0.0.1:${mock.port}/v1 model=${MOCK_MODEL}`);
    return mock;
  } catch (error) {
    stopChild();
    throw error;
  } finally {
    fs.rmSync(draft, { force: true });
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

async function startMock() {
  try {
    return await withLock(mockLockPath, async () => {
      const state = readState(mockStatePath);
      if (isRunning(state)) {
        console.log(`mock already running pid=${state.pid}`);
        return state;
      }
      const legacy = legacyMock(state);
      if (legacy.status === "running") {
        await stopRunningMock(legacy.mock);
      }
      fs.rmSync(mockStatePath, { force: true });
      return await spawnMock();
    });
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}. Log: ${mockLogPath}`);
  }
}

function mockProvider(baseUrl) {
  return { label: "Mock", baseUrl, apiKey: FAKE_KEY, model: MOCK_MODEL, effort: "low" };
}

function signedSend(cookies) {
  return (urlPath, init) => request(urlPath, { ...init, cookies });
}

// Reuses a connection to this mock, so a second launch adds none.
async function connectMock(mock) {
  const cookies = await signInVerify();
  try {
    const { connection } = await connectProvider(signedSend(cookies), mockProvider(`http://127.0.0.1:${mock.port}/v1`));
    console.log(`connection kind=${connection.kind} model=${MOCK_MODEL} keySet=yes`);
  } catch (error) {
    fail(`connecting the mock failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function stopMock() {
  if (!fs.existsSync(verifyDir)) return;
  try {
    await withLock(mockLockPath, async () => {
      const state = readState(mockStatePath);
      if (isRunning(state)) {
        await stopRunningMock(state);
      } else {
        const legacy = legacyMock(state);
        if (legacy.status === "foreign") {
          // A leftover previous-format record can name a recycled pid. Do not kill that process.
          // Drop the record so cleanup can still stop the server and sandbox.
          console.log(`pid ${legacy.pid} is not the mock provider. Not killing it. Dropping the leftover mock record.`);
        } else if (legacy.status === "unconfirmed") {
          console.log(`pid ${legacy.pid} has no start time on record, so it cannot be confirmed as the mock provider. Not killing it. Dropping the leftover mock record.`);
        } else if (legacy.status === "running") {
          await stopRunningMock(legacy.mock);
        }
      }
      fs.rmSync(mockStatePath, { force: true });
      fs.rmSync(mockLogPath, { force: true });
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function doctor() {
  const state = readState();
  if (!state) fail("no server.json. Run launch first.");
  if (!lookup.startTime(state.pid)) fail(`pid ${state.pid} is not running.`);
  if (!ownServer(state)) fail(notOurServer(state));
  if (!serving(state.pid)) fail(`nothing from the sandbox is listening on ${ORIGIN}.`);
  // The sandbox server listens on loopback, so plain http is intended.
  return fetch(`${ORIGIN}/api/setup`).then(async (response) => { // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request
    const text = await response.text();
    if (!response.ok) fail(`GET /api/setup status ${response.status}`);
    const body = JSON.parse(text);
    if (typeof body.signupOpen !== "boolean") fail("GET /api/setup has no signupOpen boolean.");
    const dbPath = path.join(sandbox, "data", "orbit.db");
    console.log(`origin ${ORIGIN}`);
    console.log(`pid ${state.pid}`);
    console.log(`cwd ${sandbox}`);
    console.log(`signupOpen ${body.signupOpen ? "yes" : "no"}`);
    console.log(`db ${fs.existsSync(dbPath) ? "yes" : "no"}`);
    console.log("doctor ok");
  });
}

async function waitForStopped(pid, port, timeoutMs) {
  const stopped = () => !alive(pid) && lookup.listeners(port).length === 0;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stopped()) return true;
    await sleep(100);
  }
  return stopped();
}

// Cleanup stops the recorded server, so it waits on the recorded port even when ORBIT_VERIFY_PORT now names another.
async function stopServer() {
  const state = readState();
  if (!state) {
    const orphans = lookup.listeners(PORT).filter((pid) => lookup.cwd(pid) === sandbox);
    if (orphans.length > 0) fail(`server.json is missing or unreadable, but pid ${orphans.join(", ")} still serves the sandbox. Stop it, then run cleanup again.`);
    return;
  }
  if (!ownServer(state) && alive(state.pid)) {
    fail(notOurServer(state));
  }
  const signalable = () => ownServer(state) || ownListeners(state).length > 0;
  if (signalable()) {
    killGroup(state.group, "SIGTERM");
  } else {
    const held = lookup.listeners(state.port);
    if (held.length > 0) {
      fail(`port ${state.port} is held by pid ${held.map((pid) => `${pid} cwd ${cwdOf(pid)}`).join(", ")}. Nothing on record shows this checkout's launch started it. Not killing it.`);
    }
  }
  let stopped = await waitForStopped(state.pid, state.port, 5_000);
  if (!stopped && signalable()) {
    killGroup(state.group, "SIGKILL");
    stopped = await waitForStopped(state.pid, state.port, 5_000);
  }
  if (!stopped) {
    const listeners = lookup.listeners(state.port).map((pid) => `${pid} cwd ${cwdOf(pid)}`);
    fail(
      `server did not stop. pid ${state.pid} alive=${alive(state.pid) ? "yes" : "no"} listeners ${listeners.join(", ") || "none"}. Sandbox left in place.`,
    );
  }
}

// A lookup that fails leaves the answer unknown, so cleanup stops there and keeps the sandbox.
function stopUnknown(error) {
  fail(`${error instanceof Error ? error.message : String(error)}. Sandbox left in place.`);
}

async function cleanup() {
  try {
    await stopMock();
    await stopServer();
  } catch (error) {
    stopUnknown(error);
  }
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.rmSync(statePath, { force: true });
  fs.rmSync(logPath, { force: true });
  console.log(`cleanup done. evidence remains at ${evidenceRoot}`);
}

function writeEvidence(name, lines) {
  const dir = path.join(evidenceRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "summary.txt");
  fs.writeFileSync(file, `${lines.map(redact).join("\n")}\n`);
  console.log(`evidence ${file}`);
  return file;
}

async function signInVerify() {
  const cookies = new Map();
  const setup = await request("/api/setup", { cookies });
  const open = JSON.parse(setup.text).signupOpen === true;
  if (open) {
    const created = await request("/api/auth/sign-up/email", {
      method: "POST",
      cookies,
      json: { name: "Verify", email: VERIFY_EMAIL, password: VERIFY_PASSWORD },
    });
    if (created.status !== 200) fail(`signup status ${created.status}`);
    return cookies;
  }
  await signInAccount({ email: VERIFY_EMAIL, password: VERIFY_PASSWORD }, cookies);
  return cookies;
}

async function signInAccount(credentials, cookies = new Map()) {
  // better-auth allows 3 sign-ins per 10 seconds, and back-to-back browse runs reach that.
  let signed = { status: 429, retryAfter: 0 };
  for (let attempt = 0; attempt < 3 && signed.status === 429; attempt += 1) {
    if (attempt > 0) await sleep((signed.retryAfter || 10) * 1000);
    signed = await request("/api/auth/sign-in/email", { method: "POST", cookies, json: credentials });
  }
  if (signed.status !== 200) throw new Error(`sign-in status ${signed.status} for ${credentials.email}. Use an empty sandbox.`);
  return cookies;
}

// The saved base URL is encrypted, so the admin's own list names the connection to the running mock.
async function adminMockConnectionId(mockBaseUrl) {
  const listed = await request("/api/connections", { cookies: await signInVerify() });
  if (listed.status !== 200) throw new Error(`GET /api/connections returned ${listed.status}.`);
  const wanted = mockBaseUrl.replace(/\/+$/, "");
  const mock = JSON.parse(listed.text).find((item) => item.kind === "openai-compatible" && item.label === "Mock" && item.baseUrl.replace(/\/+$/, "") === wanted);
  if (!mock) throw new Error("The mock connection is missing. Run launch --mock first.");
  return mock.id;
}

async function seedMember({ id = crypto.randomUUID(), email = MEMBER_EMAIL, password = MEMBER_PASSWORD, mockBaseUrl } = {}) {
  assertOurServer();
  const passwordHash = await hashPassword(password);
  const mockConnectionId = mockBaseUrl ? await adminMockConnectionId(mockBaseUrl) : null;
  assertOurServer();
  const sandboxPath = fs.realpathSync(sandbox);
  const dbPath = fs.realpathSync(path.join(sandbox, "data", "orbit.db"));
  if (!dbPath.startsWith(sandboxPath + path.sep)) throw new Error("The database is outside the verify sandbox.");
  const database = new Database(dbPath, { fileMustExist: true });
  try {
    database.pragma("foreign_keys = ON");
    database.transaction(() => {
      const admin = database.prepare("SELECT id, role FROM user WHERE email = ?").get(VERIFY_EMAIL);
      if (admin?.role !== "admin") throw new Error("The verify admin is missing. Run launch --mock first.");
      const member = database.prepare("SELECT role FROM user WHERE email = ?").get(email);
      if (member) {
        if (member.role !== "member") throw new Error("The verify member has the wrong role.");
        return;
      }
      database.prepare("INSERT INTO user (id, email, name, email_verified, role) VALUES (?, ?, 'Member', 1, 'member')")
        .run(id, email);
      database.prepare("INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)")
        .run(crypto.randomUUID(), id, id, passwordHash);
      if (mockConnectionId) {
        // Give the fixture its own connection to the running mock, even in Personal mode.
        const copied = database.prepare(`
          INSERT INTO provider_connections (id, user_id, kind, label, base_url_ciphertext, api_key_ciphertext, created_at)
          SELECT ?, ?, kind, label, base_url_ciphertext, api_key_ciphertext, ?
          FROM provider_connections
          WHERE user_id = ? AND id = ?
        `).run(crypto.randomUUID(), id, Date.now(), admin.id, mockConnectionId);
        if (copied.changes !== 1) throw new Error("The mock connection is missing. Run launch --mock first.");
      }
    }).immediate();
  } finally {
    database.close();
  }
  return { email, password };
}

async function driveSignup() {
  assertOurServer();
  const lines = [];
  const cookies = new Map();
  const beforeSetup = await request("/api/setup");
  const openBefore = beforeSetup.status === 200 && JSON.parse(beforeSetup.text).signupOpen === true;
  lines.push(`setup before signup open ${openBefore ? "yes" : "no"}`);
  // Nobody can sign in to an instance with no account, so its sign-in page sends the visitor to signup.
  const firstVisit = await request("/login");
  lines.push(`login before signup status ${firstVisit.status} location ${firstVisit.location ?? "none"}`);
  if (firstVisit.status !== 307 || firstVisit.location !== "/signup") {
    writeEvidence("signup", lines);
    fail("/login on an instance with no account did not redirect to /signup");
  }
  const page = await request("/signup");
  lines.push(`signup page status ${page.status}`);
  lines.push(`signup page has Create account ${page.text.includes("Create account") ? "yes" : "no"}`);
  if (page.status !== 200 || !page.text.includes("Create account")) {
    writeEvidence("signup", lines);
    fail("signup page is not usable");
  }
  // Before the first account, /login only leads back to this form, so the form offers no Sign in link.
  const loopsBack = page.text.includes('href="/login"');
  lines.push(`signup page links to /login before the first account ${loopsBack ? "yes" : "no"}`);
  if (loopsBack) {
    writeEvidence("signup", lines);
    fail("the first-run signup form links to /login, which redirects back to it");
  }
  const created = await request("/api/auth/sign-up/email", {
    method: "POST",
    cookies,
    json: { name: "Verify", email: VERIFY_EMAIL, password: VERIFY_PASSWORD },
  });
  lines.push(`signup status ${created.status}`);
  if (created.status !== 200) {
    writeEvidence("signup", lines);
    fail(`signup status ${created.status}`);
  }
  const afterSetup = await request("/api/setup");
  const closedAfter = afterSetup.status === 200 && JSON.parse(afterSetup.text).signupOpen === false;
  lines.push(`setup after signup open ${closedAfter ? "no" : "not confirmed closed"}`);
  // With no chats, / redirects to a draft at /c/<id>?new. The chats row appears with the first message.
  const home = await request("/", { cookies });
  lines.push(`home status ${home.status}`);
  lines.push(`home location ${home.location ?? "none"}`);
  const target = new URL(home.location ?? "/", ORIGIN);
  const chatPath = `${target.pathname}${target.search}`;
  const draft = /^\/c\/[0-9a-f-]{36}$/.test(target.pathname) && target.searchParams.has("new");
  lines.push(`home opens a draft ${draft ? "yes" : "no"}`);
  if ((home.status !== 307 && home.status !== 302) || !draft) {
    writeEvidence("signup", lines);
    fail("home did not redirect to a draft chat at /c/<id>?new");
  }
  const chatPage = await request(chatPath, { cookies });
  lines.push(`chat page status ${chatPage.status}`);
  lines.push(`chat page has Ask anything ${chatPage.text.includes("Ask anything") ? "yes" : "no"}`);
  const listed = await request("/api/chats", { cookies });
  let count = 0;
  try {
    count = JSON.parse(listed.text).chats?.length ?? 0;
  } catch {
    count = 0;
  }
  lines.push(`chats status ${listed.status}`);
  lines.push(`chats count ${count}`);
  const loggedOut = await request("/api/chats");
  lines.push(`logged out chats status ${loggedOut.status}`);
  const dbPath = path.join(sandbox, "data", "orbit.db");
  const sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
  const users = sqlite.prepare("select role from user").all();
  const chats = sqlite.prepare("select count(*) as n from chats").get().n;
  sqlite.close();
  lines.push(`db users ${users.length}, first role ${users[0]?.role ?? "none"}`);
  lines.push(`db chats ${chats}`);
  const again = await request("/api/auth/sign-up/email", {
    method: "POST",
    json: { name: "Other", email: "other@orbit.local", password: VERIFY_PASSWORD },
  });
  lines.push(`second signup status ${again.status}`);
  writeEvidence("signup", lines);
  if (chatPage.status !== 200 || !chatPage.text.includes("Connect a provider")) fail("draft page does not show the provider form");
  if (listed.status !== 200 || count !== 0) fail(`chat list has ${count} chats before the first message`);
  if (loggedOut.status !== 401) fail(`logged out chats status ${loggedOut.status}`);
  if (!openBefore || !closedAfter) fail("GET /api/setup did not close signup after the first account");
  if (users.length !== 1 || users[0]?.role !== "admin" || chats !== 0) fail("expected one admin account and no saved chats");
  if (again.status !== 403) fail(`second signup status ${again.status}`);
  console.log("drive signup passed");
}

async function driveSettings() {
  assertOurServer();
  const mock = await startMock();
  const baseUrl = `http://127.0.0.1:${mock.port}/v1`;
  const cookies = await signInVerify();
  const send = signedSend(cookies);
  const body = (response) => {
    try {
      return JSON.parse(response.text);
    } catch {
      return {};
    }
  };
  const responses = [];
  const track = async (urlPath, init) => {
    const response = await send(urlPath, init);
    responses.push(response.text);
    return response;
  };
  const before = body(await track("/api/preferences/model"));
  const unreachable = await track("/api/connections", {
    method: "POST",
    json: { kind: "openai-compatible", label: "Unreachable", baseUrl: `http://127.0.0.1:${PORT}/no-provider/v1`, apiKey: FAKE_KEY },
  });
  const saved = await track("/api/connections", {
    method: "POST",
    json: { kind: "openai-compatible", label: "Drive", baseUrl, apiKey: FAKE_KEY },
  });
  const connection = body(saved);
  const id = connection.id ?? "none";
  const listed = await track("/api/connections");
  // Default model shows only once a connection exists.
  const page = await request("/settings", { cookies });
  const listedIds = Array.isArray(body(listed)) ? body(listed).map((item) => item.id) : [];
  const models = await track(`/api/connections/${id}/models`);
  const modelIds = (body(models).models ?? []).map((model) => model.id);
  const renamed = await track(`/api/connections/${id}`, { method: "PATCH", json: { label: "Drive renamed" } });
  const moved = await track(`/api/connections/${id}`, { method: "PATCH", json: { baseUrl: `${baseUrl.replace(/\/v1$/, "")}/other/v1` } });
  const afterMove = body(await track("/api/connections")).find?.((item) => item.id === id);
  const defaults = await track("/api/preferences/model", { method: "PUT", json: { connectionId: id, model: MOCK_MODEL, effort: "high" } });
  const badEffort = await track("/api/preferences/model", { method: "PUT", json: { connectionId: id, model: MOCK_MODEL, effort: "turbo" } });
  const settings = await track("/api/settings");
  const adminSettings = await track("/api/admin/settings");
  const removed = await track(`/api/connections/${id}`, { method: "DELETE" });
  const afterDelete = body(await track("/api/connections"));
  const urlCredential = `verify-url-credential-${crypto.randomUUID()}`;
  const credentialSaved = await track("/api/connections", {
    method: "POST",
    json: { kind: "openai-compatible", label: "Drive URL credential", baseUrl: `${baseUrl}?api-key=${urlCredential}`, apiKey: FAKE_KEY },
  });
  const credentialId = body(credentialSaved).id ?? "none";
  const credentialShown = body(await track("/api/connections")).find?.((item) => item.id === credentialId)?.baseUrl ?? "none";
  const credentialModels = await track(`/api/connections/${credentialId}/models`);
  const dataDir = path.join(sandbox, "data");
  const dbHas = (secret) => ["orbit.db", "orbit.db-wal"].some((name) => {
    const file = path.join(dataDir, name);
    return fs.existsSync(file) && fs.readFileSync(file).includes(secret);
  });
  const credentialStillSaved = body(await track("/api/connections")).some?.((item) => item.id === credentialId) ?? false;
  const dbHasKey = dbHas(FAKE_KEY);
  const dbHasUrlCredential = dbHas(urlCredential);
  const credentialRemoved = await send(`/api/connections/${credentialId}`, { method: "DELETE" });
  const defaultsAfterDelete = body(await track("/api/preferences/model"));
  if (before.connectionId && before.model && before.effort) {
    await send("/api/preferences/model", { method: "PUT", json: before });
  }
  const responseHasKey = responses.some((text) => text.includes(FAKE_KEY) || text.includes(urlCredential) || /"(?:apiKey|githubToken|tavilyApiKey)"\s*:/.test(text));
  const settingsFields = Object.keys(body(settings)).sort().join(",");
  const adminFields = Object.keys(body(adminSettings)).sort().join(",");
  const pageHasSections = ["Connections", "Default model"].every((label) => page.text.includes(label));
  const lines = [
    `settings page status ${page.status}`,
    `settings page has Connections and Default model ${pageHasSections ? "yes" : "no"}`,
    `unreachable provider status ${unreachable.status} error ${body(unreachable).error ?? "none"}`,
    `save status ${saved.status} kind ${connection.kind ?? "none"} keySet ${connection.keySet === true ? "yes" : "no"} baseUrl ${connection.baseUrl ?? "none"}`,
    `list status ${listed.status} has connection ${listedIds.includes(id) ? "yes" : "no"} count ${listedIds.length}`,
    `models status ${models.status} count ${modelIds.length} has ${MOCK_MODEL} ${modelIds.includes(MOCK_MODEL) ? "yes" : "no"}`,
    `rename status ${renamed.status} label ${body(renamed).label ?? "none"}`,
    `base change without key status ${moved.status} error ${body(moved).error ?? "none"}`,
    `base after rejected change ${afterMove?.baseUrl ?? "none"}`,
    `defaults status ${defaults.status} model ${body(defaults).model ?? "none"} effort ${body(defaults).effort ?? "none"} names connection ${body(defaults).connectionId === id ? "yes" : "no"}`,
    `unknown effort status ${badEffort.status}`,
    `GitHub settings status ${settings.status} fields ${settingsFields}`,
    `admin settings status ${adminSettings.status} fields ${adminFields}`,
    `delete status ${removed.status} listed after ${Array.isArray(afterDelete) && afterDelete.some((item) => item.id === id) ? "yes" : "no"}`,
    `defaults after delete connection ${defaultsAfterDelete.connectionId ?? "none"}`,
    `URL credential save status ${credentialSaved.status} shown ${credentialShown.replace(urlCredential, "<credential>")}`,
    `URL credential models status ${credentialModels.status} delete status ${credentialRemoved.status}`,
    `database checked while the URL credential connection is saved ${credentialStillSaved ? "yes" : "no"}`,
    `database file has the URL credential ${dbHasUrlCredential ? "yes" : "no"}`,
    `any response has the key or an apiKey field ${responseHasKey ? "yes" : "no"}`,
    `database file has the key ${dbHasKey ? "yes" : "no"}`,
  ];
  writeEvidence("settings", lines);
  const checks = [
    [unreachable.status === 502, "a provider that cannot list models was saved"],
    [saved.status === 201 && connection.keySet === true && connection.baseUrl === baseUrl, "the connection save did not return the public connection"],
    [listed.status === 200 && listedIds.includes(id), "the saved connection is not listed"],
    [models.status === 200 && modelIds.includes(MOCK_MODEL), "the connection's models did not load"],
    [renamed.status === 200 && body(renamed).label === "Drive renamed", "the label change did not save"],
    [moved.status === 400 && /api key/i.test(body(moved).error ?? "") && afterMove?.baseUrl === baseUrl, "a base URL change without a key was not rejected"],
    [defaults.status === 200 && body(defaults).connectionId === id && body(defaults).effort === "high", "the default model did not save"],
    [badEffort.status === 400, "an unknown effort was accepted"],
    [settings.status === 200 && settingsFields === "githubMcpUrl,githubTokenReadable,githubTokenSet", "GET /api/settings did not return the public GitHub fields"],
    [adminSettings.status === 200 && adminFields === "dreamHour,hostingMode,sandbox,sandboxAvailable,searxngUrl,signupMode,tavilyKeyReadable,tavilyKeySet" && body(adminSettings).hostingMode === "personal" && body(adminSettings).signupMode === "invite", "GET /api/admin/settings did not return the public Personal settings"],
    [removed.status === 200 && Array.isArray(afterDelete) && !afterDelete.some((item) => item.id === id), "the connection was not deleted"],
    [defaultsAfterDelete.connectionId !== id, "the defaults still name the deleted connection"],
    [!responseHasKey, "a response leaked the key"],
    [!dbHasKey, "the database file holds the key in plain text"],
    [credentialSaved.status === 201 && credentialShown === `${baseUrl}?api-key=[redacted]`, "a base URL with a credential was not saved and shown masked"],
    [credentialModels.status === 200 && credentialRemoved.status === 200, "the connection with a URL credential did not list its models"],
    [credentialStillSaved, "the database was checked after the connection with a URL credential was gone"],
    [!dbHasUrlCredential, "the database file holds the URL credential in plain text"],
    [page.status === 200 && pageHasSections, "the settings page has no Connections or Default model section"],
  ];
  const failed = checks.find(([ok]) => !ok);
  if (failed) fail(failed[1]);
  console.log("drive settings passed");
}

function countUsers() {
  const dbPath = path.join(sandbox, "data", "orbit.db");
  if (!fs.existsSync(dbPath)) return [];
  const sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
  const rows = sqlite.prepare("select email from user").all();
  sqlite.close();
  return rows.map((row) => row.email);
}

async function driveSignin() {
  assertOurServer();
  const setup = await request("/api/setup");
  if (JSON.parse(setup.text).signupOpen === true) fail("no account yet. Run drive signup first.");
  const page = await request("/login");
  const cookies = new Map();
  const signed = await request("/api/auth/sign-in/email", {
    method: "POST",
    cookies,
    json: { email: VERIFY_EMAIL, password: VERIFY_PASSWORD },
  });
  const home = await request("/", { cookies });
  const lines = [
    `login page status ${page.status}`,
    `login page has Sign in ${page.text.includes("Sign in") ? "yes" : "no"}`,
    `signin status ${signed.status}`,
    `home status ${home.status}`,
    `home location ${home.location ?? "none"}`,
  ];
  writeEvidence("signin", lines);
  if (page.status !== 200 || !page.text.includes("Sign in")) fail("login page missing Sign in");
  if (signed.status !== 200) fail(`signin status ${signed.status}`);
  const location = home.location ?? "";
  if ((home.status !== 307 && home.status !== 302) || !location.includes("/c/")) fail("signed-in home did not open a chat");
  console.log("drive signin passed");
}

async function driveChat() {
  assertOurServer();
  const baseUrl = process.env.ORBIT_BASE_URL?.trim();
  const apiKey = process.env.ORBIT_API_KEY?.trim();
  if (!baseUrl || !apiKey) {
    fail("ORBIT_BASE_URL and ORBIT_API_KEY are required. The chat drive calls the provider.");
  }
  const emails = countUsers();
  if (emails.length > 0 && emails.some((email) => email !== "smoke@orbit.local")) {
    fail("this sandbox already has a user other than smoke@orbit.local. Chat smoke needs the first account. Use an empty sandbox.");
  }
  const child = spawn("npx", ["tsx", path.join(repoRoot, "scripts/smoke.ts")], {
    cwd: sandbox,
    env: { ...process.env, ORBIT_BASE_URL: baseUrl, ORBIT_API_KEY: apiKey, ORBIT_QA_ORIGIN: ORIGIN },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  const text = redact(output);
  writeEvidence("chat", [`exit ${code}`, text.trim()]);
  process.stdout.write(text);
  if (code !== 0) fail(`smoke exit ${code}`);
  console.log("drive chat passed");
}

function chromePath() {
  const system = "/usr/bin/google-chrome";
  return fs.existsSync(system) ? system : undefined;
}

async function browse(scenario) {
  if (!scenario || !/^[a-z0-9-]+$/.test(scenario)) fail("usage: verify.mjs browse <scenario>");
  const scenarioPath = path.join(scenarioDir, `${scenario}.mjs`);
  if (!fs.existsSync(scenarioPath)) fail(`no scenario at ${scenarioPath}`);
  assertOurServer();
  await doctor();
  // A scenario and the fixture processes it starts watch the server's own sandbox containers.
  const { sandboxOwner } = readState();
  if (!sandboxOwner) fail("server.json has no sandboxOwner. Run cleanup, then launch again.");
  process.env.ORBIT_SANDBOX_OWNER = sandboxOwner;
  const { default: run, firstRun } = await import(scenarioPath);
  // A first-run scenario needs the instance to still have no account, so the harness signs nobody in.
  const cookies = firstRun ? new Map() : await signInVerify();
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ executablePath: chromePath() });
  async function sessionContext(session) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies(
      [...session.entries()].map(([name, value]) => ({ name, value, url: ORIGIN, httpOnly: true, sameSite: "Lax" })),
    );
    return context;
  }
  let page;
  let paginationMemberId;
  // A member seeded for a scenario outlives it and blocks a later switch back to Personal, so the run removes what it seeded.
  const seededEmails = new Set();
  const evidence = path.join(evidenceRoot, scenario);
  fs.rmSync(evidence, { recursive: true, force: true });
  fs.mkdirSync(evidence, { recursive: true });
  const lines = [];
  let failed = 0;
  const step = (name, ok, detail = "") => {
    const line = ok ? `PASS ${name}` : `FAIL ${name}: ${detail}`;
    if (!ok) failed += 1;
    lines.push(line);
    console.log(line);
    return ok;
  };
  const shot = async (name, target = page, options = {}) => {
    const file = path.join(evidence, `${name}.png`);
    await target.screenshot({ ...options, path: file, mask: [target.locator("[data-evidence-redact]")] });
    console.log(`shot ${path.relative(repoRoot, file)}`);
  };
  try {
    let scenarioCookies = cookies;
    if (scenario === "list-pagination") {
      const id = crypto.randomUUID();
      const baseUrl = mockUrl();
      const credentials = await seedMember({ id, email: `pagination-${id}@orbit.local`, password: crypto.randomUUID(), mockBaseUrl: baseUrl });
      paginationMemberId = id;
      scenarioCookies = await signInAccount(credentials);
      await connectProvider(signedSend(scenarioCookies), mockProvider(baseUrl));
    }
    page = await (await sessionContext(scenarioCookies)).newPage();
    // With no baseUrl, useProvider connects the mock and makes it the default model.
    const useProvider = (provider = {}) =>
      connectProvider(signedSend(scenarioCookies), provider.baseUrl ? provider : { ...mockProvider(mockUrl()), ...provider });
    const seedTracked = async (options) => {
      const member = await seedMember(options);
      seededEmails.add(member.email);
      return member;
    };
    const signInMember = async () => sessionContext(await signInAccount(await seedTracked()));
    const context = { page, origin: ORIGIN, step, shot, useProvider, seedMember: seedTracked, signInMember };
    // Only a scenario that reads mockUrl needs the mock, so the check runs on that read.
    Object.defineProperty(context, "mockUrl", { enumerable: true, get: mockUrl });
    await run(context);
  } catch (error) {
    step("scenario finished", false, redact(error instanceof Error ? error.message.split("\n")[0] : String(error)));
    if (page) await shot("error").catch(() => {});
  } finally {
    try {
      await browser.close();
    } finally {
      if (seededEmails.size > 0) {
        try {
          const listed = await request("/api/admin/users", { cookies });
          const left = listed.status === 200 ? JSON.parse(listed.text).users.filter((user) => seededEmails.has(user.email)) : [];
          const statuses = [];
          for (const user of left) statuses.push((await request(`/api/admin/users/${user.id}`, { method: "DELETE", cookies })).status);
          step("seeded fixture accounts removed", listed.status === 200 && statuses.every((status) => status === 200), `list HTTP ${listed.status}, remove HTTP ${statuses.join(",") || "none needed"}`);
        } catch {
          step("seeded fixture accounts removed", false, "request failed");
        }
      }
      if (paginationMemberId) {
        try {
          const removed = await request(`/api/admin/users/${paginationMemberId}`, { method: "DELETE", cookies });
          step("pagination fixture account removed", removed.status === 200, `HTTP ${removed.status}`);
        } catch {
          step("pagination fixture account removed", false, "request failed");
        }
      }
    }
  }
  writeEvidence(scenario, lines);
  if (failed > 0) fail(`browse ${scenario} failed ${failed} step(s)`);
  console.log(`browse ${scenario} passed`);
}

const DREAM_FACTS = ["I live in Lisbon", "I prefer dark mode", "My bike is blue"];

function localDreamDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

function openSandboxDb() {
  const dbPath = path.join(sandbox, "data", "orbit.db");
  if (!fs.existsSync(dbPath)) fail(`sandbox database is missing at ${dbPath}`);
  const database = new Database(dbPath);
  database.pragma("busy_timeout = 5000");
  database.pragma("foreign_keys = ON");
  return database;
}

function seedDreamChats(database, userId) {
  let createdAt = Date.now() - 5_000;
  if (localDreamDate(new Date(createdAt)) !== localDreamDate()) createdAt = Date.now();
  const insertChat = database.prepare(
    "INSERT INTO chats (id, user_id, head_id, title, created_at, updated_at) VALUES (?, ?, ?, 'New chat', ?, ?)",
  );
  const insertMessage = database.prepare(
    "INSERT INTO messages (id, chat_id, parent_id, role, content, parts, position, created_at) VALUES (?, ?, NULL, 'user', ?, ?, 0, ?)",
  );
  const run = database.transaction(() => {
    for (const text of DREAM_FACTS) {
      const chatId = crypto.randomUUID();
      const messageId = crypto.randomUUID();
      insertChat.run(chatId, userId, messageId, createdAt, createdAt);
      insertMessage.run(messageId, chatId, text, JSON.stringify([{ type: "text", text }]), createdAt);
    }
  });
  run();
}

function dreamSnapshot(database, userId, date) {
  const memories = database.prepare("SELECT count(*) AS n FROM memories WHERE user_id = ?").get(userId).n;
  const run = database
    .prepare(
      `SELECT date, state, added, merged, error, chat_ids AS chatIds, done_chat_ids AS doneChatIds, retry_chat_ids AS retryChatIds
       FROM memory_runs WHERE user_id = ? AND date = ?`,
    )
    .get(userId, date);
  return { memories, run: run ?? null };
}

function formatDreamSnapshot(snapshot) {
  if (!snapshot.run) return `memories ${snapshot.memories}\nrun none`;
  const run = snapshot.run;
  const chats = JSON.parse(run.chatIds).length;
  const done = JSON.parse(run.doneChatIds).length;
  const retry = JSON.parse(run.retryChatIds).length;
  return `date=${run.date} state=${run.state} chats=${chats} done=${done} retry=${retry} added=${run.added} merged=${run.merged} memories=${snapshot.memories} error=${run.error ?? ""}`;
}

function runDreamCli(ollamaUrl) {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", "dream", "--", "--user", VERIFY_EMAIL], {
      cwd: repoRoot,
      env: {
        ...process.env,
        ORBIT_DATA_DIR: path.join(sandbox, "data"),
        ...(ollamaUrl ? { ORBIT_OLLAMA_URL: ollamaUrl } : {}),
        ...(runningMock() ? { ORBIT_QA_TAGS: "1" } : {}),
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

async function startDriveOllama() {
  if (process.env.ORBIT_OLLAMA_URL) return { url: process.env.ORBIT_OLLAMA_URL, stop: async () => {} };
  const child = spawn(process.execPath, [path.join(repoRoot, "scripts/qa/mock-ollama.mjs")], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [, port] = await readyLine(child, /^mock-ollama port=(\d+)$/, 5_000).catch((error) => {
    child.kill("SIGTERM");
    throw new Error(`mock ollama ${error.message}`);
  });
  return {
    url: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
      }),
  };
}

async function shotMemory(cookies, name, viewport) {
  const { chromium } = await import("playwright");
  const executablePath = chromePath();
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const context = await browser.newContext({ viewport });
    await context.addCookies(
      [...cookies.entries()].map(([cookieName, value]) => ({
        name: cookieName,
        value,
        url: ORIGIN,
        httpOnly: true,
        sameSite: "Lax",
      })),
    );
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/memory`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Memory" }).first().waitFor();
    const dir = path.join(evidenceRoot, "dreaming");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(`shot ${path.relative(repoRoot, file)}`);
  } finally {
    await browser.close();
  }
}

async function driveDream() {
  assertOurServer();
  const date = localDreamDate();
  const database = openSandboxDb();
  const user = database.prepare("SELECT id FROM user WHERE email = ? AND role = 'admin'").get(VERIFY_EMAIL);
  if (!user) {
    database.close();
    fail("no user in the sandbox. Run launch --mock first.");
  }
  const before = dreamSnapshot(database, user.id, date);
  const lines = [`before ${formatDreamSnapshot(before).replaceAll("\n", " | ")}`];
  if (!before.run) seedDreamChats(database, user.id);
  database.close();
  const ollama = await startDriveOllama();
  try {
    const cookies = await signInVerify();
    if (!before.run) await shotMemory(cookies, "before", { width: 1280, height: 800 });
    const result = await runDreamCli(ollama.url);
    lines.push(`dream exit ${result.code}`);
    const afterDb = openSandboxDb();
    const after = dreamSnapshot(afterDb, user.id, date);
    afterDb.close();
    const summary = formatDreamSnapshot(after);
    lines.push(summary);
    console.log(summary);
    writeEvidence("dreaming", lines);
    if (result.code !== 0 || !after.run || after.run.state !== "done") fail(`drive dream failed. ${summary}`);
    if (!before.run && after.run.added === 0) fail(`drive dream added nothing. ${summary}`);
    await shotMemory(cookies, "after", { width: 1280, height: 800 });
    await shotMemory(cookies, "mobile", { width: 390, height: 844 });
    console.log("drive dream passed");
  } finally {
    await ollama.stop();
  }
}

// Plain fetch, so no Access cookie rides along. A DNS or TLS failure is recorded as an error, not a status.
async function probePublic(url) {
  try {
    const response = await fetch(url, { redirect: "manual" });
    await response.body?.cancel();
    return { status: response.status, location: response.headers.get("location") ?? "" };
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return { status: 0, location: "", error: cause?.code ?? (cause instanceof Error ? cause.message : String(cause)) };
  }
}

// Status 0 is a network error, so only a real HTTP status counts as an answer.
function answered(probe) {
  return probe.status >= 200;
}

function isAccessLogin(location) {
  try {
    const host = new URL(location).hostname;
    return host === "cloudflareaccess.com" || host.endsWith(".cloudflareaccess.com");
  } catch {
    return false;
  }
}

async function localBrowserSignin(lines) {
  const { chromium } = await import("playwright");
  const executablePath = chromePath();
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/login`, { waitUntil: "domcontentloaded" });
    await page.getByLabel("Email").fill(VERIFY_EMAIL);
    await page.getByLabel("Password").fill(VERIFY_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    let chatPath = "";
    try {
      await page.waitForURL((url) => url.pathname.startsWith("/c/"), { timeout: 15_000 });
      chatPath = new URL(page.url()).pathname;
    } catch {
      chatPath = "";
    }
    lines.push(`local signin landed ${chatPath || new URL(page.url()).pathname}`);
    const cookies = await context.cookies(ORIGIN);
    for (const cookie of cookies.filter((entry) => entry.name.includes("session_token"))) {
      lines.push(`local session cookie ${cookie.name} secure=${cookie.secure ? "yes" : "no"}`);
    }
    const settings = await page.goto(`${ORIGIN}/settings`, { waitUntil: "domcontentloaded" });
    const settingsPath = new URL(page.url()).pathname;
    const hasLabels = settingsPath === "/settings" && (await page.getByRole("heading", { name: "GitHub", exact: true }).count()) > 0;
    lines.push(`local settings status ${settings?.status() ?? 0} path ${settingsPath}`);
    lines.push(`local settings has GitHub ${hasLabels ? "yes" : "no"}`);
    const dir = path.join(evidenceRoot, "public");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "local-settings.png");
    await page.screenshot({ path: file });
    console.log(`shot ${path.relative(repoRoot, file)}`);
    return chatPath !== "" && settings?.status() === 200 && hasLabels;
  } finally {
    await browser.close();
  }
}

async function drivePublic() {
  assertOurServer();
  const publicUrl = readState()?.publicUrl ?? "";
  if (!publicUrl) {
    fail("the sandbox server has no ORBIT_PUBLIC_URL. Run cleanup, then launch with ORBIT_PUBLIC_URL set.");
  }
  const base = publicUrl.replace(/\/+$/, "");
  const lines = [`public url ${base}`];
  const root = await probePublic(`${base}/`);
  lines.push(`public root status ${root.status}${root.error ? ` error ${root.error}` : ""}`);
  lines.push(`public root location ${root.location || "none"}`);
  // No DNS answer, a TLS failure, or Cloudflare's 530 for a tunnel with no connector.
  const tunnelUp = answered(root) && root.status !== 530;
  const rootOk = root.status === 302 && isAccessLogin(root.location);
  let apiFailure = "";
  if (tunnelUp) {
    const api = await probePublic(`${base}/api/chats`);
    lines.push(`public api/chats status ${api.status}${api.error ? ` error ${api.error}` : ""}`);
    if (!answered(api)) apiFailure = `public api/chats got no HTTP response${api.error ? `, error ${api.error}` : ""}`;
    else if (api.status === 200) apiFailure = "public api/chats answered 200 without Access";
  } else {
    lines.push("public checks skipped, the tunnel is not up");
  }
  // Create the verify account when the sandbox is empty, then sign in from a fresh browser.
  if (JSON.parse((await request("/api/setup")).text).signupOpen === true) await signInVerify();
  const localOk = await localBrowserSignin(lines);
  writeEvidence("public", lines);
  for (const line of lines) console.log(line);
  if (tunnelUp && !rootOk) fail(`public root did not answer 302 to cloudflareaccess.com. status ${root.status}`);
  if (apiFailure) fail(apiFailure);
  if (!localOk) fail(`local sign-in at ${ORIGIN} did not open a protected page`);
  console.log(tunnelUp ? "drive public passed" : "drive public passed local sign-in and skipped the public checks");
}

const command = process.argv[2];
const feature = process.argv[3];

if (command === "launch") {
  const mock = process.argv.includes("--mock") ? await startMock() : null;
  try {
    await withLock(serverLockPath, () => launchServer(mock ? `http://127.0.0.1:${mock.port}/v1` : ""), 60_000);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  if (mock) await connectMock(mock);
} else if (command === "doctor") {
  await Promise.resolve().then(doctor).catch((error) => fail(error instanceof Error ? error.message : String(error)));
} else if (command === "seed-member") {
  const member = await seedMember();
  console.log(`member ready email=${member.email}`);
} else if (command === "cleanup") {
  await cleanup();
} else if (command === "drive" && feature === "signup") {
  await driveSignup();
} else if (command === "drive" && feature === "signin") {
  await driveSignin();
} else if (command === "drive" && feature === "settings") {
  await driveSettings();
} else if (command === "drive" && feature === "chat") {
  await driveChat();
} else if (command === "drive" && feature === "dream") {
  await driveDream();
} else if (command === "drive" && feature === "public") {
  await drivePublic();
} else if (command === "browse") {
  await browse(feature);
} else {
  fail("usage: verify.mjs launch [--mock] | doctor | seed-member | cleanup | drive signup | drive signin | drive settings | drive chat | drive dream | drive public | browse <scenario>");
}
