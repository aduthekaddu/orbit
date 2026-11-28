"use client";

import { useEffect, useId, useReducer, useState, useSyncExternalStore, type ReactNode } from "react";
import { CaretRightIcon, PlugsConnectedIcon, PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { SyntaxHighlighter } from "@/components/chat/code-block";
import { OrbitMark } from "@/components/orbit-mark";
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
import { AUTH_LABELS, hintWords, mcpCreatedSchema, needsReview } from "./mcp-view";
import { Alert, formatMs, noClock, readClock, relativeTime, subscribeClock } from "./tools-list";

const STATE: Record<McpServerView["catalogState"], { word: string; dot: string }> = {
  new: { word: "New", dot: "bg-muted-foreground/60" },
  ready: { word: "Ready", dot: "bg-positive" },
  changed: { word: "Changed", dot: "bg-warning" },
};

const MODE_LABELS: Record<McpToolMode, string> = { off: "Off", ask: "Ask", always: "Always" };

// The one sentence the plan requires at the selector.
export const ALWAYS_SENTENCE = "Always allows future calls with new arguments without another prompt.";

type Open = { kind: "closed" } | { kind: "add" } | { kind: "disconnect"; server: McpServerView };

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
  const close = () => setOpen({ kind: "closed" });
  return (
    <section aria-labelledby="mcp-servers-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="mcp-servers-heading" className="text-sm font-medium">MCP servers</h2>
        <Button variant="outline" size="sm" className="max-sm:min-h-touch" onClick={() => setOpen({ kind: "add" })}>
          <PlusIcon weight="regular" />
          Add server
        </Button>
      </div>
      {loadError ? <Alert text={loadError} onRetry={() => void store.reload()} /> : null}
      {signInFailed ? <Alert text={SIGN_IN_FAILED} /> : null}
      {rows.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-card shadow-card">
          {rows.map((row) => (
            <ServerRowItem key={row.server.id} row={row} store={store} onDisconnect={() => setOpen({ kind: "disconnect", server: row.server })} />
          ))}
        </ul>
      ) : null}
      <Dialog open={open.kind !== "closed"} onOpenChange={(next) => (next ? undefined : close())}>
        {open.kind === "add" ? (
          <AddServer onCancel={close} onSaved={(server) => { close(); store.added(server); }} />
        ) : open.kind === "disconnect" ? (
          <Disconnect server={open.server} onCancel={close} onDone={() => { close(); store.removed(open.server.id); }} />
        ) : null}
      </Dialog>
    </section>
  );
}

function ServerDialog({ pending, ...props }: React.ComponentProps<typeof DialogContent> & { pending: boolean }) {
  return (
    <DialogContent
      {...props}
      aria-describedby={undefined}
      showCloseButton={!pending}
      onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }}
      onInteractOutside={(event) => { if (pending) event.preventDefault(); }}
    />
  );
}

