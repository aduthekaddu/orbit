"use client";

import { useEffect, useId, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CaretRightIcon, PlugsConnectedIcon, PlusIcon } from "@phosphor-icons/react";
import { SyntaxHighlighter } from "@/components/chat/code-block";
import { Alert } from "@/components/page/failure";
import { RowControls, RowShell } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Status, type StatusTone } from "@/components/page/status";
import { useShown } from "@/components/use-shown";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { MCP_AUTH_KINDS, MCP_LIMITS, MCP_TOOL_MODES, type McpAuthKind, type McpServerView, type McpToolDefinition, type McpToolMode } from "@/lib/mcp/types";
import { requestJson, useLatestRequest } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { cn } from "@/lib/utils";
import { createMcpServers, deletedSchema, type McpServersStore, type ServerRow } from "./mcp-servers-store";
import { AUTH_LABELS, hintWords, mcpCreatedSchema, mcpStatus, type McpStatus, needsReview } from "./mcp-view";
import { formatMs, noClock, readClock, relativeTime, subscribeClock } from "./tools-list";

const STATE: Record<McpStatus["state"], { word: string; tone: StatusTone }> = {
  new: { word: "New", tone: "idle" },
  ready: { word: "Ready", tone: "working" },
  failing: { word: "Failing", tone: "unreachable" },
  changed: { word: "Changed", tone: "limited" },
};

const MODE_LABELS: Record<McpToolMode, string> = { off: "Off", ask: "Ask", always: "Always" };

// The one sentence the plan requires at the selector.
export const ALWAYS_SENTENCE = "Always allows future calls with new arguments without another prompt.";

// `n` counts the openings, so a dialog that opens again starts from a fresh form.
type Open = { kind: "closed" } | { kind: "add"; n: number } | { kind: "disconnect"; n: number; server: McpServerView };

/** Where the OAuth callback sent the browser back: `?mcpSignIn=done|failed&server=<id>`. */
export type McpSignInReturn = { result: "done" | "failed"; serverId: string | null };

const SIGN_IN_FAILED = "Sign-in failed. Try again.";

export function McpServers({ initial, signIn = null }: { initial: McpServerView[]; signIn?: McpSignInReturn | null }) {
  const [store] = useState(() => {
    const created = createMcpServers(initial);
    if (signIn?.serverId) created.toggle(signIn.serverId);
    return created;
  });
  // The callback's query shows once. A reload of /tools then shows the saved state only.
  useEffect(() => {
    if (signIn) window.history.replaceState(null, "", window.location.pathname);
  }, [signIn]);
  return <McpServersView store={store} signInFailed={signIn?.result === "failed"} />;
}

export function McpServersView({ store, signInFailed = false }: { store: McpServersStore; signInFailed?: boolean }) {
  const { rows, loadError } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [open, setOpen] = useState<Open>({ kind: "closed" });
  const openings = useRef(0);
  const close = () => setOpen({ kind: "closed" });
  // The dialog's content stays mounted while it plays its exit: `open` alone drives the Dialog.
  const shown = useShown<Exclude<Open, { kind: "closed" }>>(open.kind === "closed" ? null : open);
  return (
    <Section
      heading="MCP servers"
      headingId="mcp-servers-heading"
      action={
        <Button  onClick={() => setOpen({ kind: "add", n: ++openings.current })}>
          <PlusIcon weight="regular" />
          Add server
        </Button>
      }
    >
      {loadError ? <Alert text={loadError} onRetry={() => void store.reload()} className="mt-0 pb-2" /> : null}
      {signInFailed ? <Alert text={SIGN_IN_FAILED} className="mt-0 pb-2" /> : null}
      {rows.length > 0 ? (
        <ul>
          {rows.map((row) => (
            <ServerRowItem key={row.server.id} row={row} store={store} onDisconnect={() => setOpen({ kind: "disconnect", n: ++openings.current, server: row.server })} />
          ))}
        </ul>
      ) : null}
      <Dialog open={open.kind !== "closed"} onOpenChange={(next) => (next ? undefined : close())}>
        {shown?.kind === "add" ? (
          <AddServer key={shown.n} onCancel={close} onSaved={(server) => { close(); store.added(server); }} />
        ) : shown?.kind === "disconnect" ? (
          <Disconnect key={shown.n} server={shown.server} onCancel={close} onDone={() => { close(); store.removed(shown.server.id); }} />
        ) : null}
      </Dialog>
    </Section>
  );
}

