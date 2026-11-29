import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import Docker from "dockerode";
import { runCodeToEnd } from "../../src/lib/sandbox/run";

const fixture = 'print("before-oom")\nx = bytearray(1024 * 1024 * 1024)';
const control = "import sys\nsys.exit(137)";

function oomKills(slice: string) {
  const counters = readFileSync(`/sys/fs/cgroup/${slice}/memory.events`, "utf8");
  const count = /^oom_kill (\d+)$/m.exec(counters);
  assert.ok(count, "the parent slice must expose the kernel OOM kill count");
  return Number(count[1]);
}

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
  const kernel = execFileSync("sudo", ["dmesg", "--color=never"], {
    encoding: "utf8", timeout: 5000, maxBuffer: 4 * 1024 * 1024
  }).split("\n").filter((line) => line.includes(id) && line.includes("oom-kill:"));
  const unit = output.oomKilled ? [] : execFileSync("sudo", [
    "journalctl", "--no-pager", "--unit", `docker-${id}.scope`,
  ], { encoding: "utf8", timeout: 5000 }).trim().split("\n");
  const runtime = output.oomKilled ? [] : execFileSync("sudo", [
    "journalctl", "--no-pager", "--since", started, "--unit", "containerd", "--unit", "docker",
  ], { encoding: "utf8", timeout: 5000 }).split("\n").filter((line) => line.includes(id));
  if (code === control || !output.oomKilled || index % 50 === 0) console.log(JSON.stringify({
    index, id, fixture: code === fixture ? "memory" : "explicit-exit",
    limit, result: output.oomKilled ?? "undefined", durationMs: output.durationMs,
    inspected, flagged, errors, history, kernel, unit, runtime,
  }));
  if (code === control) assert.equal(output.oomKilled, undefined);
  return output.oomKilled === true;
}

async function main() {
  const counter = () => oomKills("system.slice");
  const beforeControl = counter();
  await sample(0, control);
  assert.equal(counter() - beforeControl, 0);
  const count = Number(process.env.PROBE_COUNT ?? 100);
  let failed = 0;
  let counted = 0;
  for (let index = 1; index <= count; index += 4) {
    const before = counter();
    const results = await Promise.all([0, 1, 2, 3].map((offset) => sample(index + offset, fixture)));
    const kernelKills = counter() - before;
    assert.equal(kernelKills, 4, "the kernel must record every memory kill in the four-container batch");
    counted += kernelKills;
    const unsigned = results.filter((confirmed) => !confirmed).length;
    failed += unsigned;
    if (unsigned) console.log(JSON.stringify({ firstSample: index, kernelKills, dockerConfirmed: 4 - unsigned }));
  }
  console.log(`kernel recorded ${counted} OOM kills`);
  console.log(`memory result: ${count - failed} confirmed, ${failed} undefined`);
  assert.equal(failed, 0);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
