# Orbit

Orbit is a self-hosted chat app for OpenAI-compatible models and Anthropic. You can run it for yourself, for a team, or for a community. Orbit keeps each account’s chats in a local SQLite file.

![An Orbit chat with a reasoning disclosure, a table, and a code block](docs/design/screenshots/11-done.png)

## What it can do

- Stream replies from any OpenAI-compatible endpoint. You set a base URL, an API key, and a model.
- Show the model's reasoning in a collapsible **Thought** section, with a low, medium, or high effort setting.
- Render cards, tables, metrics, lists, and callouts that the model builds with the `render_ui` tool.
- Edit a sent message and run it again, or edit a reply or a single code block in place.
- Keep earlier prompts and replies when editing or regenerating, and switch versions with the message arrows.
- Preview HTML, SVG, JSX, and TSX code in a sandboxed panel.
- Stop a reply mid-stream and keep the text that arrived.
- Find chats with the command palette (⌘K or Ctrl+K) and move around with keyboard shortcuts.
- Find a message by its text and give new chats short model-written titles.
- Search the web through SearXNG or Tavily and answer with source links.
- Read your GitHub repositories, issues, and pull requests when you save a GitHub token.
- Connect remote MCP servers, review their tools, and set each tool to Off, Ask, or Always.
- Remember facts across chats. The model saves a memory, and a `/memory` page lists, searches, edits, and deletes them.
- A nightly job turns the day's chats into memories.
- Keep accounts, chats, and settings in `data/orbit.db`. Provider keys stay on the server.
- Work on a phone at 390 px wide.
- Run short Python and JavaScript programs in isolated containers when the operator enables the code sandbox.
- Give each account its own chats, memories, appearance, and GitHub settings.

Planned features are listed in the [roadmap](docs/roadmap.md).

## Learn more

- [Architecture](ARCHITECTURE.md) explains how a chat turn moves through the code.
- [Contributing](CONTRIBUTING.md) covers development, tests, and pull requests.
- [Security](SECURITY.md) says how to report a vulnerability.
- [Changelog](CHANGELOG.md) lists what changed in each version.
- Orbit is released under the [MIT License](LICENSE).

## Install

### Requirements

| Requirement | Version | Needed for |
| --- | --- | --- |
| An API key for an OpenAI-compatible endpoint or for Anthropic | Any | Chat |
| Docker with the Compose plugin | Compose v2 (`docker compose`) | Running with Docker |
| Node.js | 22 or later | Running from source |
| npm | 10 or later | Running from source |
| Python 3, `make`, and a C++ compiler | Any | Building `better-sqlite3` from source when no prebuilt binary fits your platform |

### Run with Docker

1. Clone the repository and enter it.

	```sh
	git clone https://github.com/aduthekaddu/orbit.git
	cd orbit
	```

2. Optional: copy `.env.example` to `.env` and fill in `ORBIT_BASE_URL`, `ORBIT_API_KEY`, and `ORBIT_MODEL`. When you create your account, Orbit saves them as your first provider connection and default model. You can also add connections later on the **Settings** page.

3. Build and start the container.

	```sh
	docker compose up -d --build
	```

4. Open <http://127.0.0.1:3210> and create your account.

The server process runs as the `node` user, uid 1000. Compose starts the entrypoint as root so it can give `./data` to that user, then drops root before the server listens. After the first start, `./data` is owned by uid 1000. The container stores its data in `./data`. Compose publishes the app on `127.0.0.1:3210` and SearXNG on `127.0.0.1:8888`. Other machines cannot reach either port. Existing databases keep their saved settings. Add `http://searxng:8080` under **Admin > Search** when upgrading a Compose installation.

Earlier images ran the server as root, so an existing `./data` belongs to root. `docker compose up -d --build` fixes that on the next start. If you build and start the image with `docker run`, start it once as root:

	```sh
	docker build --tag orbit .
	docker run --detach --user 0:0 --publish 127.0.0.1:3210:3210 --volume "$PWD/data:/app/data" orbit
	```

The entrypoint gives `/app/data`, or the directory in `ORBIT_DATA_DIR` when you set it, to uid 1000 and drops root before the server starts. Later starts do not need `--user 0:0`. If you leave it out while the directory belongs to root, the container stops at once and `docker logs` shows these steps. You can also run `sudo chown -R 1000:1000 data` yourself.

### Run from source

1. Clone the repository and install the dependencies.

	```sh
	git clone https://github.com/aduthekaddu/orbit.git
	cd orbit
	npm ci
	```

2. Build and start the server.

	```sh
	npm run build
	npm start -- -p 3210 -H 127.0.0.1
	```

3. Open <http://127.0.0.1:3210> and create your account. The first chat asks for a provider connection: an OpenAI-compatible base URL and API key, or an Anthropic API key. Then pick the default model.

For development with hot reload, run `npm run dev` instead of steps 2 and 3.

### Choose a hosting mode

The first account is the admin. Open **Admin → Hosting** to choose how people join and whose provider connections they use.

