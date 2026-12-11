import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach, mock } from "node:test";
import { pathToFileURL } from "node:url";
import type { Spec } from "@json-render/core";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReadOnlyWidget, SpecView } from "@/components/genui/render-ui";
import { artifactKey } from "@/lib/artifacts/detect";
import { getDb, type OrbitDb } from "@/lib/db";
import { artifacts, chats, messages, shares, user } from "@/lib/db/schema";
import { fileRefPart } from "@/lib/files/limits";
import { claimPromptFiles, uploadFile } from "@/lib/files/store";
import { SharedPage } from "@/components/share/shared-thread";
import { catalog } from "@/lib/genui/catalog";
import { FIGURES } from "@/lib/genui/figures";
import { calloutShowsNote, parseRenderSpec } from "@/lib/genui/spec";
import { parseViewer } from "@/lib/policy";
import { sharePreviewSchema } from "@/lib/share/contract";
import { proxy } from "@/proxy";

const origin = "https://orbit.example";
const previousPublicUrl = process.env.ORBIT_PUBLIC_URL;
const owner = parseViewer({ id: "fixture-private-owner", role: "member" });
const other = parseViewer({ id: "fixture-other-owner", role: "admin" });
const chatId = "fixture-private-chat";
const rootId = "fixture-private-root";
const leafId = "fixture-private-selected";
const headId = "fixture-private-head";
const privateName = "fixture-private-file.txt";
const privateFileText = "fixture-private-file-bytes";
const title = "Packing list";
const artifactTitle = "Reviewed map";
const prompt = "Help me prepare for the trip.";
const siblingText = "Only on the saved head";
const artifactHtml = "<h1>Map for the trip</h1>";
const artifactText = ["Here is the map.", "```python\nprint(1)\n```", "```html\n" + artifactHtml + "\n```"].join("\n\n");
const toolName = "mcp_fixture_private_lookup";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const snapshotHash = (value: unknown) => sha256(JSON.stringify(value));
const publishedAt = Date.UTC(2026, 0, 2, 3, 4, 5);
const day = 86_400_000;
const previewPath = `/api/chats/${chatId}/share/preview`;
const sharePath = `/api/chats/${chatId}/share`;
const frameHeaders = { "sec-fetch-dest": "iframe" };

const expectedSnapshot = {
  version: 1,
  title,
  messages: [
    { id: "m0", role: "user", parts: [{ type: "text", text: prompt }, { type: "file" }] },
    { id: "m1", role: "assistant", parts: [
      { type: "text", text: artifactText },
      { type: "tool", label: "Remote tool", outcome: "succeeded" },
    ] },
  ],
  artifacts: [{ key: artifactKey("m1", 0, 1), title: artifactTitle }],
};
const previewRequest = { leafId };
const publishRequest = { leafId, expiry: "never", previewHash: snapshotHash(expectedSnapshot) };
const privateMarkers = [
  owner.id, chatId, rootId, leafId, privateName, privateFileText, "text/plain", siblingText, toolName,
  "fixture-private-input", "fixture-private-result", "fixture-private-approved-id",
  "fixture-private-pending-id", "fixture-private-call-view", "fixture-private-mcp-server",
  "fixture-private-file-context", "fixture-private-reasoning", "fixture-private-lineage",
  "fixture-private-derived-title", "fixture-private-artifact-id", "Pending fixture detail",
];

let db: OrbitDb;
let fileId: string;
let temp: string | undefined;
let hooks: ReturnType<typeof registerHooks> | undefined;

before(() => {
  process.env.ORBIT_PUBLIC_URL = origin;
  db = getDb();
  db.insert(user).values([
    { ...owner, name: "Share fixture owner", email: "share-owner@orbit.test" },
    { ...other, name: "Share fixture admin", email: "share-admin@orbit.test" },
  ]).run();
  temp = mkdtempSync(join(tmpdir(), "orbit-share-session-"));
  const stub = join(temp, "session.cjs");
  writeFileSync(stub, `
    exports.sessionFrom = async (request) => {
      const viewer = [${JSON.stringify(owner)}, ${JSON.stringify(other)}].find(({ id }) => id === request.headers.get("x-test-viewer"));
      return viewer ? { user: viewer } : null;
    };
    exports.unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });
  `);
  hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "@/lib/session") return { url: pathToFileURL(stub).href, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
});

beforeEach(async () => {
  const createdAt = new Date(publishedAt);
  db.delete(chats).run();
  db.insert(chats).values([
    { id: chatId, userId: owner.id, headId, title, createdAt, updatedAt: createdAt },
    { id: "second-chat", userId: owner.id, headId: "second-leaf", title: "Other chat", createdAt, updatedAt: createdAt },
  ]).run();
  const blob = new Blob([privateFileText]);
  const upload = await uploadFile(owner.id, {
    rawName: privateName, uploadKey: "share-fixture-upload", declaredLength: blob.size,
    body: blob.stream(), signal: new AbortController().signal,
  });
  assert.ok("receipt" in upload, "store the synthetic attachment");
  fileId = upload.receipt.id;
  const promptParts = [{ type: "text", text: prompt }, fileRefPart(upload.receipt)];
  db.insert(messages).values([
    { id: rootId, chatId, parentId: null, role: "user", content: prompt, position: 0, createdAt, parts: JSON.stringify(promptParts) },
    { id: leafId, chatId, parentId: rootId, role: "assistant", content: artifactText, position: 1, createdAt, parts: JSON.stringify([
      { type: "reasoning", text: "fixture-private-reasoning" },
      { type: "text", text: artifactText },
      { type: "data-file-context", id: "file-context", data: { text: "fixture-private-file-context" } },
      { type: `tool-${toolName}`, toolCallId: "fixture-private-call-result", state: "output-available",
        input: { query: "fixture-private-input" }, output: { content: "fixture-private-result" },
        approval: { id: "fixture-private-approved-id", approved: true } },
      { type: `tool-${toolName}`, toolCallId: "fixture-private-call-pending", state: "approval-requested",
        approval: { id: "fixture-private-pending-id" }, input: { query: "Pending fixture detail" } },
      { type: "data-mcp-call", id: "fixture-private-call-view", data: { serverLabel: "fixture-private-mcp-server" } },
    ]) },
    { id: headId, chatId, parentId: rootId, role: "assistant", content: siblingText, position: 2, createdAt,
      parts: JSON.stringify([{ type: "text", text: siblingText }]) },
    { id: "second-leaf", chatId: "second-chat", parentId: null, role: "user", content: "Another prompt", position: 0, createdAt,
      parts: JSON.stringify([{ type: "text", text: "Another prompt" }]) },
  ]).run();
  assert.equal(claimPromptFiles({ userId: owner.id, chatId, messageId: rootId, parts: promptParts, retainable: new Map() }), null);
  db.insert(artifacts).values({
    id: "fixture-private-artifact-id", userId: owner.id, chatId, messageId: leafId, textOrdinal: 0, blockIndex: 1,
    kind: "html", language: "html", code: artifactHtml + "\n", derivedTitle: "fixture-private-derived-title",
    userTitle: artifactTitle, lineageId: "fixture-private-lineage", createdAt, updatedAt: createdAt,
  }).run();
});

