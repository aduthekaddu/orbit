import { pdf, raster } from "../../../scripts/qa/files-fixtures.mjs";
import { eventually } from "../../../src/lib/eventually.mjs";
import { startMockMcp } from "../../../scripts/qa/mock-mcp.mjs";

// Data for the pages scenarios (design-pages, design-pages-sizes): files, memories, a shared link, a connection with a
// long label and an approved MCP server, all made through the routes the app's own pages use. `cleanup` removes
// what `seedPages` made, also after a failure.

export const LONG_LABEL = `Provider connection label that keeps going ${"and going ".repeat(7)}to the end`.slice(0, 100);
export const LONG_MEMORY = "Plans every trip around the train timetable, books the window seat on the left side facing forward, and never takes a flight under three hours when a night train runs the same route.";
export const MEMORIES = [
  { text: "Prefers Fly.io for deploys", kind: "preference" },
  { text: "Runs a 10K on Saturday mornings", kind: "fact" },
  { text: LONG_MEMORY, kind: "summary" },
];
export const FILES = [
  { name: "site-photo.png", type: "image/png", bytes: raster.png },
  { name: "q3-budget.pdf", type: "application/pdf", bytes: pdf },
  { name: "packing-notes.txt", type: "text/plain", bytes: Buffer.from("Tent, stove, two bottles of water.\n") },
  { name: `a-file-name-that-keeps-going-${"and-going-".repeat(6)}end.txt`, type: "text/plain", bytes: Buffer.from("A long name.\n") },
];

async function ok(response, what) {
  if (!response.ok()) throw new Error(`${what} answered ${response.status()}`);
  return response;
}

export async function seedPages({ page, origin, mockUrl, mcp = true }) {
  const api = page.request;
  const cleanups = [];
  const made = { connectionLabel: LONG_LABEL, chatId: null, shared: null, memories: [], files: [], connection: null, server: null, mock: null };
  const cleanup = async () => {
    for (const undo of cleanups.reverse()) await Promise.resolve(undo()).catch(() => {});
    await made.mock?.close().catch(() => {});
  };
  try {
    const { id: chatId } = await (await ok(await api.post(`${origin}/api/chats`), "POST /api/chats")).json();
    made.chatId = chatId;
    cleanups.push(() => api.delete(`${origin}/api/chats/${chatId}`));

    const fileParts = [];
    for (const file of FILES) {
      const uploadKey = crypto.randomUUID();
      const receipt = await (await ok(await api.post(`${origin}/api/files?${new URLSearchParams({ name: file.name, uploadKey })}`, { data: file.bytes, headers: { "content-type": "application/octet-stream" } }), `upload ${file.name}`)).json();
      made.files.push(receipt.id ?? uploadKey);
      fileParts.push({ type: "file", url: `/api/files/${receipt.id ?? uploadKey}`, mediaType: file.type, filename: file.name });
    }
    let history = [];
    const turn = async (parts) => {
      const message = { id: crypto.randomUUID(), role: "user", parts };
      await ok(await api.post(`${origin}/api/chat`, { data: { id: chatId, messages: [...history, message], trigger: "submit-message" } }), "POST /api/chat");
      history = (await (await api.get(`${origin}/api/chats/${chatId}`)).json()).messages.map(({ message: saved }) => saved);
    };
    await turn([{ type: "text", text: "[qa:plain] Here are the files for the trip." }, ...fileParts]);
    for (const { text } of MEMORIES) await turn([{ type: "text", text: `[qa:remember] ${text}` }]);
    await ok(await api.patch(`${origin}/api/chats/${chatId}`, { data: { title: "Trip planning notes" } }), "rename the chat");

    const { memories } = await (await api.get(`${origin}/api/memories`)).json();
    for (const wanted of MEMORIES) {
      const memory = memories.find((item) => item.text === wanted.text);
      if (!memory) throw new Error(`the memory "${wanted.text.slice(0, 20)}" was not saved`);
      made.memories.push(memory.id);
      cleanups.push(() => api.delete(`${origin}/api/memories/${memory.id}`));
      if (memory.kind !== wanted.kind) await ok(await api.patch(`${origin}/api/memories/${memory.id}`, { data: { text: wanted.text, kind: wanted.kind } }), "set the memory kind");
    }

    const leafId = history.at(-1).id;
    const preview = await (await ok(await api.post(`${origin}/api/chats/${chatId}/share/preview`, { data: { leafId } }), "share preview")).json();
    const { revision } = await (await api.get(`${origin}/api/chats/${chatId}/share`)).json();
    await ok(await api.put(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${revision}"` }, data: { leafId, expiry: "7d", previewHash: preview.previewHash } }), "publish the share");
    made.shared = chatId;
    cleanups.push(() => api.delete(`${origin}/api/chats/${chatId}/share`, { headers: { "If-Match": `"${revision + 1}"` } }));

    if (mockUrl) {
      const connection = await (await ok(await api.post(`${origin}/api/connections`, { data: { kind: "openai-compatible", label: LONG_LABEL, baseUrl: mockUrl, apiKey: "test-key-not-real" } }), "POST /api/connections")).json();
      made.connection = connection.id;
      cleanups.push(() => api.delete(`${origin}/api/connections/${connection.id}`));
    }

    // Enough connections that the Models section lists more than SEARCH_AFTER_ROWS models and shows its search field.
    for (const name of ["Second connection", "Third connection"]) {
      const extra = await (await ok(await api.post(`${origin}/api/connections`, { data: { kind: "openai-compatible", label: name, baseUrl: mockUrl, apiKey: "test-key-not-real" } }), "POST /api/connections")).json();
      cleanups.push(() => api.delete(`${origin}/api/connections/${extra.id}`));
    }

    if (mcp) {
      made.mock = await startMockMcp({ generic: true });
      const generic = made.mock.generic;
      const created = await (await ok(await api.post(`${origin}/api/mcp/servers`, { data: { label: "Notes fixture", url: generic.urls.bearer, authKind: "bearer", bearerToken: generic.bearer } }), "POST /api/mcp/servers")).json();
      made.server = created.id;
      cleanups.push(() => api.delete(`${origin}/api/mcp/servers/${created.id}`));
      const candidate = await eventually(async () => {
        const tested = await api.post(`${origin}/api/mcp/servers/${created.id}/test`);
        return tested.ok() ? tested.json() : null;
      }, Boolean, { timeoutMs: 20_000, intervalMs: 500, what: "the MCP fixture to pass its test" });
      await ok(await api.post(`${origin}/api/mcp/servers/${created.id}/approve`, { data: { candidateHash: candidate.candidateHash, revision: candidate.revision } }), "approve the MCP tool list");
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { ...made, cleanup };
}
