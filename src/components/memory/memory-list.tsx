"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { useInBrowser } from "@/components/browser-date";
import { Alert } from "@/components/page/failure";
import { canTest, FixLink, StatusWord, TestButton, useRefreshWhenShown, useToolTest } from "@/components/tools/tool-status";
import { PageFrame } from "@/components/page/page-frame";
import { RowControls, RowShell, RowText } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { TEXTAREA } from "@/components/page/field";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { memoryWriteError } from "./save-error";
import { isMemorySearchPending, visibleMemories } from "./visible-memories";
import type { DreamStatus } from "@/lib/memory/dream";
import { requestJson, useLoaded } from "@/lib/request-json";
import type { ToolView } from "@/lib/tools/status";

type MemoryKind = "fact" | "preference" | "summary";

export type MemoryItem = {
  id: string;
  kind: MemoryKind;
  text: string;
  sourceChatId: string | null;
  sourceMessageId: string | null;
  sourceTitle: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  embedded: boolean;
};

const KIND_LABEL: Record<MemoryKind, string> = {
  fact: "Fact",
  preference: "Preference",
  summary: "Summary",
};

const memoryItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["fact", "preference", "summary"]),
  text: z.string(),
  sourceChatId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  sourceTitle: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  embedded: z.boolean(),
});

function memorySearchBody(query: string) {
  return z.object({ memories: z.array(memoryItemSchema) }).transform((body) => ({ query, rows: body.memories }));
}

const savedMemory = z.object({ memory: memoryItemSchema });
const deletedMemory = z.object({ id: z.string() });

function formatWhen(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(value));
}

function formatDayTime(value: string) {
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
}

// Call only in the browser, so the times are in the reader's time zone.
function dreamLine(status: Exclude<DreamStatus, { state: "never" }>) {
  if (status.state === "running") return `Dreaming since ${formatTime(status.startedAt)}`;
  if (status.state === "failed") {
    const line = `Dream failed ${formatDayTime(status.finishedAt)}`;
    return status.error === "Dream failed" ? line : `${line}. ${status.error}`;
  }
  const chats = `${status.chats} ${status.chats === 1 ? "chat" : "chats"}`;
  return `Last dream ${formatDayTime(status.finishedAt)}. ${chats}, ${status.added} added, ${status.merged} merged`;
}

function sourceHref(memory: MemoryItem) {
  if (!memory.sourceChatId) return null;
  const message = memory.sourceMessageId ? `?m=${encodeURIComponent(memory.sourceMessageId)}` : "";
  return `/c/${memory.sourceChatId}${message}`;
}

// The status the tools sheet and /tools show for Memory, with the next step beside it. Test stays in every state, so a
// Test that passes keeps focus on the button. The dreaming line is the row's note.
function MemoryStatus({ tool, dream, dreamFailed }: { tool: ToolView; dream: string | null; dreamFailed: boolean }) {
  const { testing, error, test } = useToolTest(tool.id);
  const failing = tool.status.state === "failing" ? tool.status : null;
  return (
    <>
      <RowShell note={dream !== null} busy={testing}>
        <RowText title="Memory" note={dream === null ? undefined : <span className={dreamFailed ? "tabular-nums text-destructive" : "tabular-nums"}>{dream}</span>} />
        <RowControls>
          <StatusWord status={tool.status} />
          {canTest(tool.status) ? <TestButton testing={testing} onClick={test} /> : null}
          {tool.status.state === "off" && tool.configureHref ? (
            <Button asChild>
              <Link href={tool.configureHref}>Set up</Link>
            </Button>
          ) : null}
          <FixLink tool={tool} />
        </RowControls>
      </RowShell>
      {failing ? <Alert text={failing.error} className="pb-1" /> : null}
      {error ? <Alert text={error} className="pb-1" /> : null}
    </>
  );
}

