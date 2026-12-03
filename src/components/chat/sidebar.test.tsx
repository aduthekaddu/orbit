process.env.TZ = "America/New_York";

import assert from "node:assert/strict";
import test from "node:test";
import { renderToString } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { UserId } from "@/lib/policy";
import { Sidebar } from "./sidebar";

const router: AppRouterInstance = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "b1" };
const DAY_MS = 86_400_000;

// 2026-11-28T14:00Z is 23:00 on Nov 28 in Tokyo and 09:00 on Nov 28 in New York.
const chats = [
  { id: "late", title: "Late", updatedAt: "2026-11-28T14:00:00.000Z" },
  { id: "old", title: "Old", updatedAt: "2026-10-01T12:00:00.000Z" },
];

function paint(serverToday: { timeZone: string; day: number } | null) {
  return renderToString(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/c/other">
        <TooltipProvider>
          <Sidebar
            chats={chats}
            serverToday={serverToday}
            accountId={"user-1" as UserId}
            email="reader@orbit.local"
            role="admin"
            onNewChat={() => {}}
            onSearch={() => {}}
            onRename={() => {}}
            onDelete={() => {}}
            beforeSignOut={async () => true}
            leaving={null}
            onNavigate={() => {}}
          />
        </TooltipProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

const headings = (html: string) => [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((match) => match[1]);

test("with the reader's zone known, the server HTML already holds the headings the browser will show", () => {
  const html = paint({ timeZone: "Asia/Tokyo", day: Date.UTC(2026, 10, 29) / DAY_MS });
  assert.deepEqual(headings(html), ["Yesterday", "Older"]);
  assert.ok(html.indexOf("Late") < html.indexOf("Older"), "Late is listed before the Older heading");
});

test("the server groups in the reader's zone, not its own", () => {
  assert.deepEqual(headings(paint({ timeZone: "America/New_York", day: Date.UTC(2026, 10, 28) / DAY_MS })), ["Today", "Older"]);
});

test("with no saved zone, the server HTML lists the chats with no headings", () => {
  const html = paint(null);
  assert.deepEqual(headings(html), []);
  assert.ok(html.includes("Late") && html.includes("Old"));
});
