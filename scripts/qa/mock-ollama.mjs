import http from "node:http";

let mode = "ok";
const received = [];
// In slow mode every answer takes this long: longer than Orbit waits for a question's vector, shorter than a batch.
const SLOW_MS = 1_500;

function hash(text) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function vector(raw) {
  const text = raw.replace(/^search_(query|document): /, "");
  const size = mode === "short" ? 3 : 768;
  const values = new Array(size).fill(0);
  const cluster = /fly|deploy|host/i.test(text) ? 0 : (hash(text.toLowerCase()) % 32) + 1;
  if (cluster < size) values[cluster] = 1;
  const slot = Math.min(size - 1, 64 + (hash(text) % Math.max(1, size - 64)));
  values[slot] = (values[slot] ?? 0) + 0.02;
  return values;
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => resolve(raw));
  });
}

const server = http.createServer(async (req, res) => {
  if (!req.url) {
    res.writeHead(404).end();
    return;
  }
  if (req.method === "POST" && req.url === "/qa/fail") {
    mode = "fail";
    res.writeHead(204).end();
    return;
  }
  if (req.method === "POST" && req.url === "/qa/hang") {
    mode = "hang";
    res.writeHead(204).end();
    return;
  }
  if (req.method === "POST" && req.url === "/qa/short") {
    mode = "short";
    res.writeHead(204).end();
    return;
  }
  if (req.method === "POST" && req.url === "/qa/refuse") {
    mode = "refuse";
    res.writeHead(204).end();
    return;
  }
  if (req.method === "POST" && req.url === "/qa/slow") {
    mode = "slow";
    res.writeHead(204).end();
    return;
  }
  if (req.method === "GET" && req.url === "/qa/received") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(received));
    return;
  }
  if (req.method === "POST" && req.url === "/qa/ok") {
    mode = "ok";
    res.writeHead(204).end();
    return;
  }
  if (req.method === "POST" && req.url === "/api/embed") {
    if (mode === "hang") return;
    // A dropped connection is what Orbit sees when nothing listens on the Ollama URL.
    if (mode === "refuse") {
      req.socket.destroy();
      return;
    }
    const raw = await readBody(req);
    if (mode === "fail") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "ollama down" }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const input = body.input;
    const texts = Array.isArray(input) ? input : [input];
    if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    received.push(...texts.map((text) => String(text ?? "")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ embeddings: texts.map((text) => vector(String(text ?? ""))) }));
    return;
  }
  res.writeHead(404).end();
});

server.listen(0, "127.0.0.1", () => {
  console.log(`mock-ollama port=${server.address().port}`);
});