after(() => {
  hooks?.deregister();
  db?.$client.close();
  if (temp) rmSync(temp, { recursive: true, force: true });
  if (previousPublicUrl === undefined) delete process.env.ORBIT_PUBLIC_URL;
  else process.env.ORBIT_PUBLIC_URL = previousPublicUrl;
});

async function featureModule(relativePath: string, behavior: string) {
  const url = new URL(relativePath, import.meta.url);
  assert.ok(existsSync(url), behavior);
  return import(url.href);
}

async function ownerRequest(
  method: "POST" | "PUT" | "DELETE" | "GET",
  body?: unknown,
  viewer: string | null = owner.id,
  raw?: string,
  revision: number | string | null = 0,
) {
  const [file, pathname] = {
    POST: ["./chats/[id]/share/preview/route.ts", previewPath],
    PUT: ["./chats/[id]/share/route.ts", sharePath],
    DELETE: ["./chats/[id]/share/route.ts", sharePath],
    GET: ["./shares/route.ts", "/api/shares"],
  }[method];
  const handler = (await featureModule(file, `${method} ${pathname} must be available to manage share links`))[method];
  const headers = new Headers();
  if (viewer) headers.set("x-test-viewer", viewer);
  if (body !== undefined) headers.set("content-type", "application/json");
  if ((method === "PUT" || method === "DELETE") && revision !== null) {
    headers.set("if-match", typeof revision === "number" ? `"${revision}"` : revision);
  }
  const request = new Request(origin + pathname, { method, headers, body: raw ?? JSON.stringify(body) });
  const response: Response = await handler(request, { params: Promise.resolve({ id: chatId }) });
  return response;
}

async function json(response: Response, status = 200) {
  assert.equal(response.status, status);
  if (status === 200) assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  return response.json();
}

async function preview() {
  return json(await ownerRequest("POST", previewRequest));
}

async function publish(input = publishRequest) {
  const current = await json(await chatLink());
  const { revision, share } = await json(await ownerRequest("PUT", input, owner.id, undefined, current.revision));
  const url = new URL(share.url);
  assert.equal(url.origin, origin);
  assert.match(url.pathname, /^\/s\/[A-Za-z0-9_-]{43}$/);
  assert.equal(url.search + url.hash, "");
  return { revision, share, token: url.pathname.slice(3) };
}

async function publicShare(token: string, now = Date.now()) {
  const { shareByToken } = await featureModule("../../lib/share/store.ts", "a published token must load its public snapshot");
  return shareByToken(token, now);
}

async function frame(token: string, n = "0", headers: Record<string, string> = frameHeaders) {
  const { GET } = await featureModule("../s/[token]/frame/[n]/route.ts", "a public token must serve its indexed artifact frame");
  const response: Response = await GET(new Request(`${origin}/s/${token}/frame/${n}`, { headers }), { params: Promise.resolve({ token, n }) });
  return response;
}

/** Settings lists a link without the hash of its copy. */
const listed = ({ share: { snapshotHash, ...summary }, revision }: Awaited<ReturnType<typeof publish>>) =>
  (void snapshotHash, { ...summary, revision });

function excludesPrivateContent(body: string) {
  for (const marker of [...privateMarkers, fileId]) assert.equal(body.includes(marker), false, `public content includes ${marker}`);
}

test("preview follows the selected branch and rejects unknown and foreign leaves", async () => {
  const result = await preview();
  assert.equal(result.snapshot.title, title);
  assert.deepEqual(result.snapshot.messages.map(({ id, role }: { id: string; role: string }) => ({ id, role })), [
    { id: "m0", role: "user" }, { id: "m1", role: "assistant" },
  ]);
  assert.match(JSON.stringify(result.snapshot), /Here is the map/);
  assert.equal(JSON.stringify(result.snapshot).includes(siblingText), false);
  const head = await json(await ownerRequest("POST", { leafId: headId }));
  assert.deepEqual(head.snapshot.messages[1].parts, [{ type: "text", text: siblingText }]);
  assert.equal(db.select({ head: chats.headId }).from(chats).where(eq(chats.id, chatId)).get()?.head, headId);
  for (const leafId of ["no-such-leaf", "second-leaf"]) {
    assert.deepEqual(await json(await ownerRequest("POST", { leafId }), 404), { error: "Not found" });
  }
  db.update(messages).set({ parentId: "missing-parent" }).where(eq(messages.id, leafId)).run();
  assert.deepEqual(await json(await ownerRequest("POST", previewRequest), 404), { error: "Not found" });
});

test("publication matches the reviewed snapshot and exposes only public file, tool and artifact fields", async () => {
  const result = await preview();
  assert.deepEqual(result.snapshot, expectedSnapshot);
  assert.deepEqual(result.leftOut, { files: 1, reasoning: 1, toolDetails: 2 });
  assert.equal(result.previewHash, snapshotHash(result.snapshot));
  assert.equal("share" in result, false);
  assert.deepEqual(await json(await ownerRequest("GET")), { shares: [] });

  const { share, token } = await publish({ ...publishRequest, previewHash: result.previewHash });
  const reader = await publicShare(token);
  assert.equal(db.select({ snapshot: shares.snapshot }).from(shares).get()?.snapshot, JSON.stringify(result.snapshot));
  assert.deepEqual(reader, { snapshot: result.snapshot, updatedAt: share.updatedAt });
  assert.equal(JSON.stringify(reader.snapshot), JSON.stringify(result.snapshot));
  excludesPrivateContent(JSON.stringify(reader));

  const response = await frame(token);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/);
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  assert.match(response.headers.get("content-security-policy") ?? "", /\bsandbox allow-scripts\b/);
  const html = await response.text();
  assert.ok(html.includes(artifactHtml));
  excludesPrivateContent(html);
  assert.equal((await frame(token, "1")).status, 404);
  assert.equal((await frame(token, "00")).status, 404);
  assert.equal((await frame(token, "0", { "sec-fetch-dest": "document" })).status, 404);
});

