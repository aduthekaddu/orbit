import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

const script = path.join(process.cwd(), "scripts/ci/gitleaks-gate.sh");
const config = path.join(process.cwd(), ".gitleaks.toml");
const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const dockerUsable = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;
const skip = !dockerUsable && "Docker is needed to run the pinned gitleaks image";
// The first run pulls the image.
const timeout = 300_000;
let directory: string;

// A GitHub token shape the default rules match. It is made here so no file holds the value.
function fakeToken() {
  return `ghp_${Array.from({ length: 36 }, () => alphabet[randomInt(alphabet.length)]).join("")}`;
}

const gitEnv = (home: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "",
  NODE_ENV: "test",
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});

function createRepo(name: string) {
  const repo = path.join(directory, name);
  fs.mkdirSync(repo, { mode: 0o755 });
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8", env: gitEnv(directory) });
  const mustGit = (...args: string[]) => {
    const result = git(...args);
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  };
  mustGit("init", "--initial-branch=main");
  fs.copyFileSync(config, path.join(repo, ".gitleaks.toml"));
  const commit = (file: string, content: string, message: string) => {
    fs.writeFileSync(path.join(repo, file), `${content}\n`);
    mustGit("add", "--all");
    mustGit("commit", "--message", message);
  };
  commit("README.md", "base", "chore: start");
  return { repo, git, mustGit, commit };
}

function gate(repo: string, scope: "head" | "all", token: string) {
  const result = spawnSync("bash", [script, scope], {
    encoding: "utf8",
    env: { ...process.env, GITLEAKS_SOURCE: repo },
    timeout,
  });
  const output = `${result.stdout}${result.stderr}`;
  assert.equal(output.includes(token), false, "the report must redact the value");
  return { ok: result.status === 0, output };
}

before(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-gitleaks-gate-"));
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test("a key on an unrelated branch fails the scan of every ref and passes the scan of the checked-out history", { skip, timeout }, () => {
  const token = fakeToken();
  const { mustGit, commit } = createRepo("unrelated");
  mustGit("switch", "--create", "other");
  commit("fixture.txt", `token = ${token}`, "test: add a fixture");
  mustGit("switch", "main");
  commit("notes.md", "clean", "docs: add notes");

  const all = gate(path.join(directory, "unrelated"), "all", token);
  assert.equal(all.ok, false, all.output);
  assert.match(all.output, /leaks found: 1/);

  const head = gate(path.join(directory, "unrelated"), "head", token);
  assert.equal(head.ok, true, head.output);
  assert.match(head.output, /no leaks found/);
});

test("a key that only a merge conflict resolution adds fails the scan of the checked-out history", { skip, timeout }, () => {
  const token = fakeToken();
  const { git, mustGit, commit } = createRepo("merge");
  commit("shared.txt", "base", "chore: add a shared file");
  mustGit("switch", "--create", "side");
  commit("shared.txt", "side", "chore: change it on the side");
  mustGit("switch", "main");
  commit("shared.txt", "main", "chore: change it on main");
  assert.equal(git("merge", "side").status, 1, "the merge must stop on a conflict");
  fs.writeFileSync(path.join(directory, "merge", "shared.txt"), `token = ${token}\n`);
  mustGit("add", "shared.txt");
  mustGit("commit", "--message", "chore: merge side");

  const head = gate(path.join(directory, "merge"), "head", token);
  assert.equal(head.ok, false, head.output);
  assert.match(head.output, /leaks found: [12]/);
});

test("a key anywhere in the checked-out history fails the scan, also after a later commit removes it", { skip, timeout }, () => {
  const token = fakeToken();
  const { commit } = createRepo("ancestor");
  commit("fixture.txt", `token = ${token}`, "test: add a fixture");
  commit("fixture.txt", "removed", "test: remove the fixture");

  const head = gate(path.join(directory, "ancestor"), "head", token);
  assert.equal(head.ok, false, head.output);
  assert.match(head.output, /leaks found: 1/);
});

test("an unknown scope is a usage error", () => {
  const result = spawnSync("bash", [script, "everything"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage/);
});
