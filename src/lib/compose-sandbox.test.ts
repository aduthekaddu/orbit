import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const composeEnv: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? "", NODE_ENV: "test", ORBIT_SANDBOX: "on",
  HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DOCKER_CONFIG: process.env.DOCKER_CONFIG,
};
const composeSchema = z.object({
  services: z.record(z.string(), z.object({
    environment: z.record(z.string(), z.string()).default({}),
    networks: z.record(z.string(), z.unknown()).default({}),
  })),
  networks: z.record(z.string(), z.object({ internal: z.boolean().optional() })).default({}),
});

function composeAvailable(t: TestContext) {
  const result = spawnSync("docker", ["compose", "version"], { env: composeEnv, encoding: "utf8" });
  if (result.error && "code" in result.error && result.error.code === "ENOENT"
    || result.status !== 0 && /(?:compose.*not a docker command|unknown command.*compose)/i.test(result.stderr ?? "")) {
    t.skip("Docker Compose is not installed. Install the Compose plugin to check sandbox access.");
    return false;
  }
  assert.equal(result.status, 0, "Docker Compose version check must work");
  return true;
}

function resolvedCompose(files: string[]) {
  const output = execFileSync("docker", ["compose", "--env-file", "/dev/null", ...files.flatMap((file) => ["-f", file]), "config", "--format", "json"], {
    env: composeEnv,
    encoding: "utf8",
  });
  const parsed: unknown = JSON.parse(output);
  return composeSchema.parse(parsed);
}

test("default Compose has no Docker API access even when ORBIT_SANDBOX is set", (t) => {
  if (!composeAvailable(t)) return;
  const config = resolvedCompose(["docker-compose.yml"]);
  assert.equal("docker-socket-proxy" in config.services, false, "default Compose must not start a Docker socket proxy");
  assert.equal(config.services.orbit.environment.DOCKER_HOST, undefined);
  assert.notEqual(config.services.orbit.environment.ORBIT_SANDBOX, "on");
  assert.equal("sandbox-api" in config.services.orbit.networks, false);
  assert.equal("sandbox-api" in config.networks, false);
});

test("the explicit sandbox override enables the tool and its private Docker proxy together", (t) => {
  if (!composeAvailable(t)) return;
  const config = resolvedCompose(["docker-compose.yml", "docker-compose.sandbox.yml"]);
  assert.ok(config.services["docker-socket-proxy"]);
  assert.equal(config.services.orbit.environment.ORBIT_SANDBOX, "on");
  assert.equal(config.services.orbit.environment.DOCKER_HOST, "tcp://docker-socket-proxy:2375");
  assert.deepEqual(Object.keys(config.services.orbit.networks).sort(), ["default", "sandbox-api"]);
  assert.deepEqual(Object.keys(config.services["docker-socket-proxy"].networks), ["sandbox-api"]);
  assert.equal(config.networks["sandbox-api"].internal, true);
  assert.equal(config.services["docker-socket-proxy"].environment.CONTAINERS, "1");
  assert.equal(config.services["docker-socket-proxy"].environment.POST, "1");
});

test("user plugin discovery paths reach both Compose security checks without provider keys", (t) => {
  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-compose-discovery-"));
  t.after(() => fs.rmSync(taskDir, { recursive: true, force: true }));
  const calls = path.join(taskDir, "calls");
  const home = path.join(taskDir, "home");
  const config = path.join(taskDir, "config");
  const profile = path.join(taskDir, "profile");
  fs.mkdirSync(home);
  fs.mkdirSync(config);
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(taskDir, "docker"), `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
if (process.env.HOME !== ${JSON.stringify(home)} || process.env.USERPROFILE !== ${JSON.stringify(profile)} || process.env.DOCKER_CONFIG !== ${JSON.stringify(config)}) {
  fs.writeSync(2, "docker: unknown command: docker compose\\n");
  process.exit(1);
}
assert.ok(process.env.ORBIT_API_KEY === undefined, "A provider key reached Docker");
const command = process.argv.slice(2).join(" ");
if (command === "compose version") process.exit(0);
const configs = {
  "compose --env-file /dev/null -f docker-compose.yml config --format json": {
    services: { orbit: {} },
  },
  "compose --env-file /dev/null -f docker-compose.yml -f docker-compose.sandbox.yml config --format json": {
    services: {
      orbit: {
        environment: { ORBIT_SANDBOX: "on", DOCKER_HOST: "tcp://docker-socket-proxy:2375" },
        networks: { default: {}, "sandbox-api": {} },
      },
      "docker-socket-proxy": {
        environment: { CONTAINERS: "1", POST: "1" },
        networks: { "sandbox-api": {} },
      },
    },
    networks: { "sandbox-api": { internal: true } },
  },
};
assert.ok(Object.hasOwn(configs, command), "Unexpected Compose fixture command");
fs.writeSync(1, JSON.stringify(configs[command]));
fs.appendFileSync(${JSON.stringify(calls)}, command + "\\n");
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-name-pattern=^default Compose|^the explicit sandbox", "src/lib/compose-sandbox.test.ts"], {
    env: { PATH: `${taskDir}${path.delimiter}${process.env.PATH ?? ""}`, NODE_ENV: "test", HOME: home, USERPROFILE: profile, DOCKER_CONFIG: config, ORBIT_API_KEY: "must-not-forward" },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.error?.message ?? (result.stderr || result.stdout));
  const checked = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").sort() : [];
  assert.deepEqual(checked, [
    "compose --env-file /dev/null -f docker-compose.yml -f docker-compose.sandbox.yml config --format json",
    "compose --env-file /dev/null -f docker-compose.yml config --format json",
  ], "both security checks must inspect Compose instead of silently skipping");
});