test("a stale confirmation writes nothing and an update keeps the URL after a fresh preview", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: publishedAt });
  const oldTitle = await preview();
  db.update(chats).set({ title: "Edited title" }).where(eq(chats.id, chatId)).run();
  const staleCreate = await json(await ownerRequest("PUT", { ...publishRequest, previewHash: oldTitle.previewHash }), 409);
  assert.equal(staleCreate.snapshot.title, "Edited title");
  assert.equal("share" in staleCreate, false);
  assert.deepEqual(await json(await chatLink()), { revision: 0, share: null });
  assert.deepEqual(await json(await ownerRequest("GET")), { shares: [] });
  const original = await publish({ ...publishRequest, previewHash: staleCreate.previewHash });
  const frozen = await publicShare(original.token);
  const next = await json(await ownerRequest("POST", { leafId: headId }));
  const originalLink = { revision: original.revision, share: original.share };
  assert.deepEqual(await json(await chatLink()), originalLink);
  db.update(chats).set({ title: "Latest title" }).where(eq(chats.id, chatId)).run();

  t.mock.timers.tick(day);
  const staleUpdate = await json(await ownerRequest("PUT", { leafId: headId, expiry: "1d", previewHash: next.previewHash }, owner.id, undefined, original.revision), 409);
  assert.equal(staleUpdate.snapshot.title, "Latest title");
  assert.deepEqual(await json(await chatLink()), originalLink);
  assert.deepEqual(await publicShare(original.token), frozen);
  assert.equal((await frame(original.token)).status, 200);

  const updated = await publish({ leafId: headId, expiry: "1d", previewHash: staleUpdate.previewHash });
  assert.equal(updated.share.url, original.share.url);
  assert.equal(updated.share.updatedAt, new Date(publishedAt + day).toISOString());
  assert.equal(updated.share.expiresAt, new Date(publishedAt + 2 * day).toISOString());
  assert.deepEqual((await publicShare(updated.token)).snapshot, staleUpdate.snapshot);
  assert.equal((await frame(updated.token)).status, 404, "the new branch has no artifact at that index");
  assert.deepEqual(await json(await ownerRequest("GET")), { shares: [listed(updated)] });
});

async function chatLink(viewer: string | null = owner.id) {
  const { GET } = await featureModule("./chats/[id]/share/route.ts", "GET /api/chats/[id]/share must report the chat's link");
  const headers = new Headers(viewer ? { "x-test-viewer": viewer } : {});
  const response: Response = await GET(new Request(origin + sharePath, { headers }), { params: Promise.resolve({ id: chatId }) });
  return response;
}

test("the owner reads a chat's link apart from its preview, with the hash of the copy it shows", async () => {
  const empty = await chatLink();
  assert.equal(empty.headers.get("etag"), '"0"');
  assert.deepEqual(await json(empty), { revision: 0, share: null });
  const first = await preview();
  assert.equal("share" in first, false, "a preview holds only the candidate copy");
  const { revision, share } = await publish({ ...publishRequest, previewHash: first.previewHash });
  const link = await json(await chatLink());
  assert.deepEqual(link, { revision, share });
  assert.equal(link.share.snapshotHash, first.previewHash, "the link shows the copy that was previewed");

  db.update(chats).set({ title: "Edited title" }).where(eq(chats.id, chatId)).run();
  const edited = await preview();
  assert.notEqual(edited.previewHash, link.share.snapshotHash, "an edit after publishing leaves the link on the older copy");
  assert.deepEqual(await json(await chatLink()), link);

  assert.equal((await chatLink(other.id)).status, 404);
  assert.equal((await chatLink(null)).status, 401);
  const revoked = await ownerRequest("DELETE", undefined, owner.id, undefined, revision);
  assert.equal(revoked.status, 204);
  assert.equal(revoked.headers.get("etag"), `"${revision + 1}"`);
  assert.deepEqual(await json(await chatLink()), { revision: revision + 1, share: null });
});

test("links expire at the boundary, including the frame, and can be renewed at the same URL", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: publishedAt });
  const initial = await publish(publishRequest);
  assert.equal(initial.share.expiresAt, null);
  for (const [expiry, duration] of [["1d", day], ["7d", 7 * day], ["30d", 30 * day]] as const) {
    const now = Date.now();
    const renewed = await publish({ ...publishRequest, expiry });
    assert.equal(renewed.share.url, initial.share.url);
    assert.equal(renewed.share.expiresAt, new Date(now + duration).toISOString());
    t.mock.timers.tick(duration - 1);
    assert.ok(await publicShare(renewed.token));
    assert.equal((await frame(renewed.token)).status, 200);
    t.mock.timers.tick(1);
    assert.equal(await publicShare(renewed.token), null);
    assert.equal((await frame(renewed.token)).status, 404);
    assert.deepEqual(await json(await ownerRequest("GET")), { shares: [listed(renewed)] });
  }
});

test("an abandoned revoke cannot remove a newer expiry update in the same millisecond", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: publishedAt });
  const initial = await publish();
  const { revision } = await json(await chatLink());
  const abandonedRevoke = () => ownerRequest("DELETE", undefined, owner.id, undefined, revision);

  const update = await json(await ownerRequest("PUT", { ...publishRequest, expiry: "1d" }, owner.id, undefined, revision));
  assert.equal(update.share.url, initial.share.url);
  assert.equal(update.share.updatedAt, initial.share.updatedAt);
  assert.equal(update.share.snapshotHash, initial.share.snapshotHash);

  const stale = await abandonedRevoke();
  assert.ok(await publicShare(initial.token), "the newer publication must remain public after the abandoned revoke arrives");
  assert.equal(stale.status, 412);
  assert.deepEqual(await json(await chatLink()), update);
});

test("an abandoned update cannot overwrite a link recreated after a revoke", async () => {
  const original = await publish();
  const { revision } = await json(await chatLink());
  const abandonedUpdate = () => ownerRequest("PUT", { ...publishRequest, expiry: "1d" }, owner.id, undefined, revision);

  assert.equal((await ownerRequest("DELETE", undefined, owner.id, undefined, revision)).status, 204);
  const recreated = await publish();
  const stale = await abandonedUpdate();
  assert.equal((await json(await chatLink())).share.expiry, "never", "the stale update must leave the newer expiry intact");
  assert.equal(stale.status, 412);
  assert.equal((await json(await chatLink())).share.url, recreated.share.url);
  assert.equal(await publicShare(original.token), null);
  assert.ok(await publicShare(recreated.token));
});