function ServerDialog({ pending, ...props }: React.ComponentProps<typeof DialogContent> & { pending: boolean }) {
  return (
    <DialogContent
      {...props}
      aria-describedby={undefined}
      showCloseButton={!pending && props.variant !== "calm"}
      onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }}
      onInteractOutside={(event) => { if (pending) event.preventDefault(); }}
    />
  );
}

/** Label, URL and auth. Saving contacts nobody: Test connection does. */
export function AddServer({ onSaved, onCancel }: { onSaved: (server: McpServerView) => void; onCancel: () => void }) {
  const ids = useId();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [authKind, setAuthKind] = useState<McpAuthKind>("none");
  const [token, setToken] = useState("");
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const latest = useLatestRequest();
  const pending = state.status === "pending";
  const edit = () => dispatch({ type: "edit" });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    dispatch({ type: "submit" });
    const body = { label: label.trim(), url: url.trim(), authKind, bearerToken: authKind === "bearer" ? token.trim() : undefined };
    void requestJson("/api/mcp/servers", {
      method: "POST",
      signal: latest(),
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }, {
      parse: mcpCreatedSchema,
      onOk: ({ server }) => {
        dispatch({ type: "succeed" });
        onSaved(server);
      },
      onFailed: (failure) => dispatch({ type: "fail", error: (failure.kind === "http" && failure.error) || "Could not save." }),
    });
  }

  return (
    <ServerDialog pending={pending}>
      <DialogHeader>
        <DialogTitle>Add server</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-label`}>Label</Label>
          <Input data-autofocus id={`${ids}-label`} name="label" required value={label} maxLength={MCP_LIMITS.label} autoComplete="off" onChange={(event) => { edit(); setLabel(event.target.value); }} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-url`}>URL</Label>
          <Input
            id={`${ids}-url`} name="url" type="url" inputMode="url" required value={url} maxLength={MCP_LIMITS.url}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            onChange={(event) => { edit(); setUrl(event.target.value); }}
          />
        </div>
        <fieldset className="flex min-w-0 flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-ui text-foreground">Auth</legend>
          <ToggleGroup
            type="single"
            value={authKind}
            aria-label="Auth"
            // Radix sends "" when the chosen item is pressed again.
            onValueChange={(value) => { if (value) { edit(); setAuthKind(value as McpAuthKind); setToken(""); } }}
            className="w-full"
          >
            {MCP_AUTH_KINDS.map((kind) => (
              <ToggleGroupItem key={kind} value={kind}>
                {AUTH_LABELS[kind]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </fieldset>
        {authKind === "bearer" ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-token`}>Token</Label>
            <Input id={`${ids}-token`} name="token" type="password" required value={token} maxLength={MCP_LIMITS.bearer} autoComplete="off" onChange={(event) => { edit(); setToken(event.target.value); }} />
          </div>
        ) : null}
        {state.status === "failed" ? <Alert text={state.error} className="mt-0" /> : null}
        <div className="flex items-center justify-end gap-2">
          <Button type="button" onClick={onCancel} disabled={pending}>Cancel</Button>
          <Button type="submit" aria-disabled={pending || undefined} aria-busy={pending || undefined}>
            Save
          </Button>
        </div>
      </form>
    </ServerDialog>
  );
}

function Disconnect({ server, onCancel, onDone }: { server: McpServerView; onCancel: () => void; onDone: () => void }) {
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const latest = useLatestRequest();
  const pending = state.status === "pending";
  function remove() {
    if (pending) return;
    dispatch({ type: "submit" });
    void requestJson(`/api/mcp/servers/${encodeURIComponent(server.id)}`, { method: "DELETE", signal: latest() }, {
      parse: deletedSchema,
      onOk: () => {
        dispatch({ type: "succeed" });
        onDone();
      },
      onFailed: (failure) => dispatch({ type: "fail", error: (failure.kind === "http" && failure.error) || "Could not disconnect." }),
    });
  }
  return (
    <ServerDialog pending={pending} variant="calm">
      <DialogHeader>
        <DialogTitle className="leading-snug wrap-anywhere">Disconnect {server.label}?</DialogTitle>
      </DialogHeader>
      {state.status === "failed" ? <Alert text={state.error} className="mt-0" /> : null}
      <DialogFooter>
        <Button data-autofocus onClick={onCancel} disabled={pending}>Cancel</Button>
        <Button variant="destructive" aria-disabled={pending || undefined} aria-busy={pending || undefined} onClick={remove}>
          Disconnect
        </Button>
      </DialogFooter>
    </ServerDialog>
  );
}

// A busy button keeps its width: the label it does not show sits in the same grid cell as an invisible sizer.
function BusyButton({ busy, busyText, children, onClick }: { busy: boolean; busyText: string; children: string; onClick: () => void }) {
  return (
    <Button data-test-button="" data-sizer={busy ? children : busyText} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={onClick} className="inline-grid place-items-center">
      <span>{busy ? busyText : children}</span>
    </Button>
  );
}

function ServerRowItem({ row, store, onDisconnect }: { row: ServerRow; store: McpServersStore; onDisconnect: () => void }) {
  const { server, open, action, result } = row;
  const id = useId();
  const triggerId = `${id}trigger`;
  const panelId = `${id}panel`;
  const now = useSyncExternalStore(subscribeClock, readClock, noClock);
  const status = mcpStatus(server);
  const state = STATE[status.state];
  const signIn = server.authKind === "oauth" && !server.authSet;
  const error = result.kind === "failed" ? result.error : status.error;
  const busy = action === "testing" || action === "signing-in";
  const time = server.lastOkAt && now !== null ? (
    <time dateTime={server.lastOkAt} className="tabular-nums text-meta text-tertiary">{relativeTime(server.lastOkAt, now)}</time>
  ) : null;

  return (
    <RowShell as="li" data-mcp-server={server.id} busy={busy}>
      <button
        type="button"
        id={triggerId}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => store.toggle(server.id)}
        className="group flex min-h-9 min-w-0 flex-[1_1_16rem] pointer-coarse:min-h-11 cursor-pointer items-center gap-2.5 rounded-md text-left"
      >
        <CaretRightIcon weight="bold" className={cn("size-3 shrink-0 text-tertiary transition-[rotate,color] duration-(--dur-4) ease-out group-hover:text-muted-foreground", open && "rotate-90")} />
        <PlugsConnectedIcon weight="regular" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate text-sm font-ui text-foreground">{server.label}</span>
        <Status data-mcp-state={status.state} tone={state.tone} busy={busy} className="ml-1 shrink-0 text-meta">{state.word}</Status>
      </button>
      <RowControls className="@max-[40rem]/page:basis-full @max-[40rem]/page:justify-end">
        {time}
        {signIn ? (
          <BusyButton busy={action === "signing-in"} busyText="Signing in" onClick={() => void store.signIn(server.id)}>Sign in</BusyButton>
        ) : (
          <BusyButton busy={action === "testing"} busyText="Testing" onClick={() => void store.test(server.id)}>Test connection</BusyButton>
        )}
      </RowControls>
      {error || result.kind === "passed" ? (
        <div className="flex basis-full flex-col items-start pb-1 pl-7">
          {error ? <Alert text={error} className="mt-0" /> : null}
          {result.kind === "passed" ? (
            <p role="status" className="tabular-nums text-meta text-muted-foreground">
              {result.tools === 1 ? "1 tool" : `${result.tools} tools`} · {formatMs(result.ms)}
            </p>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div id={panelId} role="region" aria-labelledby={triggerId} className="mt-0.5 mb-2 ml-2 flex min-w-0 basis-full flex-col gap-4 border-l pl-4">
          <ServerPanel row={row} store={store} />
          <div className="flex justify-end">
            <Button variant="destructive" size="xs"  onClick={onDisconnect}>
              Disconnect
            </Button>
          </div>
        </div>
      ) : null}
    </RowShell>
  );
}

function Facts({ server }: { server: McpServerView }) {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Destination</dt>
      <dd data-mcp-origin className="min-w-0 font-mono wrap-anywhere">{server.origin}</dd>
      <dt className="text-muted-foreground">Auth</dt>
      <dd>{AUTH_LABELS[server.authKind]}</dd>
    </dl>
  );
}

function Hints({ words }: { words: string[] }) {
  if (words.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {words.map((word) => (
        <span key={word} className={cn("rounded-sm px-1.5 text-meta inset-ring inset-ring-line", word === "Destructive" ? "text-destructive" : "text-muted-foreground")}>
          {word}
        </span>
      ))}
    </span>
  );
}

/** A remote description, escaped by React, kept to a scrollable box so a long one cannot push the page. */
function Description({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <p tabIndex={0} className="max-h-32 overflow-y-auto rounded-md text-meta whitespace-pre-wrap text-muted-foreground wrap-anywhere scrollbar-thin">
      {text}
    </p>
  );
}

function ToolHead({ tool, tag }: { tool: McpToolDefinition; tag?: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 font-mono text-sm font-ui-strong wrap-anywhere">{tool.name}</span>
      {tool.title ? <span className="min-w-0 text-meta text-muted-foreground wrap-anywhere">{tool.title}</span> : null}
      {tag ? <span className="rounded-sm bg-fill-selected px-1.5 text-meta text-foreground">{tag}</span> : null}
      <Hints words={hintWords(tool.annotations)} />
    </div>
  );
}

function Schemas({ tool }: { tool: McpToolDefinition }) {
  return (
    <details className="group/schema min-w-0">
      <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-md text-meta text-muted-foreground hover:text-foreground max-sm:min-h-touch pointer-coarse:min-h-touch">
        <CaretRightIcon weight="regular" className="size-3 transition-transform duration-200 ease-out group-open/schema:rotate-90" />
        Schema
      </summary>
      <div className="mt-1.5 flex min-w-0 flex-col gap-1.5">
        <SyntaxHighlighter standalone language="json" code={JSON.stringify(tool.inputSchema, null, 2)} />
        {tool.outputSchema ? <SyntaxHighlighter standalone language="json" code={JSON.stringify(tool.outputSchema, null, 2)} /> : null}
      </div>
    </details>
  );
}

function ServerPanel({ row, store }: { row: ServerRow; store: McpServersStore }) {
  const { server } = row;
  if (needsReview(server) && server.candidate) return <Review row={row} store={store} />;
  if (server.tools.length > 0 && server.catalogState === "ready") return <Permissions row={row} store={store} />;
  return <Facts server={server} />;
}

function Review({ row, store }: { row: ServerRow; store: McpServersStore }) {
  const { server, action } = row;
  const candidate = server.candidate!;
  const { added, changed, removed } = candidate.diff;
  const tagFor = (name: string) => (added.includes(name) && server.tools.length > 0 ? "Added" : changed.includes(name) ? "Changed" : undefined);
  const counts = [
    server.tools.length > 0 && added.length > 0 ? `${added.length} added` : null,
    changed.length > 0 ? `${changed.length} changed` : null,
    removed.length > 0 ? `${removed.length} removed` : null,
  ].filter(Boolean);
  return (
    <div data-mcp-review className="flex min-w-0 flex-col gap-4">
      <Facts server={server} />
      {counts.length > 0 ? <p className="tabular-nums text-meta text-muted-foreground">{counts.join(" · ")}</p> : null}
      {candidate.tools.length === 0 ? <p className="text-meta text-muted-foreground">No tools</p> : null}
      {candidate.tools.map((tool) => (
        <div key={tool.name} data-mcp-tool={tool.name} className="flex min-w-0 flex-col gap-1.5">
          <ToolHead tool={tool} tag={tagFor(tool.name)} />
          <Description text={tool.description} />
          <Schemas tool={tool} />
        </div>
      ))}
      {removed.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {removed.map((name) => (
            <li key={name} className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 font-mono text-sm text-muted-foreground line-through wrap-anywhere">{name}</span>
              <span className="rounded-sm bg-fill-selected px-1.5 text-meta text-foreground">Removed</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex justify-end">
        <BusyButton busy={action === "approving"} busyText="Approving" onClick={() => void store.approve(server.id)}>
          Approve tool list
        </BusyButton>
      </div>
    </div>
  );
}

function Permissions({ row, store }: { row: ServerRow; store: McpServersStore }) {
  const { server, saving, modeError } = row;
  const sentenceId = useId();
  return (
    <div data-mcp-permissions className="flex min-w-0 flex-col gap-4">
      <Facts server={server} />
      <p id={sentenceId} className="text-meta text-muted-foreground">{ALWAYS_SENTENCE}</p>
      {modeError ? <Alert text={modeError} /> : null}
      <ul className="flex flex-col gap-4">
        {server.tools.map((tool) => {
          const mode = saving.get(tool.name) ?? tool.mode;
          return (
            <li key={tool.name} data-mcp-tool={tool.name} className="flex min-w-0 flex-col gap-1.5">
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <ToolHead tool={tool} />
                <ToggleGroup
                  type="single"
                  value={mode}
                  // Radix sends "" when the chosen item is pressed again.
                  onValueChange={(value) => { if (value) void store.setMode(server.id, tool.name, value as McpToolMode); }}
                  aria-label={`${tool.name} permission`}
                  aria-describedby={sentenceId}
                  aria-busy={saving.has(tool.name) || undefined}
                  className="w-full shrink-0 sm:w-fit"
                >
                  {MCP_TOOL_MODES.map((option) => (
                    <ToggleGroupItem key={option} value={option}>
                      {MODE_LABELS[option]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              <Description text={tool.description} />
              <Schemas tool={tool} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