export function MemoryList({
  initial,
  unreadable,
  tool,
  dreamStatus,
}: {
  initial: MemoryItem[];
  unreadable: boolean;
  tool: ToolView;
  dreamStatus: DreamStatus;
}) {
  const router = useRouter();
  useRefreshWhenShown();
  const inBrowser = useInBrowser();
  const [query, setQuery] = useState("");
  const [search, loadSearch, reloadSearch, resetSearch] = useLoaded<{ query: string; rows: MemoryItem[] }>({ status: "idle" });
  const requested = useRef("");
  const searchedQuery = useRef("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [kind, setKind] = useState<MemoryKind>("fact");
  const [pending, setPending] = useState(false);
  const [writeError, setWriteError] = useState<{ id: string; text: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MemoryItem | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    searchedQuery.current = trimmed;
    if (!trimmed) {
      requested.current = "";
      resetSearch();
      return;
    }
    resetSearch({ status: "pending" });
    const timer = window.setTimeout(() => {
      requested.current = trimmed;
      loadSearch(`/api/memories?q=${encodeURIComponent(trimmed)}`, {}, memorySearchBody(trimmed));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query, loadSearch, resetSearch]);

  // A finished write makes the filtered view stale, so it reloads the search the user still sees. The query comes from
  // the ref, not this closure, so a query typed while the write was in flight is the one that reloads.
  function refreshSearch() {
    const trimmed = searchedQuery.current;
    if (!trimmed) return;
    reloadSearch(`/api/memories?q=${encodeURIComponent(trimmed)}`, {}, memorySearchBody(trimmed));
  }

  function save(id: string) {
    setPending(true);
    setWriteError(null);
    void requestJson(
      `/api/memories/${id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: draft, kind }),
      },
      {
        parse: savedMemory,
        onOk: () => {
          setEditing(null);
          router.refresh();
          setPending(false);
          refreshSearch();
        },
        onFailed: (failure) => {
          setWriteError({ id, text: (failure.kind === "http" && failure.error) || memoryWriteError(null) });
          setPending(false);
        },
      },
    );
  }

  function remove(id: string) {
    setPending(true);
    setWriteError(null);
    void requestJson(`/api/memories/${id}`, { method: "DELETE" }, {
      parse: deletedMemory,
      onOk: () => {
        setEditing(null);
        setPendingDelete(null);
        setPending(false);
        router.refresh();
        refreshSearch();
      },
      onFailed: () => {
        setWriteError({ id, text: "Could not delete" });
        setPendingDelete(null);
        setPending(false);
      },
    });
  }

  const trimmed = query.trim();
  const searchFailed = search.status === "failed" && requested.current === trimmed;
  const fetched = search.status === "done" || search.status === "revalidating" ? search.data : searchFailed ? { query: trimmed, rows: [] } : null;
  const visible = visibleMemories(query, initial, fetched);
  const searching = search.status === "revalidating" || isMemorySearchPending(query, fetched);
  // Before hydration a no-break space holds the line, so the page does not move when the time appears.
  const dream = dreamStatus.state === "never" ? null : inBrowser ? dreamLine(dreamStatus) : "\u00a0";

  return (
    <PageFrame title="Memory">
      <Section>
        <MemoryStatus tool={tool} dream={dream} dreamFailed={dreamStatus.state === "failed"} />
        {unreadable ? <Alert text="Could not read memories." /> : null}
        <div className="mt-3 mb-1">
          <Input aria-label="Search" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        {searchFailed && <Alert text="Could not search" />}
        <ul aria-busy={searching}>
          {visible.map((memory) => {
            const href = sourceHref(memory);
            const open = editing === memory.id;
            return (
              <li key={memory.id}>
                {open ? (
                  <form
                    className="flex flex-col gap-3 py-3 shadow-[inset_0_1px_0_var(--line)]"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void save(memory.id);
                    }}
                  >
                    <textarea aria-label="Memory" value={draft} onChange={(event) => setDraft(event.target.value)} rows={3} className={TEXTAREA} />
                    <Select value={kind} onValueChange={(value) => setKind(value as MemoryKind)}>
                      <SelectTrigger aria-label="Kind" className="w-52 max-w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(KIND_LABEL).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="flex gap-2">
                      <Button type="submit" disabled={pending}>
                        Save
                      </Button>
                      <Button type="button" disabled={pending} onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  <RowShell note>
                    <RowText
                      title={memory.text}
                      note={
                        <span className="tabular-nums">
                          {KIND_LABEL[memory.kind]}
                          {inBrowser ? <> <span aria-hidden>·</span> {memory.lastUsedAt ? `Used ${formatWhen(memory.lastUsedAt)}` : formatWhen(memory.createdAt)}</> : null}
                          {href ? <> <span aria-hidden>·</span>{" "}<Link href={href} className="set-link whitespace-normal">{memory.sourceTitle || "Chat"}</Link></> : null}
                        </span>
                      }
                    />
                    <RowControls className="gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setEditing(memory.id);
                          setDraft(memory.text);
                          setKind(memory.kind);
                          setWriteError(null);
                        }}
                      >
                        Edit
                      </Button>
                      <Button type="button" variant="ghost" size="xs" onClick={() => setPendingDelete(memory)}>
                        Delete
                      </Button>
                    </RowControls>
                  </RowShell>
                )}
                {writeError?.id === memory.id && <Alert text={writeError.text} className="pb-2" />}
              </li>
            );
          })}
        </ul>
      </Section>
      <Dialog open={pendingDelete !== null} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <DialogContent variant="calm">
          <DialogHeader>
            <DialogTitle>Delete this memory?</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button data-autofocus type="button" onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={pending} onClick={() => pendingDelete && void remove(pendingDelete.id)}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageFrame>
  );
}