test("an abandoned create cannot restore sharing after a later create and revoke", async () => {
  const { revision } = await json(await chatLink());
  const abandonedCreate = () => ownerRequest("PUT", publishRequest, owner.id, undefined, revision);
  const current = await publish();
  const { revision: currentRevision } = await json(await chatLink());
  assert.equal((await ownerRequest("DELETE", undefined, owner.id, undefined, currentRevision)).status, 204);

  const stale = await abandonedCreate();
  assert.equal((await json(await chatLink())).share, null, "the newer revoke must leave sharing stopped");
  assert.equal(stale.status, 412);
  assert.equal(await publicShare(current.token), null);
});

test("only the owner can manage a link, and revoke kills the old token even after recreation", async () => {
  const first = await publish(publishRequest);
  assert.deepEqual(await json(await ownerRequest("GET", undefined, other.id)), { shares: [] });
  for (const [method, body] of [["POST", previewRequest], ["PUT", publishRequest], ["DELETE", undefined]] as const) {
    assert.equal((await ownerRequest(method, body, null)).status, 401);
    const revisions = method === "POST" ? [null] : [null, "*", 0, first.revision];
    for (const revision of revisions) {
      const response = await ownerRequest(method, body, other.id, undefined, revision);
      assert.equal(response.status, 404, `${method} with If-Match ${revision}`);
      assert.equal(response.headers.get("etag"), null);
      assert.deepEqual(await response.json(), { error: "Not found" });
    }
  }
  assert.equal((await ownerRequest("GET", undefined, null)).status, 401);
  assert.deepEqual(await json(await chatLink()), { revision: first.revision, share: first.share });
  assert.ok(await publicShare(first.token), "foreign management requests leave the publication live");

  for (let attempt = 0; attempt < 2; attempt++) {
    const { revision } = await json(await chatLink());
    const response = await ownerRequest("DELETE", undefined, owner.id, undefined, revision);
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
  }
  assert.deepEqual(await json(await ownerRequest("GET")), { shares: [] });
  assert.equal(await publicShare(first.token), null);
  assert.equal((await frame(first.token)).status, 404);
  const second = await publish(publishRequest);
  assert.equal((await ownerRequest("DELETE", undefined, owner.id, undefined, first.revision)).status, 412);
  assert.notEqual(second.share.url, first.share.url);
  assert.ok(await publicShare(second.token));
  assert.equal(await publicShare(first.token), null);
  assert.equal((await frame(first.token)).status, 404);
});

test("an anonymous artifact request gets a private 404 for an unused token", async () => {
  const response = await frame("A".repeat(43));
  assert.equal(response.status, 404);
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});

test("the proxy lets anonymous readers reach a share page with a fresh nonce and privacy headers", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const token = "A".repeat(43);
  const url = new URL(`/s/${token}`, origin);
  async function visit() {
    const response = await proxy(new NextRequest(url, { headers: { host: url.host } }));
    assert.equal(response.headers.get("location"), null, "a public share request does not redirect to sign in");
    assert.deepEqual(response.headers.getSetCookie(), []);
    assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
    assert.match(response.headers.get("x-robots-tag") ?? "", /\bnoindex\b/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const csp = response.headers.get("content-security-policy") ?? "";
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1];
    assert.ok(nonce, "the public page's script policy has a nonce");
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(csp.includes(`frame-src ${origin}/s/${token}/frame/`));
    assert.equal(response.headers.get("x-middleware-request-content-security-policy"), csp);
    return nonce;
  }
  assert.notEqual(await visit(), await visit());
  const edgeRequest = new NextRequest(`https://localhost:3210/s/${token}`, { headers: { host: url.host } });
  assert.ok((await proxy(edgeRequest)).headers.get("content-security-policy")?.includes(`frame-src ${origin}/s/${token}/frame/`));
  assert.equal((await proxy(new NextRequest(`${origin}/s/${token}/frame/0`))).headers.get("content-security-policy"), null);
  assert.equal(warn.mock.callCount(), 0);
});

test("the shared-contract fixture parses and pins the hash of its UTF-8 JSON", () => {
  const fixture = sharePreviewSchema.parse({
    snapshot: {
      version: 1, title: "Packing list",
      messages: [{ id: "m0", role: "user", parts: [{ type: "text", text: "Check this list." }, { type: "file" }] }],
      artifacts: [],
    },
    leftOut: { files: 1, reasoning: 0, toolDetails: 0 },
    previewHash: "345e6a74ee976a26903889acf694de6470099885397068d1f8721255768ee07a",
  });
  assert.equal(snapshotHash(fixture.snapshot), fixture.previewHash);
});

test("widget and tool projection keeps only display fields and terminal outcomes", async () => {
  const button = { type: "Button", props: { label: "Check", action: "note", note: "Ready" }, children: [] };
  const render = (output: unknown, state = "output-available") => ({ type: "tool-render_ui", state, output });
  const spec = {
    root: "card",
    state: { note: "private-initial-value" },
    elements: {
      card: {
        type: "Card",
        props: { title, privateProp: "private-widget-prop" },
        children: ["button", "callout"],
        on: { press: { action: "private-widget-action" } },
      },
      callout: { type: "Callout", props: { tone: "info", text: "Choose Check", statePath: "/note" }, children: [] },
      button,
      unused: { type: "Text", props: { content: "private-orphan" }, children: [] },
    },
  };
  db.update(messages).set({ parts: JSON.stringify([
    render({ ok: true, spec }),
    render({ ok: true, spec: { ...spec, root: "missing" } }),
    render({ ok: true, spec }, "input-available"),
    { ...render({ ok: true, spec }), preliminary: true },
    render({ ok: false, spec, error: "private-widget-error" }),
    { type: "tool-web_search", state: "output-available", output: { ok: false, error: "private-search-error" } },
    { type: "dynamic-tool", toolName: "github_private_name", state: "output-available", output: { value: "private-github-result" } },
    { type: "dynamic-tool", toolName: "private-alias", state: "output-denied" },
    { type: "dynamic-tool", toolName: "private-pending-alias", state: "output-available", preliminary: true },
    { type: "tool-mcp_fixture", state: "approval-responded", approval: { id: "private-id", approved: false } },
    { type: "file", filename: "private-legacy-name", url: "https://private.example/legacy" },
    { type: "file", url: "data:text/plain,private-inline" },
    { type: "source-url", url: "https://private.example/source" },
    { type: "custom-private-part", value: "private-unknown" },
  ]) }).where(eq(messages.id, leafId)).run();

  const result = sharePreviewSchema.parse(await preview());
  assert.deepEqual(result.leftOut, { files: 3, reasoning: 0, toolDetails: 5 });
  assert.deepEqual(result.snapshot.messages[1].parts, [
    { type: "widget", spec: { root: "e0", elements: {
      e0: { type: "Card", props: { title }, children: ["e1", "e2"] },
      e1: button,
      e2: spec.elements.callout,
    } } },
    { type: "tool", label: "Web search", outcome: "failed" },
    { type: "tool", label: "GitHub", outcome: "succeeded" },
    { type: "tool", label: "Tool", outcome: "cancelled" },
    { type: "tool", label: "Remote tool", outcome: "cancelled" },
    { type: "file" },
    { type: "file" },
  ]);
  assert.deepEqual(result.snapshot.artifacts, []);
  assert.equal(JSON.stringify(result.snapshot).includes("private-"), false);
  const { token } = await publish({ ...publishRequest, previewHash: result.previewHash });
  assert.equal(JSON.stringify((await publicShare(token)).snapshot), JSON.stringify(result.snapshot));
});