| Mode | Who can join | Provider connections |
| --- | --- | --- |
| Personal | Signup closes after the first account. | The admin’s own connections. |
| Team | The admin shares a single-use invite that expires after seven days. | Members use the admin’s connections and choose their own default model. |
| Community | Signup is by invite. The admin can open signup to anyone. | Each account adds its own connection. Provider URLs must use public HTTPS. |

An invite link appears when you create it. Copy it before leaving the page. Changing hosting modes revokes pending invites. With other accounts present, switching between Team and Community asks you to confirm first. To return to Personal, first remove the other accounts under **Admin → Users**. Removing an account signs it out and deletes its data.

### Configuration

Every variable is optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `ORBIT_BASE_URL`, `ORBIT_API_KEY`, `ORBIT_MODEL` | Empty | When the first account is created, save an OpenAI-compatible connection from the base URL and key, with `ORBIT_MODEL` as the default model. After that, connections live in the database and these variables are not read again. |
| `ORBIT_SECRET_KEY` | Generated into `data/secret-key` | 64 hex characters. The key that encrypts provider API keys and base URLs, the Tavily key, GitHub tokens, and MCP server credentials. See [Back up your data](#back-up-your-data). |
| `ORBIT_ANTHROPIC_BASE_URL` | `https://api.anthropic.com/v1` | Where Anthropic connections send messages and list models. |
| `ORBIT_SEARXNG_URL` | Empty, or `http://searxng:8080` in Compose | Seed the instance search URL on a new database. For a local Next.js server, use `http://127.0.0.1:8888`. |
| `ORBIT_TAVILY_API_KEY` | Empty | Seed the instance Tavily key on a new database. Tavily runs when SearXNG fails or returns no results. |
| `ORBIT_GITHUB_TOKEN` | Empty | Seed the first admin account’s GitHub token when that account signs up. Tools stay read-only and cover repositories, issues, and pull requests. The token is sent only to `api.githubcopilot.com`, `github.com`, and `api.github.com` over HTTPS. |
| `ORBIT_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama base URL for memory embeddings. The model is `nomic-embed-text`. Compose defaults to `http://host.docker.internal:11434`. |
| `ORBIT_DOCS_URL` | `https://github.com/aduthekaddu/orbit/blob/main/` | Where Orbit's links to its documentation start, such as **Setup instructions** beside **Text search only**. A fork can point it at its own copy. |
| `ORBIT_DREAM_HOUR` | `3` | Seed the nightly memory hour on install or upgrade. Change it under **Admin > Dreaming**. The Docker image runs UTC unless `TZ` is set, so 3 means 03:00 UTC there. |
| `ORBIT_SANDBOX` | Off | Source builds use `on` to enable `run_code`. Compose requires the [sandbox override](#enable-the-code-sandbox). Settings shows whether it is on. |
| `DOCKER_HOST` | Local Docker socket for source builds | Configure the local connection for source builds. Default Compose omits it. The sandbox override sets a private proxy. Remote Docker hosts are unsupported. |
| `ORBIT_DATA_DIR` | `./data` | Where Orbit keeps `orbit.db`, `secret-key`, `auth-secret`, and uploaded files in `files/`. |
| `ORBIT_FILES_MAX_MB` | `1024` | Each account's file storage, in MiB. A file counts once for each upload of it until it is deleted. |
| `BETTER_AUTH_SECRET` | Generated into `data/auth-secret` | The key that signs session cookies. |
| `BETTER_AUTH_URL` | `http://127.0.0.1:3210` | The URL you open Orbit at. |
| `ORBIT_TRUSTED_ORIGINS` | Empty | Extra origins, separated by commas, that may sign in and send API writes. Needed when you serve Orbit on another port or host. Sign-in accepts wildcard patterns. An API write the browser marks `same-origin` passes; every other write matches each origin exactly, not as a wildcard. |
| `ORBIT_PUBLIC_URL` | Empty | The public address behind a Cloudflare tunnel, such as `https://orbit.example.com`. It becomes the auth URL and a trusted origin. `127.0.0.1:3210` still signs in. See [Deploy behind Cloudflare](#deploy-behind-cloudflare). |
| `CLOUDFLARE_TUNNEL_TOKEN` | Empty | The tunnel token. Only the `cloudflared` container reads it, as a file secret. |

### Back up your data

Orbit keeps everything in its data directory, `./data` unless `ORBIT_DATA_DIR` says otherwise. Stop Orbit, then copy the whole directory. Keep `secret-key` with `orbit.db`. Orbit uses it to encrypt provider API keys and base URLs, the Tavily key, GitHub tokens, and MCP server credentials. If you restore the database without the key, enter those credentials again. If you set `ORBIT_SECRET_KEY`, keep that value instead. The upgrade that encrypts provider base URLs stops, and changes nothing, when the key in use cannot read the API key of a connection that has a base URL, and it names those connections. Restore the old key and start Orbit again. If that key is lost for good, start the previous release, enter each named connection's API key again or delete the connection in Settings, then upgrade. An Anthropic connection has no base URL, so a lost key alone does not stop the upgrade. `auth-secret` signs sessions. Without it, you sign in again.

Uploaded files live in `files/` inside the same directory, so copy it with `orbit.db`. A restore that has the database but lost a file shows that file as missing in its chat, and later replies leave it out. The Compose bind mount already covers `files/`.

### Memory embeddings

Orbit stores memories in SQLite. It asks Ollama for a vector so a later question can find a fact that does not share the same words. Pull the embedding model once:

```sh
ollama pull nomic-embed-text
```

A local Next.js server uses `http://127.0.0.1:11434` when `ORBIT_OLLAMA_URL` is empty. Compose reaches Ollama on the host at `http://host.docker.internal:11434`. To run Ollama as its own Compose service, set `ORBIT_OLLAMA_URL=http://ollama:11434` and add that service yourself. If Ollama is down, memory keeps working on full-text search alone, and Orbit adds the missing vectors once Ollama answers again. Until then `/memory`, `/tools`, and the composer's tools sheet show Memory as **Text search only**, with **Test**, and for an admin a link to these steps. **Test** asks Ollama again.

### Enable the code sandbox

Pull both pinned images before the first run.

```sh
docker pull python:3.13-slim@sha256:d0a9e379c0c588befb0e427db17ca9731751d281f32c6cb1a90a1277b680bdad
docker pull node:22-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d
```

For Compose, enable the tool and its private Docker proxy with the sandbox override.

```sh
docker compose -f docker-compose.yml -f docker-compose.sandbox.yml up -d --build
```

The default Compose deployment has no Docker proxy or Docker API connection. For a source build, start with `ORBIT_SANDBOX=on npm start -- -p 3210 -H 127.0.0.1`.

Each run has only the image's standard library. It has no network or persistent files. See [Security](SECURITY.md#code-sandbox) for limits and the Docker proxy trade-off.

On Linux with cgroup v2, the `systemd` cgroup driver can remove a container's cgroup before Docker records an out-of-memory kill. When Docker misses that event, the run shows `Exit 137`. On a dedicated sandbox host, you can use `native.cgroupdriver=cgroupfs` in the Docker daemon's `exec-opts` to avoid this race. The setting applies to every container the daemon starts. See [Configure the Docker cgroup driver](https://docs.docker.com/reference/cli/dockerd/#configure-cgroup-driver).

### Deploy behind Cloudflare

You can reach Orbit from a phone or another computer through a Cloudflare tunnel. The tunnel makes an outbound connection to Cloudflare, so no port opens on your machine. Cloudflare Access can check who reaches the tunnel. Orbit uses its own account sign-in in every mode.

```text
phone → Cloudflare → Access login → tunnel → cloudflared container → http://orbit:3210 → Orbit sign-in
```

You need a Cloudflare account with a domain on it. The free plan covers tunnels and Access.

1. Run the wizard. It walks you through the dashboard steps, saves the tunnel token and `ORBIT_PUBLIC_URL` to `.env`, and never prints the token.

	```sh
	scripts/deploy-wizard.sh
	```

	The wizard covers five steps: create a tunnel, route your hostname to `http://orbit:3210`, add a self-hosted Access application, allow only your email with a 24 hour session, and start the tunnel.

2. Start Orbit with the `public` profile, if the wizard did not already.

	```sh
	docker compose --profile public up -d --build
	```

	With the sandbox override, add `-f docker-compose.yml -f docker-compose.sandbox.yml` before `--profile public`.

3. If you use Access, check it from a signed-out browser. An unauthenticated request to the public URL answers `302` to a `cloudflareaccess.com` address.

	```sh
	curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://orbit.example.com/
	```

For Team, add each member’s email to the Access Allow policy before sending their Orbit invite. For Community, you can run without Access or use an Allow policy with **Include → Login Methods → One-time PIN**. This lets anyone who can receive the PIN reach Orbit. Orbit still applies the signup setting you chose. [Cloudflare Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/)

#### Allow signed-out readers to open share links

If you want links to work for readers outside Access, keep the hostname-wide Access application and its Allow policy. Add a self-hosted Access application on the same hostname for `/s/*` and `/_next/static/*` with **Bypass → Include → Everyone**. The first path serves shared pages and frames. The second serves the scripts, styles, and fonts they load. More specific paths take precedence over the hostname-wide policy. [Cloudflare application paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) · [Bypass a public endpoint](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/#bypass-a-public-endpoint)

In a fresh browser session, open a published link and its artifact. Check that the link and its static assets load. Visit `/` and `/api/chats` in the same session and confirm that both still redirect to Access.

A plain `docker compose up` starts no tunnel. Orbit stays on `127.0.0.1:3210` on your machine either way. With an `https` public URL, the session cookie is marked `Secure`, and browsers still accept it on `http://127.0.0.1:3210`. See [Security](SECURITY.md#cloudflare-access) for what Access protects.
