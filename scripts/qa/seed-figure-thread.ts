// Writes a saved chat of 30 figure replies for the verify account, so figures-bytes can time a long thread of figures.
//
//   ORBIT_DATA_DIR=.verify/sandbox/data node --import tsx scripts/qa/seed-figure-thread.ts [--old | --legacy]
//
// Each assistant message holds one render_ui part as the tool stores it, made by the tool itself from a fixture in
// scripts/qa/fixtures/figures/, every built figure in turn. `--old` writes the same chat as the original widgets (a
// Table of the same numbers), for a build that draws no figure. `--legacy` writes one reply per file in
// src/lib/genui/fixtures/legacy/, holding the part exactly as the code before figures stored it. Prints the chat id.
import { readdirSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { chats, messages, user } from "@/lib/db/schema";
import { renderUiTool } from "@/lib/genui/tool";
import { messageRepository } from "@/lib/messages";
import { FIGURE_FIXTURES } from "./figure-replies.mjs";

const VERIFY_EMAIL = "verify@orbit.local";
const COUNT = 30;
const old = process.argv.includes("--old");
const legacy = process.argv.includes("--legacy");
const LEGACY = "src/lib/genui/fixtures/legacy";

type Spec = { root: string; elements: Record<string, { type: string; props: Record<string, unknown>; children: string[] }> };

/** The same numbers as a Table, for a build without figures. */
function asTable(spec: Spec): Spec {
  const element = spec.elements[spec.root];
  const props = element.props as { title?: string; columns?: { label: string }[]; rows?: unknown[][]; items?: { label: string; value: number }[] };
  const table = props.items
    ? { columns: ["Part", "Value"], rows: props.items.map((item) => [item.label, item.value]) }
    : { columns: (props.columns ?? []).map((column) => column.label), rows: props.rows ?? [] };
  return { root: "table", elements: { table: { type: "Table", props: table, children: [] } } };
}

async function main() {
  const db = getDb();
  const owner = db.select({ id: user.id }).from(user).where(eq(user.email, VERIFY_EMAIL)).get();
  if (!owner) throw new Error("The verify account is missing. Run launch --mock first.");
  const fixtures = Object.values(FIGURE_FIXTURES).filter((spec) => spec !== FIGURE_FIXTURES.invalid) as Spec[];
  const stored = readdirSync(LEGACY).filter((file) => file.endsWith(".json")).sort().map((file) => JSON.parse(readFileSync(`${LEGACY}/${file}`, "utf8")).part as { toolCallId: string });
  const count = legacy ? stored.length : COUNT;
  const id = crypto.randomUUID();
  const start = Date.now() - count * 2 * 1000;
  const rows: (typeof messages.$inferInsert)[] = [];
  let parentId: string | null = null;
  for (let index = 0; index < count; index++) {
    let part: unknown = stored[index];
    if (!legacy) {
      const figure = fixtures[index % fixtures.length];
      const spec = old ? asTable(figure) : figure;
      const output = await (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(spec, { toolCallId: `seed-${index}`, messages: [], context: {} });
      part = { type: "tool-render_ui", toolCallId: `seed-${index}`, state: "output-available", input: spec, output };
    }
    const userId: string = crypto.randomUUID();
    const replyId: string = crypto.randomUUID();
    const prompt = `Figure ${index + 1}`;
    rows.push({ id: userId, chatId: id, parentId, role: "user", content: prompt, position: index * 2, createdAt: new Date(start + index * 2000), parts: JSON.stringify([{ type: "text", text: prompt }]) });
    rows.push({
      id: replyId, chatId: id, parentId: userId, role: "assistant", content: "", position: index * 2 + 1, createdAt: new Date(start + index * 2000 + 1000),
      parts: JSON.stringify([part]),
    });
    parentId = replyId;
  }
  db.transaction((tx) => {
    tx.insert(chats).values({ id, userId: owner.id, headId: parentId, title: legacy ? "Stored before figures" : old ? "Seeded widgets" : "Seeded figures", createdAt: new Date(start), updatedAt: new Date() }).run();
    tx.insert(messages).values(rows).run();
  });
  const saved = messageRepository(id).messages.length;
  if (saved !== count * 2) throw new Error(`stored ${saved} messages, expected ${count * 2}`);
  console.log(id);
}

void main();