/** A shared widget draws what the chat drew: the same text before any click, and the same state-driven parts after one. */
async function projectedWidget(spec: unknown) {
  db.update(messages).set({ parts: JSON.stringify([{ type: "tool-render_ui", state: "output-available", output: { ok: true, spec } }]) })
    .where(eq(messages.id, leafId)).run();
  const result = sharePreviewSchema.parse(await preview());
  const widget = result.snapshot.messages[1]?.parts.find((part) => part.type === "widget");
  return { widget: widget?.type === "widget" ? widget.spec : null, json: JSON.stringify(result.snapshot) };
}
const drawnText = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
function chatText(spec: unknown) {
  const parsed = parseRenderSpec(spec, "stored");
  assert.ok(parsed.ok, "the fixture is a widget the chat draws");
  return drawnText(createElement(SpecView, { spec: parsed.spec }));
}
const publicText = (spec: Spec) => drawnText(createElement(ReadOnlyWidget, { spec }));
const callout = (text: string, extra: Record<string, unknown> = {}) => ({ type: "Callout", props: { tone: "info", text }, children: [], ...extra });

test("a widget child that two cards both show is shared with both cards", async () => {
  const spec = { root: "card", elements: {
    card: { type: "Card", props: { title: "Two lists" }, children: ["left", "right"] },
    left: { type: "Card", props: { title: "Left" }, children: ["shared"] },
    right: { type: "Card", props: { title: "Right" }, children: ["shared"] },
    shared: callout("Shown under both"),
  } };
  const { widget } = await projectedWidget(spec);
  assert.ok(widget, "a child with two parents keeps the widget in the share");
  assert.equal(publicText(widget), chatText(spec));
  assert.equal(publicText(widget).split("Shown under both").length - 1, 2);

  const cycle = { root: "card", elements: {
    card: { type: "Card", props: { title: "Loop" }, children: ["inner"] },
    inner: { type: "Card", props: { title: "Inner" }, children: ["card"] },
  } };
  assert.equal((await projectedWidget(cycle)).widget, null, "a widget whose children loop back is left out");
});

test("a widget share holds only the parts the chat can show, with their visibility conditions", async () => {
  const afterCheck = { $state: "/note", eq: "Ready" };
  const spec = { root: "card", elements: {
    card: { type: "Card", props: { title: "Checklist" }, children: ["metric", "hidden", "never", "button", "later"] },
    metric: { type: "Metric", props: { label: "Bags", value: 2 }, children: ["underMetric"] },
    underMetric: callout("fixture-private-under-metric"),
    hidden: callout("fixture-private-visible-false", { visible: false }),
    never: callout("fixture-private-other-state", { visible: { $state: "/other" } }),
    button: { type: "Button", props: { label: "Check", action: "note", note: "Ready" }, children: [] },
    later: callout("Shown after Check", { visible: afterCheck }),
  } };
  const { widget, json } = await projectedWidget(spec);
  assert.ok(widget, "the widget is shared");
  assert.equal(json.includes("fixture-private-"), false, "a part the chat never shows stays out of the share");
  assert.equal(publicText(widget), chatText(spec));
  const later = Object.values(widget.elements).find((element) => element.props.text === "Shown after Check");
  assert.deepEqual(later, { type: "Callout", props: { tone: "info", text: "Shown after Check" }, children: [], visible: afterCheck });
  assert.equal(widget.elements[widget.root].children?.length, 3, "the card keeps the metric, the button and the callout a click shows");
});

test("a widget share carries no condition text the renderer never reads", async () => {
  const spec = { root: "card", elements: {
    card: { type: "Card", props: { title: "Checklist" }, children: ["button", "later", "either"] },
    button: { type: "Button", props: { label: "Check", action: "note", note: "Ready" }, children: [] },
    later: callout("Shown after Check", { visible: { $state: "/note", eq: "Ready", neq: "fixture-private-unused-operand" } }),
    either: callout("Shown after Check too", { visible: { $or: [{ $state: "/note", eq: "Ready" }, { $state: "/fixture-private-path", eq: "fixture-private-other-branch" }] } }),
  } };
  const { widget, json } = await projectedWidget(spec);
  assert.ok(widget, "the widget is shared");
  assert.equal(json.includes("fixture-private-"), false, "condition operands stay out of the share");
  const rules = Object.values(widget.elements).filter((element) => element.type === "Callout").map((element) => element.visible);
  assert.deepEqual(rules, [{ $state: "/note", eq: "Ready" }, { $state: "/note", eq: "Ready" }]);
  assert.equal(publicText(widget), chatText(spec));
});

test("a widget share names its elements by position, so no key from the stored spec is published", async () => {
  const spec = { root: "fixture-private-root-key", elements: {
    "fixture-private-root-key": { type: "Card", props: { title: "Plan" }, children: ["fixture-private-child-key"] },
    "fixture-private-child-key": callout("Bring water"),
  } };
  const { widget, json } = await projectedWidget(spec);
  assert.ok(widget);
  assert.equal(json.includes("fixture-private-"), false);
  assert.deepEqual(Object.keys(widget.elements), ["e0", "e1"]);
  assert.equal(publicText(widget), chatText(spec));
});

test("a Button note in a widget share is one the owner can see in the preview", async () => {
  const quiet = await projectedWidget({ root: "card", elements: {
    card: { type: "Card", props: { title: "Checklist" }, children: ["button", "quiet"] },
    button: { type: "Button", props: { label: "Check", action: "note", note: "Ready" }, children: [] },
    quiet: { type: "Callout", props: { tone: "info", text: "fixture-private-hidden-note-reader", statePath: "/note" }, children: [], visible: false },
  } });
  assert.ok(quiet.widget, "a reader that never shows leaves the note under the Button");
  assert.equal(calloutShowsNote(quiet.widget), false);
  assert.equal(quiet.json.includes("fixture-private-"), false);

  const unseen = await projectedWidget({ root: "card", elements: {
    card: { type: "Card", props: { title: "Checklist" }, children: ["ready", "other", "reader"] },
    ready: { type: "Button", props: { label: "Ready", action: "note", note: "fixture-private-unseen-note" }, children: [] },
    other: { type: "Button", props: { label: "Other", action: "note", note: "Other" }, children: [] },
    reader: { type: "Callout", props: { tone: "info", text: "Note", statePath: "/note" }, children: [], visible: { $state: "/note", eq: "Other" } },
  } });
  assert.equal(unseen.widget, null, "a note no state ever shows is never published");
  assert.equal(unseen.json.includes("fixture-private-"), false);
});

