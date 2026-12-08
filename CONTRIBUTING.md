# Contributing to Orbit

Thanks for helping. This guide covers setting up Orbit for development, the checks a change must pass, and how pull requests work. Read [ARCHITECTURE.md](ARCHITECTURE.md) first if you plan to change a route, a table, or the chat stream.

## Set up

1. Install the tools in the README's [requirements table](README.md#requirements).
2. Clone the repository and run `npm ci`.
3. Run `npm run dev`. The dev server listens on `http://127.0.0.1:3210`.
4. Create the account, then add a provider on the **Settings** page. For work that does not need a real model, run the mock provider with `node scripts/qa/mock-provider.mjs`. It picks a free port and prints its base URL (`mock provider on http://127.0.0.1:<port>/v1`). Use that URL with any key.

Development uses `data/orbit.db` in the repository. To start over, stop the server and delete `data/orbit.db`, `data/orbit.db-wal`, `data/orbit.db-shm`, and `data/auth-secret`.

## Check your change

Run these from the repository root. Each one must exit 0.

```sh
npm test
npm run typecheck
npm run build
```

`npm run lint` checks the React hook rules in `src/`. It does not have to pass yet, because some findings predate it.

Tests live next to the code as `*.test.ts` and `*.test.tsx`, and run with Node's test runner through `tsx`. `npm test` gives each test file its own temporary data directory. To run one file, use `node --import tsx --import ./scripts/test-data-dir.mjs --test <file>`. Write a test that a user of the code would recognize: a return value, a stored row, a response status, or rendered text. Avoid tests that check which internal function ran.

A change that users can see also needs a live check. The [verify-orbit skill](.agents/skills/verify-orbit/SKILL.md) starts a server with an empty database in `.verify/sandbox` and drives each feature through the same requests the pages send. Its `features/` folder has one recipe per feature. It runs on Linux and macOS. On macOS it asks the system `ps`, `lsof` and `sysctl` about processes and ports, where Linux reads `/proc`. CI runs only on Linux, so the tests also run the macOS lookups there with `ORBIT_PROCESS_LOOKUP=ps` ([ADR 0007](docs/adr/0007-verify-orbit-on-macos.md)).

## Automated checks

GitHub Actions runs the checks on every pull request and every push to `main`, and once a week. The workflows live in `.github/workflows/`. Each job runs on GitHub's hosted `ubuntu-24.04` runner ([ADR 0003](docs/adr/0003-ci-on-github-hosted-runners.md)). The `CI` workflow runs these jobs, and the last one, `Full suite passed`, succeeds only when all of them do.

- **Typecheck, test, build.** `npm run typecheck`, `scripts/ci/test-with-ollama.sh`, and `npm run build` on Node 24, which the Docker image uses, and on Node 22. The React hooks lint and the TLA+ model check run once, on the Node 24 leg. The typecheck script runs tsrs. The job also runs `npm run lint`, which runs oxlint with only the React hook rules `rules-of-hooks` and `exhaustive-deps`. The job shows the lint findings but does not fail on them yet. Next.js runs its TypeScript check during the build. The unit job starts its own pinned Ollama service, verifies the public embedding model's digest, and uses the same weights with two inference threads to match the container's two-CPU limit. CI allows each test file 270 seconds from the time it starts. When a file exceeds that limit, CI names the file and stops the suite. The CI job has a 30-minute limit. The job fails if any test is skipped, marked todo, cancelled, or missing a verdict. It also runs the sandbox against real Docker, so the job pulls the pinned images first. A local run needs a Docker daemon and the same images, because the sandbox never pulls one. The pull commands are in the README.
- **End to end.** The verify-orbit drives and browser scenarios, in three suites. CI runs the `browse` suite as two jobs, each with every second scenario in name order; `scripts/qa/ci-e2e.sh browse 1/2` runs the first of them. Each job starts its own server and keeps its screenshots and logs as a workflow artifact for seven days. Run one locally with `scripts/qa/ci-e2e.sh core`, `browse`, or `sandbox`, after `npm run build` and with the port in `ORBIT_VERIFY_PORT` free, default `3210`. The script needs Bash 4 or later first on `PATH`. macOS ships Bash 3.2, so install a newer one there, for example with `brew install bash`. Under an older shell the script stops at once and says so. Set `ORBIT_VERIFY_PORT=3230` to use another port. The `sandbox` suite also needs Docker and the pinned images. The browse and sandbox suites find scenarios by name, so a new scenario runs without an edit. Scenarios that need a real provider are not run.
- **Docker image.** Lints the Dockerfile, validates both Compose files, builds the image, starts it, and waits for `/api/setup`. Before the build, `scripts/qa/assert-docker-context.sh` puts marker files in nested `data/`, `.env`, `node_modules`, `.next`, `.verify/` and `.claude/worktrees/` and `.worktrees/` folders and fails if `.dockerignore` lets any of them into an image. `scripts/qa/assert-nonroot.sh` starts the image three ways and requires a non-root server process each time. The ways are the default user, root the way Compose does, and a data volume that an older root image left behind.
- **Workflow files.** `actionlint` and `zizmor` check the workflows themselves.

