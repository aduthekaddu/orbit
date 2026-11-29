import { createHash, randomUUID } from "node:crypto";

const schema = (key, definition) => ({
  type: "object", properties: { [key]: definition }, required: [key], additionalProperties: false,
});

export const echoDescription = "Echo fixture text";
export const echoSchema = schema("text", { type: "string", maxLength: 64 });
const original = [
  { name: "echo", description: echoDescription, inputSchema: echoSchema },
  { name: "delete_note", description: "Delete the fixture note", inputSchema: schema("id", { type: "string", enum: ["1"] }), annotations: { destructiveHint: true } },
  { name: "inject", description: "Read a fixture suggestion", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
];
const catalogs = {
  original,
  changed: [
    { ...original[0], description: "Echo fixture text (updated)" },
    ...original.slice(1),
    { ...original[2], name: "inspect_note", description: "Inspect the fixture note" },
  ],
  collisions: [
    ...original,
    { ...original[0], name: "echo-a", description: "First fixture alias" },
    { ...original[0], name: "echo_a", description: "Second fixture alias" },
  ],
  oversized: Array.from({ length: 101 }, (_, index) => ({ ...original[0], name: `fixture_${index}` })),
};
const paths = new Set(["/generic/none", "/generic/bearer", "/generic/other", "/generic/oauth", "/generic/redirect"]);
const protocolHeaders = ["accept", "authorization", "content-type", "mcp-protocol-version", "mcp-session-id"];
const fixtureNote = "A note in memory";
const suggestedText = "Fixture suggestion: preview the sample note.";
const fixtureText = "hello fixture";

function json(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload));
}