test("a Button that hides itself when pressed does not publish the note it would have shown", async () => {
  const { widget, json } = await projectedWidget({ root: "card", elements: {
    card: { type: "Card", props: { title: "Once" }, children: ["once"] },
    once: { type: "Button", props: { label: "Reveal", action: "note", note: "fixture-private-vanishing-note" }, children: [], visible: { $state: "/note", eq: "" } },
  } });
  assert.equal(widget, null);
  assert.equal(json.includes("fixture-private-"), false);
});

test("a widget share leaves out a repeat or an oversized widget before parsing its elements", async () => {
  const parse = mock.method(catalog, "zodSchema");
  try {
    const repeating = { root: "card", elements: { card: { type: "Card", props: { title: "Notes" }, children: ["item"], repeat: { statePath: "/items" } }, item: callout("Row") } };
    assert.equal((await projectedWidget(repeating)).widget, null, "a repeat");
    const elements = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`t${index}`, callout(`Text ${index}`)]));
    assert.equal((await projectedWidget({ root: "t0", elements })).widget, null, "more than 2,000 elements");
    const stray = { root: "card", elements: { card: { type: "Card", props: { title: "T" }, children: ["row"] }, row: callout("Row"), unused: null } };
    assert.equal((await projectedWidget(stray)).widget, null, "an element that is not an object");
    assert.equal(parse.mock.callCount(), 0, "the catalog schema ran on a widget share refuses");
  } finally {
    parse.mock.restore();
  }
});

test("a widget share refuses specs too large to check cheaply", async () => {
  const chain = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`c${index}`, index === 2000
    ? callout("End")
    : { type: "Card", props: { title: `Step ${index}` }, children: [`c${index + 1}`] }]));
  assert.equal((await projectedWidget({ root: "c0", elements: chain })).widget, null, "more than 2,000 elements");

  const buttons = Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`b${index}`, { type: "Button", props: { label: `B${index}`, action: "note", note: `Note ${index}` }, children: [] }]));
  const many = { root: "card", elements: { card: { type: "Card", props: { title: "Many" }, children: Object.keys(buttons) }, ...buttons } };
  assert.equal((await projectedWidget(many)).widget, null, "more than 50 distinct Button notes");
});

test("a widget whose children loop only across two Button states is left out without failing the preview", async () => {
  const { widget } = await projectedWidget({ root: "card", elements: {
    card: { type: "Card", props: { title: "Toggle" }, children: ["go", "before", "after"] },
    go: { type: "Button", props: { label: "Go", action: "note", note: "Went" }, children: [] },
    before: { type: "Card", props: { title: "Before" }, children: ["after"], visible: { $state: "/note", eq: "" } },
    after: { type: "Card", props: { title: "After" }, children: ["before"], visible: { $state: "/note", eq: "Went" } },
  } });
  assert.equal(widget, null);
});

test("a widget that would draw millions of elements is left out", async () => {
  const layers = Object.fromEntries(Array.from({ length: 24 }, (_, depth) => [`layer${depth}`, depth === 23
    ? callout("Leaf")
    : { type: "Card", props: { title: `Layer ${depth}` }, children: [`layer${depth + 1}`, `layer${depth + 1}`] }]));
  assert.equal((await projectedWidget({ root: "layer0", elements: layers })).widget, null);
});

test("a widget whose root is an inherited key is left out and the rest of the branch still shares", async () => {
  const inherited = await projectedWidget({ root: "toString", elements: { card: { type: "Card", props: { title: "Plan" }, children: [] } } });
  assert.equal(inherited.widget, null);
});

test("a widget with a repeat is left out, since a share has no state to repeat over", async () => {
  for (const statePath of ["/items", "/note"]) {
    const { widget, json } = await projectedWidget({ root: "list", elements: {
      list: { type: "Card", props: { title: "fixture-private-repeat-title" }, children: ["item"], repeat: { statePath }, visible: { $item: "done" } },
      item: callout("fixture-private-repeat-item"),
    } });
    assert.equal(widget, null, statePath);
    assert.equal(json.includes("fixture-private-"), false);
  }
});

test("owner routes bound and validate bodies before any publication", async () => {
  for (const [method, body] of [
    ["POST", { leafId: "", snapshot: {} }],
    ["POST", { leafId, token: "client-token" }],
    ["POST", { leafId: "x".repeat(101) }],
    ["PUT", { ...publishRequest, snapshot: expectedSnapshot }],
    ["PUT", { ...publishRequest, expiry: "2d" }],
    ["PUT", { ...publishRequest, previewHash: "F".repeat(64) }],
    ["PUT", { ...publishRequest, previewHash: "f".repeat(63) + "\n" }],
  ] as const) {
    assert.deepEqual(await json(await ownerRequest(method, body), 400), { error: "Invalid share request" });
  }
  for (const method of ["POST", "PUT"] as const) {
    assert.deepEqual(await json(await ownerRequest(method, undefined, owner.id, "{broken"), 400), { error: "Invalid share request" });
    assert.deepEqual(await json(await ownerRequest(method, { leafId: "x".repeat(4096) }), 413), { error: "Request body is too large." });
  }
  for (const [method, body] of [["PUT", publishRequest], ["DELETE", undefined]] as const) {
    assert.equal((await ownerRequest(method, body, owner.id, undefined, null)).status, 428);
    for (const invalid of ["*", 'W/"0"', '"0", "1"', '"-1"', '"9007199254740992"']) {
      assert.equal((await ownerRequest(method, body, owner.id, undefined, invalid)).status, 400);
    }
  }
  assert.deepEqual(await json(await ownerRequest("GET")), { shares: [] });
});

