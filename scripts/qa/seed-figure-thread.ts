// Writes a saved chat of 30 figure replies for the verify account, so figures-bytes can time a long thread of figures.
//
//   ORBIT_DATA_DIR=.verify/sandbox/data node --import tsx scripts/qa/seed-figure-thread.ts [--old]
//
// Each assistant message holds one render_ui part as the tool stores it, made by the tool itself from a fixture in
// scripts/qa/fixtures/figures/, every built figure in turn. `--old` writes the same chat as the original widgets (a
// Table of the same numbers), for a build that draws no figure. Prints the chat id.
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { chats, messages, user } from "@/lib/db/schema";
import { renderUiTool } from "@/lib/genui/tool";
import { messageRepository } from "@/lib/messages";
import { FIGURE_FIXTURES } from "./figure-replies.mjs";

const VERIFY_EMAIL = "verify@orbit.local";
const COUNT = 30;
const old = process.argv.includes("--old");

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
  const id = crypto.randomUUID();
  const start = Date.now() - COUNT * 2 * 1000;
  const rows: (typeof messages.$inferInsert)[] = [];
  let parentId: string | null = null;
  for (let index = 0; index < COUNT; index++) {
    const figure = fixtures[index % fixtures.length];
    const spec = old ? asTable(figure) : figure;
    const output = await (renderUiTool.execute as (input: unknown, options: unknown) => Promise<unknown>)(spec, { toolCallId: `seed-${index}`, messages: [], context: {} });
    const userId: string = crypto.randomUUID();
    const replyId: string = crypto.randomUUID();
    const prompt = `Figure ${index + 1}`;
    rows.push({ id: userId, chatId: id, parentId, role: "user", content: prompt, position: index * 2, createdAt: new Date(start + index * 2000), parts: JSON.stringify([{ type: "text", text: prompt }]) });
    rows.push({
      id: replyId, chatId: id, parentId: userId, role: "assistant", content: "", position: index * 2 + 1, createdAt: new Date(start + index * 2000 + 1000),
      parts: JSON.stringify([{ type: "tool-render_ui", toolCallId: `seed-${index}`, state: "output-available", input: spec, output }]),
    });
    parentId = replyId;
  }
  db.transaction((tx) => {
    tx.insert(chats).values({ id, userId: owner.id, headId: parentId, title: old ? "Seeded widgets" : "Seeded figures", createdAt: new Date(start), updatedAt: new Date() }).run();
    tx.insert(messages).values(rows).run();
  });
  const stored = messageRepository(id).messages.length;
  if (stored !== COUNT * 2) throw new Error(`stored ${stored} messages, expected ${COUNT * 2}`);
  console.log(id);
}

void main();