Every third-party action is pinned to a commit SHA and every tool image to a digest. The local `setup-orbit` action comes with the checkout. Update a pin on purpose, and keep the version comment next to it.

## Security checks

The `Security` and `CodeQL` workflows run on every pull request, every push to `main`, and once a week. GitHub's own code scanning, dependency review, and secret scanning only show alerts, so each job does its own failing with this repository's rules and allowlists. `Security passed` succeeds only when all the `Security` jobs do.

- **Secrets.** `gitleaks` redacts what it finds, through `scripts/ci/gitleaks-gate.sh`. On a pull request and on a push to `main`, it scans the history reachable from the tested commit, which is every ancestor of the merge ref, plus each merge's diff against each parent. A fixture on another branch does not fail your pull request. The weekly and manual runs scan every ref, with each merge's diff against each parent, because a key on any branch of a public repository is already exposed. The gate also fails when git reports an error or gitleaks scans no commits, because gitleaks itself exits 0 in both cases. `.gitleaks.toml` allows one fake secret that a test wrote in three old commits. Do not put a real key in a test. Make a fake one at run time.
- **Dependencies.** OSV-Scanner reads `package-lock.json` through `scripts/ci/osv-gate.sh`. On a pull request it fails only for vulnerabilities the change adds, which includes another copy of a vulnerable package and a dev dependency that becomes a production one. On `main` and on the weekly run it fails for a vulnerable production dependency and only warns about dev dependencies.
- **Semgrep.** Scans the source and the Docker files with the TypeScript, React, Next.js, OWASP, secrets, and Docker rule packs. The Dockerfile scan includes the non-root user rule.
- **CodeQL.** Runs the `security-extended` queries. The SARIF results are a workflow artifact. `scripts/ci/codeql-gate.sh` fails for any finding that is not in `.github/codeql/known-findings.txt`. A finding is a rule, a file, and a line hash, so a second finding in a listed file is new. Fix a finding. Do not list it. Delete a line from the file when its finding is gone, and the job warns until you do.

## Change the database

1. Edit `src/lib/db/schema.ts`.
2. Run `npm run db:generate` to write a migration into `drizzle/`.
3. For SQL that Drizzle cannot describe, such as FTS5 or `sqlite-vec` tables, run `npx drizzle-kit generate --custom --name <name>` and write the SQL by hand.
4. Run the migration against a copy of a real database before you open the pull request.

## Dependency overrides

An `overrides` entry in `package.json` is a temporary workaround, and JSON cannot hold a comment, so this section is the comment beside it. Every entry lists why it exists, when to remove it, and the open issue that tracks its removal. Delete an entry in the pull request that closes its issue. The suite check `src/lib/dependency-overrides.test.ts` fails an entry whose package has left `package-lock.json`, and an entry with no line here.