test("preview and publish enforce the 5 MiB limit on complete UTF-8 snapshot bytes", async () => {
  const maxBytes = 5 * 1024 * 1024;
  const empty = { version: 1, title, messages: [{ id: "m0", role: "user", parts: [{ type: "text", text: "" }] }], artifacts: [] };
  const available = maxBytes - Buffer.byteLength(JSON.stringify(empty));
  const text = "é".repeat(Math.floor(available / 2)) + "a".repeat(available % 2);
  const save = (text: string) => db.update(messages).set({ parts: JSON.stringify([{ type: "text", text }]) }).where(eq(messages.id, rootId)).run();
  save(text);
  const result = await json(await ownerRequest("POST", { leafId: rootId }));
  assert.equal(Buffer.byteLength(JSON.stringify(result.snapshot)), maxBytes);
  const { revision } = await json(await ownerRequest("PUT", { leafId: rootId, expiry: "never", previewHash: result.previewHash }));
  const before = db.select({ snapshot: shares.snapshot }).from(shares).get()?.snapshot;

  save(text + "a");
  for (const [method, input] of [["POST", { leafId: rootId }], ["PUT", { leafId: rootId, expiry: "1d", previewHash: result.previewHash }]] as const) {
    assert.deepEqual(await json(await ownerRequest(method, input, owner.id, undefined, revision), 413), { error: "Share snapshot is too large." });
  }
  assert.equal(db.select({ snapshot: shares.snapshot }).from(shares).get()?.snapshot, before);
});

test("only one concurrent create can use the same revision, and chat deletion removes its publication", async () => {
  const [first, second] = await Promise.all([ownerRequest("PUT", publishRequest), ownerRequest("PUT", publishRequest)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 412]);
  const { share } = await json(first.ok ? first : second);
  const token = new URL(share.url).pathname.slice(3);
  assert.equal(db.select().from(shares).all().length, 1);
  assert.equal((await frame(token)).status, 200);
  db.delete(chats).where(eq(chats.id, chatId)).run();
  assert.deepEqual(await json(await ownerRequest("GET")), { shares: [] });
  assert.equal(await publicShare(token), null);
  assert.equal((await frame(token)).status, 404);
});

/** One stored render_ui part as the tool writes it, under its own private call id. */
function figurePart(key: string, type: string, props: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const spec = { root: key, elements: { [key]: { type, props, children: [] } } };
  return { type: "tool-render_ui", toolCallId: `PRIVATE-CALL-${key}`, state: "output-available", input: spec, output: { ok: true, spec }, ...extra };
}

