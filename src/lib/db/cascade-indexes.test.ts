import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { getDb, type OrbitDb } from "./index";

let sqlite: OrbitDb["$client"];

before(() => {
  sqlite = getDb().$client;
  assert.equal(sqlite.pragma("foreign_keys", { simple: true }), 1);
});

after(() => {
  sqlite?.close();
});

for (const { parent, filter, child, foreignKey } of [
  { parent: "messages", filter: "chat_id", child: "memories", foreignKey: "source_message_id" },
  { parent: "messages", filter: "chat_id", child: "attachments", foreignKey: "message_id" },
  { parent: "chats", filter: "id", child: "memories", foreignKey: "source_chat_id" },
]) {
  test(`deleting from ${parent} finds ${child} by indexed ${foreignKey}`, () => {
    const plan = sqlite
      .prepare<[string], { detail: string }>(`EXPLAIN QUERY PLAN DELETE FROM ${parent} WHERE ${filter} = ?`)
      .all("chat-id")
      .map(({ detail }) => detail)
      .join("\n");

    assert.match(plan, new RegExp(`SEARCH ${child} USING (?:COVERING )?INDEX [^\\n]+ \\(${foreignKey}=\\?[ )]`));
  });
}