function FormError({ error }: { error: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 text-meta text-destructive">
      <WarningCircleIcon weight="regular" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{error}</span>
    </p>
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
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-label`} className="text-meta text-muted-foreground">Label</Label>
          <Input id={`${ids}-label`} name="label" required value={label} maxLength={MCP_LIMITS.label} autoComplete="off" onChange={(event) => { edit(); setLabel(event.target.value); }} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-url`} className="text-meta text-muted-foreground">URL</Label>
          <Input
            id={`${ids}-url`} name="url" type="url" inputMode="url" required value={url} maxLength={MCP_LIMITS.url}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            onChange={(event) => { edit(); setUrl(event.target.value); }}
          />
        </div>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 text-meta text-muted-foreground">Auth</legend>
          <div className="flex gap-0.5 rounded-full border bg-surface-sunken p-0.5">
            {MCP_AUTH_KINDS.map((kind) => (
              <label
                key={kind}
                className="relative flex h-8 flex-auto cursor-pointer items-center justify-center rounded-full px-2.5 text-sm whitespace-nowrap font-medium text-muted-foreground transition-colors duration-150 ease-orbit hover:text-foreground has-checked:bg-surface-raised has-checked:text-foreground has-checked:shadow-card has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 pointer-coarse:h-11"
              >
                <input
                  type="radio" name="authKind" value={kind} checked={authKind === kind} className="sr-only"
                  onChange={() => { edit(); setAuthKind(kind); setToken(""); }}
                />
                {AUTH_LABELS[kind]}
              </label>
            ))}
          </div>
        </fieldset>
        {authKind === "bearer" ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-token`} className="text-meta text-muted-foreground">Token</Label>
            <Input id={`${ids}-token`} name="token" type="password" required value={token} maxLength={MCP_LIMITS.bearer} autoComplete="off" onChange={(event) => { edit(); setToken(event.target.value); }} />
          </div>
        ) : null}
        {state.status === "failed" ? <FormError error={state.error} /> : null}
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
          <Button type="submit" aria-disabled={pending || undefined} aria-busy={pending || undefined} className="aria-disabled:opacity-50">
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
    <ServerDialog pending={pending} className="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle className="leading-snug wrap-anywhere">Disconnect {server.label}?</DialogTitle>
      </DialogHeader>
      {state.status === "failed" ? <FormError error={state.error} /> : null}
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
        <Button variant="destructive" aria-disabled={pending || undefined} aria-busy={pending || undefined} className="aria-disabled:opacity-50" onClick={remove}>
          Disconnect
        </Button>
      </DialogFooter>
    </ServerDialog>
  );
}

function BusyButton({ busy, busyText, children, onClick, variant = "outline" }: {
  busy: boolean; busyText: string; children: ReactNode; onClick: () => void; variant?: "outline" | "default";
}) {
  return (
    <Button
      variant={variant} size="sm" aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={onClick}
      className="aria-disabled:cursor-default aria-disabled:opacity-50 max-sm:min-h-touch"
    >
      {busy ? <OrbitMark busy tone="mono" className="size-3.5" /> : null}
      {busy ? busyText : children}
    </Button>
  );
}

function ServerRowItem({ row, store, onDisconnect }: { row: ServerRow; store: McpServersStore; onDisconnect: () => void }) {
  const { server, open, action, result } = row;
  const id = useId();
  const triggerId = `${id}trigger`;
  const panelId = `${id}panel`;
  const now = useSyncExternalStore(subscribeClock, readClock, noClock);
  const state = STATE[server.catalogState];
  const signIn = server.authKind === "oauth" && !server.authSet;
  const error = result.kind === "failed" ? result.error : server.error;
  const time = server.lastOkAt && now !== null ? (
    <time dateTime={server.lastOkAt} className="num text-meta text-muted-foreground">{relativeTime(server.lastOkAt, now)}</time>
  ) : null;

  return (
    <li data-mcp-server={server.id}>
      <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3 sm:px-5 sm:py-3.5">
        <button
          type="button"
          id={triggerId}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => store.toggle(server.id)}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-focus focus-visible:ring-ring/50 max-sm:min-h-touch max-sm:w-full"
        >
          <CaretRightIcon weight="regular" className={cn("size-3.5 shrink-0 text-muted-foreground transition-[rotate,color] duration-200 ease-orbit group-hover:text-foreground", open && "rotate-90")} />
          <PlugsConnectedIcon weight="regular" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-medium text-foreground">{server.label}</span>
          <span data-mcp-state={server.catalogState} className="inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground max-sm:ml-auto">
            <span aria-hidden className={cn("size-1.5 rounded-full", state.dot)} />
            {state.word}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-3">
          {time}
          <div className="ml-auto">
            {signIn ? (
              <BusyButton busy={action === "signing-in"} busyText="Signing in" onClick={() => void store.signIn(server.id)}>Sign in</BusyButton>
            ) : (
              <BusyButton busy={action === "testing"} busyText="Testing" onClick={() => void store.test(server.id)}>Test connection</BusyButton>
            )}
          </div>
        </div>
      </div>
      {error || result.kind === "passed" ? (
        <div className="-mt-1 flex flex-col gap-1 px-4 pb-3 sm:pr-5 sm:pb-3.5 sm:pl-17.5">
          {error ? <Alert text={error} /> : null}
          {result.kind === "passed" ? (
            <p role="status" className="num text-meta text-muted-foreground">
              {result.tools === 1 ? "1 tool" : `${result.tools} tools`} · {formatMs(result.ms)}
            </p>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <div id={panelId} role="region" aria-labelledby={triggerId} className="flex min-w-0 flex-col gap-4 px-4 pb-4 sm:pr-5 sm:pl-17.5">
          <ServerPanel row={row} store={store} />
          <div className="flex justify-end">
            <Button variant="ghost" size="xs" className="text-destructive hover:text-destructive max-sm:min-h-touch" onClick={onDisconnect}>
              Disconnect
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function Facts({ server }: { server: McpServerView }) {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-meta">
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
        <span key={word} className={cn("rounded-sm border px-1.5 text-meta", word === "Destructive" ? "border-destructive/40 text-destructive" : "text-muted-foreground")}>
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
    <p tabIndex={0} className="max-h-32 overflow-y-auto rounded-md text-meta whitespace-pre-wrap text-muted-foreground wrap-anywhere scrollbar-thin outline-none focus-visible:ring-focus focus-visible:ring-ring/50">
      {text}
    </p>
  );
}

function ToolHead({ tool, tag }: { tool: McpToolDefinition; tag?: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 font-mono text-sm font-medium wrap-anywhere">{tool.name}</span>
      {tool.title ? <span className="min-w-0 text-meta text-muted-foreground wrap-anywhere">{tool.title}</span> : null}
      {tag ? <span className="rounded-sm bg-surface-raised px-1.5 text-meta text-foreground">{tag}</span> : null}
      <Hints words={hintWords(tool.annotations)} />
    </div>
  );
}

function Schemas({ tool }: { tool: McpToolDefinition }) {
  return (
    <>
      <SyntaxHighlighter standalone language="json" code={JSON.stringify(tool.inputSchema, null, 2)} />
      {tool.outputSchema ? <SyntaxHighlighter standalone language="json" code={JSON.stringify(tool.outputSchema, null, 2)} /> : null}
    </>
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
      {counts.length > 0 ? <p className="num text-meta text-muted-foreground">{counts.join(" · ")}</p> : null}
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
              <span className="rounded-sm bg-surface-raised px-1.5 text-meta text-foreground">Removed</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex justify-end">
        <BusyButton variant="default" busy={action === "approving"} busyText="Approving" onClick={() => void store.approve(server.id)}>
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
                  variant="pill"
                  size="sm"
                  value={mode}
                  // Radix sends "" when the chosen item is pressed again.
                  onValueChange={(value) => { if (value) void store.setMode(server.id, tool.name, value as McpToolMode); }}
                  aria-label={`${tool.name} permission`}
                  aria-describedby={sentenceId}
                  aria-busy={saving.has(tool.name) || undefined}
                  className="w-full shrink-0 rounded-full border bg-surface-sunken p-0.5 sm:w-fit"
                >
                  {MCP_TOOL_MODES.map((option) => (
                    <ToggleGroupItem key={option} value={option} className="flex-1 px-3 sm:flex-initial pointer-coarse:h-11 pointer-coarse:min-w-11">
                      {MODE_LABELS[option]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              <Description text={tool.description} />
              <details className="group/schema min-w-0">
                <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-md text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:ring-focus focus-visible:ring-ring/50 max-sm:min-h-touch">
                  <CaretRightIcon weight="regular" className="size-3 transition-transform duration-200 ease-orbit group-open/schema:rotate-90" />
                  Schema
                </summary>
                <div className="mt-1.5 flex min-w-0 flex-col gap-1.5">
                  <Schemas tool={tool} />
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