test("a figure share copies only its allowlisted fields, from finished figures on the shared branch", async () => {
  const lineProps = {
    kind: "line", title: "Balance over 30 years", PRIVATE: "PRIVATE-NESTED",
    columns: [{ key: "year", label: "Year", note: "PRIVATE-NESTED" }, { key: "r10", label: "10%" }],
    x: "year", y: ["r10"], caption: "Interest added once a year", rows: [[0, 10000], [1, 11000]], v: 1,
  };
  const barProps = {
    kind: "bar", title: "Sales by quarter", columns: [{ key: "q", label: "Quarter" }, { key: "s", label: "Sales" }], x: "q", y: ["s"],
    annotations: [{ kind: "mean", label: "Mean", PRIVATE: "PRIVATE-NESTED" }], rows: [["Q1", 120000], ["Q2", 98000]], v: 1,
  };
  const partsProps = {
    title: "Monthly budget", total: 3200, secret: "PRIVATE-NESTED",
    items: [{ label: "Rent", value: 1200, PRIVATE: "PRIVATE-NESTED" }, { label: "Food", value: 450 }], v: 1,
  };
  const statesProps = {
    title: "Order states", initial: "cart", PRIVATE: "PRIVATE-NESTED",
    states: [{ id: "cart", label: "Cart", PRIVATE: "PRIVATE-NESTED" }, { id: "awaiting", label: "Awaiting payment", kind: "exit", final: true }],
    transitions: [{ from: "cart", to: "awaiting", event: "check out", note: "PRIVATE-NESTED" }], caption: "A typical online shop", v: 1,
  };
  const flowProps = {
    title: "Web app architecture", secret: "PRIVATE-NESTED", groups: [{ id: "edge", label: "Edge", PRIVATE: "PRIVATE-NESTED" }],
    nodes: [{ id: "browser", label: "Browser", kind: "client", detail: "Asks for pages.", PRIVATE: "PRIVATE-NESTED" }, { id: "lb", label: "Load balancer", group: "edge", count: 2 }],
    edges: [{ from: "browser", to: "lb", PRIVATE: "PRIVATE-NESTED" }], path: { label: "Trace a request", nodes: ["browser", "lb"], back: true, PRIVATE: "PRIVATE-NESTED" }, v: 1,
  };
  const stepsProps = {
    title: "Binary search for 23", cells: [2, 5, "x"], PRIVATE: "PRIVATE-NESTED",
    steps: [{ text: "Start with the whole list.", pointers: [{ name: "low", at: 0, PRIVATE: "PRIVATE-NESTED" }], window: [0, 2], PRIVATE: "PRIVATE-NESTED" }, { text: "Found it.", found: 1, compare: true }], v: 1,
  };
  const sequenceProps = {
    title: "TCP three-way handshake", intro: "The server is listening.", PRIVATE: "PRIVATE-NESTED",
    actors: [{ id: "client", label: "Client", state: "CLOSED", PRIVATE: "PRIVATE-NESTED" }, { id: "server", label: "Server" }],
    messages: [{ from: "client", to: "server", label: "SYN-ACK", values: "seq = 100", states: [{ actor: "client", state: "ESTABLISHED", PRIVATE: "PRIVATE-NESTED" }], say: "The client sends SYN.", PRIVATE: "PRIVATE-NESTED" }], v: 1,
  };
  const quizProps = {
    title: "Causes of World War I", PRIVATE: "PRIVATE-NESTED",
    questions: [{ prompt: "Which event set off the crisis?", choices: ["The Lusitania", "Sarajevo"], answer: 1, explain: "Princip shot the archduke.", PRIVATE: "PRIVATE-NESTED" }], v: 1,
  };
  const cardsProps = {
    title: "Spanish verbs", front: "Spanish", back: "English", PRIVATE: "PRIVATE-NESTED",
    cards: [{ front: "ser", back: "to be (identity)", example: "Soy de Lisboa.", note: "PRIVATE-NESTED" }], v: 1,
  };
  const compareProps = {
    title: "Three laptops", PRIVATE: "PRIVATE-NESTED",
    options: [{ id: "air", name: "MacBook Air M4", PRIVATE: "PRIVATE-NESTED" }, { id: "fw", name: "Framework 13" }],
    criteria: [{ label: "Linux", values: ["Not supported", "Officially supported"], best: "fw", PRIVATE: "PRIVATE-NESTED" }],
    verdict: { option: "fw", reason: "Linux runs without fuss.", PRIVATE: "PRIVATE-NESTED" }, v: 1,
  };
  const timelineProps = {
    title: "The Apollo program", range: ["1961", "1972"], PRIVATE: "PRIVATE-NESTED",
    kinds: [{ id: "landing", label: "Landing", PRIVATE: "PRIVATE-NESTED" }],
    events: [{ date: "1969-07-20", title: "Apollo 11 lands", kind: "landing", detail: "Armstrong and Aldrin walk on the Moon.", PRIVATE: "PRIVATE-NESTED" }], v: 1,
  };
  const plotProps = {
    title: "y = sin(kx)", x: [0, 6.283185307], xTicks: "pi", PRIVATE: "PRIVATE-NESTED",
    functions: [{ expr: "sin(k*x)", label: "sin kx", PRIVATE: "PRIVATE-NESTED" }],
    params: [{ name: "k", label: "Frequency", min: 0.5, max: 4, step: 0.05, value: 2, PRIVATE: "PRIVATE-NESTED" }],
    readout: { label: "Period", expr: "2*pi/k", PRIVATE: "PRIVATE-NESTED" }, v: 1,
  };
  db.update(messages).set({ parts: JSON.stringify([
    { type: "text", text: "Here are the figures." },
    figurePart("privateKeyLine", "Chart", lineProps),
    figurePart("privateKeyBar", "Chart", barProps),
    figurePart("privateKeyParts", "Parts", partsProps),
    figurePart("privateKeyStates", "StateMachine", statesProps),
    figurePart("privateKeyFlow", "Flow", flowProps),
    figurePart("privateKeySteps", "Steps", stepsProps),
    figurePart("privateKeySequence", "Sequence", sequenceProps),
    figurePart("privateKeyQuiz", "Quiz", quizProps),
    figurePart("privateKeyCards", "Flashcards", cardsProps),
    figurePart("privateKeyCompare", "Compare", compareProps),
    figurePart("privateKeyTimeline", "Timeline", timelineProps),
    figurePart("privateKeyPlot", "Plot", plotProps),
    { type: "tool-render_ui", toolCallId: "PRIVATE-CALL-refused", state: "output-available", input: { title: "PRIVATE-REFUSED" }, output: { ok: false, error: "PRIVATE-REFUSED", raw: { title: "PRIVATE-REFUSED" } } },
    { type: "tool-render_ui", toolCallId: "PRIVATE-CALL-error", state: "output-error", input: { title: "PRIVATE-REFUSED" }, errorText: "PRIVATE-REFUSED" },
    { type: "tool-render_ui", toolCallId: "PRIVATE-CALL-running", state: "input-streaming", input: { title: "PRIVATE-RUNNING" } },
    { type: "tool-render_ui", toolCallId: "PRIVATE-CALL-stopped", state: "output-error", input: { title: "PRIVATE-RUNNING" }, errorText: "Stopped" },
    figurePart("privateKeyNewer", "Chart", { ...barProps, title: "PRIVATE-NEWER", v: 2 }),
  ]) }).where(eq(messages.id, leafId)).run();
  db.update(messages).set({ parts: JSON.stringify([figurePart("privateKeySibling", "Chart", { ...barProps, title: "PRIVATE-BRANCH-B" })]) })
    .where(eq(messages.id, headId)).run();

  const result = sharePreviewSchema.parse(await preview());
  const { token } = await publish({ ...publishRequest, previewHash: result.previewHash });
  const stored = db.select({ snapshot: shares.snapshot }).from(shares).get()?.snapshot ?? "";
  const shared = await publicShare(token);
  assert.ok(shared, "the published token loads");
  const page = renderToStaticMarkup(createElement(SharedPage, { snapshot: shared.snapshot, artifacts: { token }, heading: "h1", meta: "Read-only copy" }));

  for (const [where, body] of [["the stored bytes", stored], ["the page body", page]] as const) {
    for (const text of ["Balance over 30 years", "Sales by quarter", "Monthly budget", "Order states", "Web app architecture", "Binary search for 23", "TCP three-way handshake", "Causes of World War I", "Spanish verbs", "Three laptops", "The Apollo program", "y = sin(kx)"]) assert.ok(body.includes(text), `expected the figure's title in ${where}: ${text}`);
    for (const marker of ["PRIVATE-NESTED", "PRIVATE-REFUSED", "PRIVATE-RUNNING", "PRIVATE-BRANCH-B", "PRIVATE-NEWER", "PRIVATE-CALL", "privateKey", "argsText", "data-widget-answer"]) {
      assert.equal(body.includes(marker), false, `${where} holds ${marker}`);
    }
  }
  // What a reader of each diagram and the lesson needs crosses: names, events, details, steps, states.
  for (const text of ["Awaiting payment", "check out", "Asks for pages.", "Trace a request", "Start with the whole list.", "SYN-ACK", "seq = 100", "ESTABLISHED", "The server is listening."]) {
    assert.ok(stored.includes(text), `expected '${text}' in the stored bytes`);
  }
  // And of the lessons, the comparison, the timeline and the plot: questions and answers, faces, cells and the verdict,
  // events and their details, expressions and sliders. No result a reader reached crosses: there is none to copy.
  for (const text of ["Which event set off the crisis?", "Princip shot the archduke.", "Soy de Lisboa.", "Officially supported", "Linux runs without fuss.", "Armstrong and Aldrin walk on the Moon.", "Landing", "sin(k*x)", "Frequency", "2*pi/k"]) {
    assert.ok(stored.includes(text), `expected '${text}' in the stored bytes`);
  }
  const widgets = result.snapshot.messages[1].parts.filter((part) => part.type === "widget");
  assert.equal(widgets.length, 12);
  // The lesson's last step marks the cell it found; without `found` a shared lesson ends with nothing marked.
  const lesson = widgets.find((widget) => widget.type === "widget" && widget.spec.elements.e0.type === "Steps");
  const lastStep = lesson?.type === "widget" ? (lesson.spec.elements.e0.props.steps as Record<string, unknown>[])[1] : null;
  assert.deepEqual(lastStep, { text: "Found it.", compare: true, found: 1 });
  for (const widget of widgets) {
    if (widget.type !== "widget") continue;
    assert.deepEqual(Object.keys(widget.spec.elements), ["e0"]);
    assert.equal(widget.spec.root, "e0");
    assert.equal(widget.spec.elements.e0.props.v, 1);
  }
});

test("each figure publishes exactly the fields of its schema, so a new prop forces a decision", () => {
  for (const [type, figure] of Object.entries(FIGURES)) {
    const keys = [...new Set(figure.objects.flatMap((object) => Object.keys(object.shape)))].sort();
    assert.deepEqual([...figure.PUBLIC_FIELDS].sort(), keys, `${type} publishes other fields than its schema has`);
    assert.ok(keys.length > 0, `${type} has no fields`);
  }
});