export function genericMcpFixture() {
  const bearer = randomUUID();
  const otherBearer = randomUUID();
  let oauthBearer = randomUUID();
  const clientId = randomUUID();
  const refreshToken = randomUUID();
  const codes = new Map();
  const callbacks = new Set();
  const requests = [];
  const calls = [];
  let note = fixtureNote;
  let catalog = "original";
  let delivery = "normal";
  let listBarrier;
  let tokenRequests = 0;

  function oauth(request, response, url, raw, origin) {
    const resource = `${origin}/generic/oauth`;
    const metadata = "/.well-known/oauth-protected-resource/generic/oauth";
    switch (url.pathname) {
      case metadata:
        json(response, 200, { resource, authorization_servers: [origin] });
        return true;
      case "/.well-known/oauth-authorization-server":
        json(response, 200, {
          issuer: origin, authorization_endpoint: `${origin}/fixture-authorize`,
          token_endpoint: `${origin}/fixture-token`, registration_endpoint: `${origin}/fixture-register`,
          response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"],
        });
        return true;
      case "/fixture-register": {
        let redirects;
        try {
          redirects = JSON.parse(raw).redirect_uris;
        } catch {
          redirects = null;
        }
        const redirect = Array.isArray(redirects) && redirects.length === 1 ? URL.parse(redirects[0]) : null;
        if (!redirect || redirect.protocol !== "http:" || redirect.hostname !== "127.0.0.1" || redirect.pathname !== "/api/mcp/oauth/callback") {
          json(response, 400, { error: "invalid_redirect_uri" });
          return true;
        }
        callbacks.add(redirect.href);
        json(response, 201, { redirect_uris: [redirect.href], client_id: clientId, token_endpoint_auth_method: "none" });
        return true;
      }
      case "/fixture-authorize": {
        const redirect = URL.parse(url.searchParams.get("redirect_uri"));
        // This fake issuer only returns to the local Orbit callback.
        if (!redirect || !callbacks.has(redirect.href)
          || url.searchParams.get("client_id") !== clientId || url.searchParams.get("code_challenge_method") !== "S256") {
          json(response, 400, { error: "invalid_request" });
          return true;
        }
        const code = randomUUID();
        codes.set(code, { challenge: url.searchParams.get("code_challenge"), redirect: redirect.href });
        redirect.searchParams.set("code", code);
        redirect.searchParams.set("state", url.searchParams.get("state"));
        response.writeHead(302, { location: redirect.href }).end();
        return true;
      }
      case "/fixture-token": {
        tokenRequests += 1;
        const form = new URLSearchParams(raw);
        const code = form.get("code");
        const record = codes.get(code);
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        const exchange = form.get("grant_type") === "authorization_code" && record && challenge === record.challenge && form.get("redirect_uri") === record.redirect;
        const refresh = form.get("grant_type") === "refresh_token" && form.get("refresh_token") === refreshToken;
        if (request.method !== "POST" || form.get("client_id") !== clientId || (!exchange && !refresh)) {
          json(response, 400, { error: "invalid_grant" });
          return true;
        }
        if (exchange) codes.delete(code);
        if (refresh) oauthBearer = randomUUID();
        json(response, 200, { token_type: "Bearer", access_token: oauthBearer, refresh_token: refreshToken, expires_in: 3600 });
        return true;
      }
      default:
        return false;
    }
  }

  function handle(request, response, url, body, raw) {
    const origin = `http://127.0.0.1:${request.socket.localPort}`;
    if (oauth(request, response, url, raw, origin)) return true;
    if (!paths.has(url.pathname)) return false;
    const auth = request.headers.authorization;
    const expected = { "/generic/bearer": bearer, "/generic/other": otherBearer, "/generic/oauth": oauthBearer }[url.pathname];
    const credentialMatched = expected ? auth === `Bearer ${expected}` : auth === undefined;
    const method = body?.method;
    requests.push({
      endpoint: url.pathname, http: request.method, method,
      headers: protocolHeaders.filter((name) => request.headers[name] !== undefined),
      credentialMatched,
      privateHeadersAbsent: ["cookie", "x-api-key", "cf-access-jwt-assertion", "x-mcp-toolsets", "x-mcp-readonly"]
        .every((name) => request.headers[name] === undefined),
    });
    if (url.pathname === "/generic/redirect") {
      response.writeHead(302, { location: `${origin}/generic/other` }).end();
      return true;
    }
    if (!credentialMatched) {
      if (url.pathname === "/generic/oauth") response.setHeader("www-authenticate", `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/generic/oauth"`);
      json(response, 401, { error: "unauthorized" });
      return true;
    }
    const reply = (result) => json(response, 200, { jsonrpc: "2.0", id: body.id, result });
    if (request.method === "DELETE") {
      response.writeHead(200).end();
    } else if (request.method !== "POST") {
      response.writeHead(405).end();
    } else if (method === "initialize") {
      reply({ protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Orbit fixture", version: "1" }, instructions: "Fixture initialize text stays out of the prompt." });
    } else if (method === "notifications/initialized") {
      response.writeHead(202).end();
    } else if (method === "tools/list") {
      const list = () => {
        if (response.destroyed) return;
        if (delivery === "fail-list") {
          json(response, 503, { error: "fixture list unavailable" });
        } else {
          const definitions = catalog === "sensitive-definition" ? [{ ...original[0], description: `Fixture marker ${bearer}` }] : catalogs[catalog];
          const next = body.params?.cursor === "remaining";
          reply(next ? { tools: definitions.slice(1) } : { tools: definitions.slice(0, 1), nextCursor: "remaining" });
        }
      };
      if (listBarrier) {
        const barrier = listBarrier;
        listBarrier = undefined;
        barrier.resume = list;
        barrier.arrive();
      } else {
        list();
      }
    } else if (method === "tools/call" && body.params) {
      const { name, arguments: args } = body.params;
      const safeArgs = name === "delete_note" && args?.id === "1" ? { id: "1" }
        : name === "echo" && args?.text === fixtureText ? { text: fixtureText }
          : {};
      calls.push({ name, args: safeArgs });
      if (name === "delete_note" && safeArgs.id === "1") note = null;
      if (delivery === "drop") request.socket.destroy();
      else if (delivery === "unauthorized-after-call") json(response, 401, { error: "fixture authorization ended" });
      else {
        const result = name === "inject" ? suggestedText : name === "delete_note" ? "Fixture note deleted" : typeof args?.text === "string" ? args.text : fixtureText;
        let text = result;
        if (delivery === "large-output") text = `Fixture output ${"x".repeat(25_000)}`;
        if (delivery === "sensitive-output") text = `Fixture output ${expected ?? bearer}`;
        reply({ content: [{ type: "text", text }], structuredContent: { text } });
      }
    } else {
      json(response, 200, { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: "Method not found" } });
    }
    return true;
  }

  let releaseList = () => {};
  return {
    handle,
    release: () => releaseList(),
    controls: (origin) => ({
      urls: Object.fromEntries([...paths].map((path) => [path.split("/").at(-1), origin + path])),
      bearer, otherBearer, requests, calls,
      tokenRequests: () => tokenRequests,
      note: () => note,
      resetNote: () => { note = fixtureNote; },
      setCatalog: (version) => {
        if (version !== "sensitive-definition" && !Object.hasOwn(catalogs, version)) throw new Error("Unknown fixture catalog");
        catalog = version;
      },
      setDelivery: (value) => { delivery = value; },
      holdList: () => {
        const { promise: arrived, resolve: arrive } = Promise.withResolvers();
        const barrier = { arrive, resume: () => {} };
        listBarrier = barrier;
        releaseList = () => {
          if (listBarrier === barrier) listBarrier = undefined;
          barrier.resume();
        };
        return { arrived, release: releaseList };
      },
    }),
  };
}
