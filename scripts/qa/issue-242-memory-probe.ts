import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import Docker from "dockerode";
import { runCodeToEnd } from "../../src/lib/sandbox/run";

const fixture = 'print("before-oom")\nx = bytearray(1024 * 1024 * 1024)';
const control = "import sys\nsys.exit(137)";

async function sample(index: number, code: string) {
  const docker = new Docker();
  const create = docker.createContainer.bind(docker);
  const started = new Date().toISOString();
  let id = "";
  let limit = 0;
  let inspected = 0;
  let flagged = 0;
  const errors: string[] = [];
  docker.createContainer = async (options) => {
    limit = options.HostConfig?.Memory ?? 0;
    const container = await create(options);
    id = container.id;
    const inspect = container.inspect.bind(container);
    container.inspect = async () => {
      inspected += 1;
      try {
        const state = await inspect();
        if (state.State.OOMKilled) flagged += 1;
        return state;
      } catch (error) {
        errors.push(String(error));
        throw error;
      }
    };
    return container;
  };
  const { output, cleanup } = await runCodeToEnd(docker, { language: "python", code });
  assert.equal(cleanup, "removed");
  assert.equal(limit, 268435456);
  assert.equal(output.exitCode, 137);
  assert.equal(output.stdout, code === fixture ? "before-oom\n" : "");
  const history = execFileSync("docker", [
    "events", "--since", started, "--until", new Date().toISOString(),
    "--filter", "container=" + id, "--format", "{{.Action}}"
  ], { encoding: "utf8", timeout: 5000 }).trim().split("\n");
  const kernel = execFileSync("sudo", ["journalctl", "--dmesg", "--no-pager", "--since", started], {
    encoding: "utf8", timeout: 5000, maxBuffer: 4 * 1024 * 1024
  }).split("\n").filter((line) => line.includes(id) && line.includes("oom-kill:"));
  console.log(JSON.stringify({
    index, id, fixture: code === fixture ? "memory" : "explicit-exit",
    limit, result: output.oomKilled ?? "undefined", durationMs: output.durationMs,
    inspected, flagged, errors, history, kernel,
  }));
  if (code === control) assert.equal(output.oomKilled, undefined);
  return output.oomKilled === true;
}

async function main() {
  await sample(0, control);
  const memory = await Promise.all([0, 1, 2, 3].map(async (lane) => {
    let failures = 0;
    for (let index = lane + 1; index <= 100; index += 4) {
      if (!(await sample(index, fixture))) failures += 1;
    }
    return failures;
  }));
  const failed = memory.reduce((total, count) => total + count, 0);
  console.log(`memory result: ${100 - failed} confirmed, ${failed} undefined`);
  assert.equal(failed, 0);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