- `@esbuild-kit/core-utils` pins `esbuild` to 0.25.12. drizzle-kit 0.31.11 reaches that deprecated package through `@esbuild-kit/esm-loader`. That chain asks for esbuild `~0.18.20`, which carries GHSA-67mh-4wv8-2f99 (#71, #80). Remove the entry when a drizzle-kit upgrade stops installing `@esbuild-kit/`, which `npm ls @esbuild-kit/core-utils` printing `(empty)` shows. Tracked in #237.

## Dependency patches

A file in `patches/` is a temporary workaround. `npm ci` applies each one through `patch-package --error-on-fail` in the `postinstall` script, so an install, the Docker build included, fails when a patch no longer applies. `patch-package` is a runtime dependency, so `npm ci --omit=dev` applies the patches too. Every patch is listed here with why it exists, when to remove it, and the open issue that tracks its removal. To change a patch, edit the files under `node_modules/`, run `npx patch-package <package>`, and run the check its entry names.

- `@assistant-ui/core` opens the tool-invocation stream of a thread runtime only for its first live tool call, and closes it when the runtime is disposed for good. Without it, every visit to a chat keeps that chat's runtime and messages in the tab's memory (#308). `browse chat-visits` checks the close, and `src/components/chat/chat-runtime.test.tsx` checks that a render React throws away opens no stream. Remove the patch when a release of `@assistant-ui/core` does both itself, which those two checks passing without the patch show. Tracked in #400.

## Work on a planned slice

Planned features are built as slices. Each one has a plan in [`docs/slices/`](docs/slices/README.md) with its scope, files, and proof. Every slice follows the same three steps: reproduce the gap and write failing tests, make the tests pass, then prove the change with verify-orbit and post the output.

## Branches and commits

- Name branches `<type>/<kebab-topic>`, such as `fix/palette-escape`. The type is one of `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, or `ci`.
- Write commit subjects in the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) style: `feat: add web search tool`.
- Keep a pull request to one change. A refactor that a feature needs can go first, in its own pull request.

## Pull requests

1. Open the pull request as a draft while you work.
2. Fill in the template. Say what changed for the user and how you checked it.
3. Post your proof as a comment: the commands you ran with their real output, and screenshots when something visible changed. Do not commit logs, screenshots, or reports.
4. Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for any change a user would notice.
5. Mark the pull request ready when the checks pass and every review comment is fixed or answered.

Pull requests are squash-merged, so the pull request title becomes the commit subject on `main`.

A workflow, `Pull request checks`, enforces the rules above. It fails when the title does not start with one of the branch types and a colon, when the branch is not named `<type>/<kebab-topic>`, with a topic of lowercase words joined by hyphens, and, once the pull request is ready, when the description lacks the template sections, has them out of template order, or a `feat`, `fix`, or `perf` change to shipped code leaves the text under `## [Unreleased]` in `CHANGELOG.md` unchanged. A draft only needs a good title and branch. Add the `skip-changelog` label when nothing changes for a user. Pull requests that a bot opens, such as Dependabot and ImgBot, are exempt. The author decides, not the branch name. `scripts/ci/pr-checks.sh` holds the rules, and `src/lib/pr-checks.test.ts` tests them.

Dependabot opens update pull requests once a month for npm packages, GitHub Actions, the Dockerfile, and the Compose files. It puts all npm updates in one pull request and all GitHub Actions updates in another. It waits seven days after a release before it proposes it. It skips Node.js majors above 24 for the Docker image and for `@types/node`, because the image runs Node 24. Review them like any other pull request. It cannot update the image digests in `src/lib/sandbox/images.ts` or the tool images pinned in the workflows, so update those by hand.

## Report a bug or ask for a feature

Open an issue with the bug or feature template. For a security problem, follow [SECURITY.md](SECURITY.md) instead.

## Code of conduct

Everyone who takes part in this project follows the [code of conduct](CODE_OF_CONDUCT.md).
