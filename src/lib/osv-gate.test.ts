import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

const script = path.join(process.cwd(), "scripts/ci/osv-gate.sh");
const hasJq = spawnSync("jq", ["--version"]).status === 0;
let directory: string;

type Entry = [name: string, version: string, groups: string[], ...ids: string[]];

// The shape that OSV-Scanner prints with --format json, cut down to what the gate reads.
function scan(...entries: Entry[]) {
  const packages = entries.map(([name, version, groups, ...ids]) => ({
    package: { name, version, ecosystem: "npm" },
    dependency_groups: groups,
    vulnerabilities: ids.map((id) => ({ id })),
  }));
  return JSON.stringify({ results: [{ packages }] });
}

const cleanReport = '{"results":[],"experimental_config":{"licenses":{"summary":false,"allowlist":null}}}';

function gate(head: string, base?: string) {
  fs.writeFileSync(path.join(directory, "head.json"), head);
  if (base !== undefined) fs.writeFileSync(path.join(directory, "base.json"), base);
  const result = spawnSync("bash", base === undefined ? [script] : [script, "base-package-lock.json"], {
    encoding: "utf8",
    env: { ...process.env, OSV_FIXTURE_DIR: directory },
  });
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

const skip = !hasJq && "jq is needed";

before(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-osv-gate-"));
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test("a scanner exit of 1 without a report fails the scan", { skip }, () => {
  fs.writeFileSync(path.join(directory, "docker"), "#!/bin/sh\necho 'synthetic scanner failure' >&2\nexit 1\n", { mode: 0o700 });
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    env: { ...process.env, OSV_FIXTURE_DIR: "", PATH: `${directory}${path.delimiter}${process.env.PATH}` },
  });
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /OSV-Scanner.*report/);
  assert.doesNotMatch(result.stdout, /No known vulnerabilities/);
});

test("a clean scanner report passes on main and in a pull request", { skip }, () => {
  const main = gate(cleanReport);
  assert.equal(main.ok, true, main.output);
  assert.match(main.output, /No known vulnerabilities in production dependencies/);

  const pr = gate(cleanReport, cleanReport);
  assert.equal(pr.ok, true, pr.output);
  assert.match(pr.output, /This change adds no known vulnerabilities/);
});

test("a package without optional advisories or dependency groups passes", { skip }, () => {
  const result = gate('{"results":[{"packages":[{"package":{"name":"clean","version":"1.0.0"}}]}]}');
  assert.equal(result.ok, true, result.output);
});

for (const [description, report] of [
  ["whitespace only", " \n\t"],
  ["truncated JSON", '{"results":['],
  ["missing results", "{}"],
  ["null results", '{"results":null}'],
  ["non-array results", '{"results":{}}'],
  ["missing packages", '{"results":[{}]}'],
  ["missing package identity", '{"results":[{"packages":[{}]}]}'],
  ["malformed dependency groups", '{"results":[{"packages":[{"package":{"name":"pkg","version":"1"},"dependency_groups":"dev"}]}]}'],
  ["malformed advisory list", '{"results":[{"packages":[{"package":{"name":"pkg","version":"1"},"vulnerabilities":{}}]}]}'],
  ["missing advisory ID", '{"results":[{"packages":[{"package":{"name":"pkg","version":"1"},"vulnerabilities":[{}]}]}]}'],
  ["multiple reports", `${cleanReport}\n${cleanReport}`],
]) {
  test(`a scanner report with ${description} fails`, { skip }, () => {
    const result = gate(report);
    assert.equal(result.ok, false, result.output);
    assert.match(result.output, /missing or invalid JSON report for package-lock\.json/);
    assert.doesNotMatch(result.output, /No known vulnerabilities/);
  });
}

test("a pull request with a missing base report fails even when the head is clean", { skip }, () => {
  const result = gate(cleanReport, "");
  assert.equal(result.ok, false, result.output);
  assert.match(result.output, /missing or invalid JSON report for base-package-lock\.json/);
  assert.doesNotMatch(result.output, /This change adds no known vulnerabilities/);
});

test("a pull request that leaves the vulnerabilities as they are passes", { skip }, () => {
  const known = scan(["lodash", "4.17.15", [], "GHSA-1"], ["postcss", "8.5.10", ["dev"], "GHSA-2"]);
  assert.equal(gate(known, known).ok, true);
});

test("a pull request that adds a vulnerable package fails", { skip }, () => {
  const result = gate(scan(["lodash", "4.17.15", [], "GHSA-1"], ["minimist", "1.0.0", [], "GHSA-9"]), scan(["lodash", "4.17.15", [], "GHSA-1"]));
  assert.equal(result.ok, false);
  assert.match(result.output, /GHSA-9 {2}minimist@1\.0\.0/);
});

test("a vulnerable dev dependency that becomes a production one fails", { skip }, () => {
  const result = gate(scan(["lodash", "4.17.15", [], "GHSA-1"]), scan(["lodash", "4.17.15", ["dev"], "GHSA-1"]));
  assert.equal(result.ok, false, result.output);
});

test("a vulnerable production dependency that becomes a dev one passes", { skip }, () => {
  assert.equal(gate(scan(["lodash", "4.17.15", ["dev"], "GHSA-1"]), scan(["lodash", "4.17.15", [], "GHSA-1"])).ok, true);
});

test("a bump from one vulnerable version to another that is still vulnerable passes", { skip }, () => {
  assert.equal(gate(scan(["postcss", "8.5.12", ["dev"], "GHSA-2"]), scan(["postcss", "8.5.10", ["dev"], "GHSA-2"])).ok, true);
});

test("a second vulnerable version of a package that is already vulnerable fails", { skip }, () => {
  const result = gate(scan(["lodash", "4.17.15", [], "GHSA-1"], ["lodash", "4.17.20", [], "GHSA-1"]), scan(["lodash", "4.17.15", [], "GHSA-1"]));
  assert.equal(result.ok, false, result.output);
  assert.match(result.output, /GHSA-1 {2}lodash@4\.17\.20/);
});

test("on main, a vulnerable production dependency fails", { skip }, () => {
  const result = gate(scan(["lodash", "4.17.15", [], "GHSA-1"]));
  assert.equal(result.ok, false);
  assert.match(result.output, /Production vulnerabilities/);
});

test("on main, vulnerable dev dependencies only warn", { skip }, () => {
  const result = gate(scan(["postcss", "8.5.10", ["dev"], "GHSA-2"]));
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /warning title=Dev dependency vulnerabilities/);
});
