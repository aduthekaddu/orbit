import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

const gate = path.join(process.cwd(), "scripts/ci/gitleaks-gate.sh");
const LEAK = "LEAKED-FAKE-KEY";

// Stands in for `docker run ... gitleaks detect`. Like git on the read-only checkout, it refuses --remerge-diff without a
// writable object directory. It reads the history the way gitleaks does, with
// `git log -p -U0` plus the words of --log-opts or, with none, over every ref, and fails when it sees LEAK.
// Like gitleaks v8.30.1, it logs to stderr and exits 0 when git fails: STUB_LOG_LINE is written there as a log line, and
// the "command aborted" line only exists at debug level, so the stub drops it without --log-level debug.
const dockerStub = `#!/usr/bin/env bash
set -euo pipefail
repo=""; range=(); objdir=no; level=info
while [ "$#" -gt 0 ]; do
  case "$1" in
    --log-level) level=$2; shift 2 ;;
    --volume) repo=\${2%%:/repo:ro}; shift 2 ;;
    --env) case "$2" in GIT_OBJECT_DIRECTORY=*) objdir=yes ;; esac; shift 2 ;;
    --log-opts) read -ra range <<< "$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "\${#range[@]}" -eq 0 ]; then range=(--full-history --all); fi
if [[ "\${range[*]}" == *--remerge-diff* && $objdir = no ]]; then echo "fatal: unable to create temporary object directory"; exit 1; fi
line="\${STUB_LOG_LINE:-}"
if [ "$level" != debug ] && [[ $line == DBG* ]]; then line=""; fi
if [ -n "$line" ]; then echo "$line" >&2; echo "INF 0 commits scanned." >&2; echo "no leaks found"; exit 0; fi
echo "INF commits scanned." >&2
if git -C "$repo" log -p -U0 "\${range[@]}" | grep ${LEAK} > /dev/null; then echo "leaks found: 1"; exit 1; fi
echo "no leaks found"
`;

let directory: string;
let repo: string;

