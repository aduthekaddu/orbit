import assert from "node:assert/strict";
import test from "node:test";
import type { AppendMessage } from "@assistant-ui/react";
import { OLDER_ATTACHMENT, orbitCreateMessage } from "./file-message";

const id = "cc79c086-0ce0-4af1-8888-27163d997d27";
const png = "4ed98ed4-cdbf-4922-a090-aa701c291c4f";

function append(content: AppendMessage["content"], attachments: unknown[]): AppendMessage {
  return { role: "user", content, attachments, metadata: { custom: {} }, parentId: null, sourceId: null, runConfig: undefined } as unknown as AppendMessage;
}

test("a new upload goes out as text plus the canonical file reference from its receipt", () => {
  const message = orbitCreateMessage(append([{ type: "text", text: "Why did it fail?" }], [{
    id: "local", type: "file", name: "build.log", contentType: "text/plain", status: { type: "complete" },
    content: [{ type: "file", sourceType: "id", data: `/api/files/${id}`, mimeType: "text/plain", filename: "build.log" }],
  }]));
  assert.deepEqual(message.parts, [
    { type: "text", text: "Why did it fail?" },
    { type: "file", url: `/api/files/${id}`, mediaType: "text/plain", filename: "build.log" },
  ]);
});

test("an edit keeps a saved image as its reference, never a data URL", () => {
  // The SDK rebuilds a saved image part as an image attachment with a positional id.
  const message = orbitCreateMessage(append([], [{
    id: "0", type: "image", name: "chart.png", contentType: "image/png", status: { type: "complete" },
    content: [{ type: "image", image: `/api/files/${png}`, filename: "chart.png" }],
  }]));
  assert.deepEqual(message.parts, [{ type: "file", url: `/api/files/${png}`, mediaType: "image/png", filename: "chart.png" }]);
  assert.equal(JSON.stringify(message).includes("data:"), false);
});

test("an older attachment without a reference is never sent again", () => {
  assert.throws(() => orbitCreateMessage(append([{ type: "text", text: "again" }], [{
    id: "0", type: "image", name: "old.png", contentType: "image/png", status: { type: "complete" },
    content: [{ type: "image", image: "data:image/png;base64,AAAA" }],
  }])), { message: OLDER_ATTACHMENT });
  assert.throws(() => orbitCreateMessage(append([], [{
    id: "1", type: "file", name: "remote.pdf", contentType: "application/pdf", status: { type: "complete" },
    content: [{ type: "file", data: "https://example.com/remote.pdf", mimeType: "application/pdf" }],
  }])), { message: OLDER_ATTACHMENT });
});