function git(...args: string[]) {
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}\n${result.stderr}`);
  return result.stdout.trim();
}

function gitMayFail(...args: string[]) {
  return spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
}

function commit(file: string, content: string, message: string) {
  fs.writeFileSync(path.join(repo, file), content);
  git("add", file);
  git("commit", "-m", message);
  return git("rev-parse", "HEAD");
}

function scan(...args: string[]) {
  return scanWith({}, ...args);
}

function scanWith(env: Record<string, string>, ...args: string[]) {
  const result = spawnSync("bash", [path.join(repo, "scripts/ci/gitleaks-gate.sh"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env, PATH: `${path.join(directory, "bin")}${path.delimiter}${process.env.PATH}` },
  });
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

// main holds one clean commit, and feat/other holds a commit with a leak that main and the pull request never see.
before(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-gitleaks-gate-"));
  fs.mkdirSync(path.join(directory, "bin"));
  fs.writeFileSync(path.join(directory, "bin/docker"), dockerStub, { mode: 0o755 });
  repo = path.join(directory, "repo");
  fs.mkdirSync(path.join(repo, "scripts/ci"), { recursive: true });
  fs.copyFileSync(gate, path.join(repo, "scripts/ci/gitleaks-gate.sh"));
  git("init", "--quiet", "--initial-branch=main");
  commit("README.md", "start\n", "chore: start");
  git("switch", "--quiet", "-c", "feat/other");
  commit("other.txt", `key = ${LEAK}\n`, "test: fixture on another branch");
  git("switch", "--quiet", "main");
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test("a pull request passes when only another branch holds a leak", () => {
  const base = git("rev-parse", "main");
  git("switch", "--quiet", "-c", "fix/clean");
  const head = commit("a.txt", "fine\n", "fix: clean change");
  const result = scan(base, head);
  assert.equal(result.ok, true, result.output);
  git("switch", "--quiet", "main");
});

test("a pull request fails when one of its commits adds a leak, even if a later commit removes it", () => {
  const base = git("rev-parse", "main");
  git("switch", "--quiet", "-c", "fix/leaky");
  commit("b.txt", `key = ${LEAK}\n`, "fix: add a key");
  const head = commit("b.txt", "removed\n", "fix: remove the key");
  const result = scan(base, head);
  assert.equal(result.ok, false);
  assert.match(result.output, /leaks found/);
  git("switch", "--quiet", "main");
});

test("a pull request behind main passes and still fails on its own leak", () => {
  git("switch", "--quiet", "-c", "fix/behind");
  const clean = commit("c.txt", "fine\n", "fix: change");
  git("switch", "--quiet", "main");
  const base = commit("main.txt", "later\n", "chore: main moved on");
  assert.equal(scan(base, clean).ok, true);
  git("switch", "--quiet", "fix/behind");
  const leaky = commit("d.txt", `key = ${LEAK}\n`, "fix: add a key");
  assert.equal(scan(base, leaky).ok, false);
  git("switch", "--quiet", "main");
});

test("a pull request that merged main in passes", () => {
  git("switch", "--quiet", "-c", "fix/merged", "main~1");
  commit("e.txt", "fine\n", "fix: change");
  git("merge", "--quiet", "--no-edit", "main");
  const head = git("rev-parse", "HEAD");
  git("switch", "--quiet", "main");
  assert.equal(scan(git("rev-parse", "main"), head).ok, true);
});

test("a fork's head commit that only the merge ref reaches is scanned", () => {
  const base = git("rev-parse", "main");
  git("switch", "--quiet", "-c", "fork-head");
  const head = commit("f.txt", `key = ${LEAK}\n`, "fix: from a fork");
  git("switch", "--quiet", "main");
  git("merge", "--quiet", "--no-ff", "--no-commit", head);
  git("commit", "--quiet", "-m", "merge ref");
  git("update-ref", "refs/remotes/pull/1/merge", "HEAD");
  git("reset", "--quiet", "--hard", base);
  git("branch", "--quiet", "-D", "fork-head");
  assert.equal(scan(base, head).ok, false);
});

test("a pull request range with a commit the checkout lacks fails instead of scanning nothing", () => {
  const missing = "0000000000000000000000000000000000000001";
  const result = scan(git("rev-parse", "main"), missing);
  assert.equal(result.ok, false);
  assert.match(result.output, /not in the checkout/);
});

test("a pull request range with no commits fails instead of scanning nothing", () => {
  const head = git("rev-parse", "HEAD");
  for (const [base, tip] of [[head, head], [head, git("rev-parse", "HEAD~1")]]) {
    const result = scan(base, tip);
    assert.equal(result.ok, false, `${base}..${tip}`);
    assert.match(result.output, /no commits/, `${base}..${tip}`);
  }
});

// main and the pull request both change conf.txt, so merging main into the pull request needs a resolution. main also
// adds a leak, which the pull request only receives through the merge and the base range already excludes.
let conflicts = 0;
function conflictingMerge(resolution: string) {
  const n = ++conflicts;
  const conf = `conf-${n}.txt`;
  commit(conf, "line = start\n", "chore: add conf");
  git("switch", "--quiet", "-c", `fix/conflict-${n}`);
  commit(conf, "line = pr\n", "fix: change conf");
  git("switch", "--quiet", "main");
  commit(conf, "line = main\n", "chore: change conf on main");
  const base = commit(`main-key-${n}.txt`, `key = ${LEAK}\n`, "chore: main adds a key");
  git("switch", "--quiet", `fix/conflict-${n}`);
  assert.notEqual(gitMayFail("merge", "--no-edit", "main").status, 0, "the merge must conflict");
  fs.writeFileSync(path.join(repo, conf), resolution);
  git("add", conf);
  git("commit", "--quiet", "--no-edit");
  const head = git("rev-parse", "HEAD");
  git("switch", "--quiet", "main");
  return { base, head };
}

test("a merge conflict resolution that adds a leak fails the pull request", () => {
  const { base, head } = conflictingMerge(`key = ${LEAK}\n`);
  const result = scan(base, head);
  assert.equal(result.ok, false);
  assert.match(result.output, /leaks found/);
});

test("a merge conflict resolution without a leak passes, although main brought in a leak", () => {
  const { base, head } = conflictingMerge("line = both\n");
  assert.equal(scan(base, head).ok, true);
});

test("a scan fails when gitleaks logs a git error and still exits 0", () => {
  const head = git("rev-parse", "HEAD");
  const base = git("rev-parse", "HEAD~1");
  for (const line of ["ERR [git] fatal: bad object 1234", "DBG command aborted error=\"exit status 128\" cmd=\"git log\""]) {
    for (const args of [[base, head], []]) {
      const result = scanWith({ STUB_LOG_LINE: line }, ...args);
      assert.equal(result.ok, false, `${line} ${args.length}`);
      assert.ok(result.output.includes(line), result.output);
    }
  }
});

test("a pull request that is one commit with an empty diff passes", () => {
  const base = git("rev-parse", "main");
  git("switch", "--quiet", "-c", "fix/empty-diff");
  git("commit", "--quiet", "--allow-empty", "-m", "chore: no changes");
  const head = git("rev-parse", "HEAD");
  git("switch", "--quiet", "main");
  const result = scanWith({ STUB_LOG_LINE: "DBG Note: this number might be smaller than expected due to commits with no additions" }, base, head);
  assert.equal(result.ok, true, result.output);
});

test("a pull request holding a merge of three or more parents fails, because git gives it no remerge patch", () => {
  const base = git("rev-parse", "main");
  const tips: string[] = [];
  for (const n of [1, 2, 3]) {
    git("switch", "--quiet", "-c", `fix/octopus-${n}`, base);
    tips.push(commit(`octopus-${n}.txt`, `${n}\n`, `fix: branch ${n}`));
  }
  git("switch", "--quiet", "-c", "fix/octopus", base);
  git("merge", "--quiet", "--no-edit", ...tips);
  const head = git("rev-parse", "HEAD");
  assert.equal(git("rev-list", "--min-parents=3", "--count", head), "1");
  git("switch", "--quiet", "main");
  const result = scan(base, head);
  assert.equal(result.ok, false);
  assert.match(result.output, /three or more parents/);
  assert.ok(result.output.includes(head), result.output);
});

test("a range that is not two commit hashes fails", () => {
  const main = git("rev-parse", "main");
  for (const args of [["main", "feat/other"], [main], [`${main} --all`, main]]) {
    const result = scan(...args);
    assert.equal(result.ok, false, args.join(" "));
    assert.match(result.output, /base and a head commit hash/, args.join(" "));
  }
});

test("a scan with no range covers every ref, as pushes to main and the weekly run need", () => {
  const result = scan();
  assert.equal(result.ok, false);
  assert.match(result.output, /leaks found/);
});
