"use client";

import { useId, useReducer, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon, PlusIcon } from "@phosphor-icons/react";
import { z } from "zod";
import { Alert } from "@/components/page/failure";
import { RowControls, RowShell, RowText } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Status } from "@/components/page/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ConnectionKind, PublicConnection } from "@/lib/connections";
import { publicConnectionBody } from "@/lib/model-picker";
import { requestJson, useLatestRequest, type RequestFailure } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { useShown } from "@/components/use-shown";

export const KIND_LABELS: Record<ConnectionKind, string> = {
  "openai-compatible": "OpenAI-compatible",
  anthropic: "Anthropic",
};

const KINDS = Object.keys(KIND_LABELS) as ConnectionKind[];
const deletedBody = z.object({ ok: z.literal(true) });

function hostOf(baseUrl: string) {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function failureText(failure: RequestFailure) {
  return (failure.kind === "http" && failure.error) || "Could not save.";
}

// `n` counts the openings, so a dialog that opens again starts from a fresh form.
type Open = { kind: "closed" } | { kind: "add"; n: number } | { kind: "edit"; n: number; connection: PublicConnection } | { kind: "delete"; n: number; connection: PublicConnection };
type Shown = Exclude<Open, { kind: "closed" }>;

export function ConnectionSettings({
  connections,
  onAdded,
  onUpdated,
  onDeleted,
}: {
  connections: PublicConnection[];
  onAdded: (connection: PublicConnection) => void;
  onUpdated: (connection: PublicConnection) => void;
  onDeleted: (id: string) => void;
}) {
  const [open, setOpen] = useState<Open>({ kind: "closed" });
  const openings = useRef(0);
  const show = (next: DistributiveOmit<Shown, "n">) => setOpen({ ...next, n: ++openings.current } as Shown);
  const close = () => setOpen({ kind: "closed" });
  // The dialog's content stays mounted while it plays its exit: `open` alone drives the Dialog.
  const shown = useShown<Shown>(open.kind === "closed" ? null : open);
  return (
    <Section id="connections" heading="Connections" headingId="connections-heading">
      <ul>
        {connections.map((connection) => (
          <RowShell as="li" note key={connection.id} data-connection-row={connection.id}>
            <RowText
              title={connection.label}
              note={`${KIND_LABELS[connection.kind]}${connection.kind === "openai-compatible" && connection.baseUrl ? ` · ${hostOf(connection.baseUrl)}` : ""}`}
            />
            <RowControls>
              {connection.keyReadable ? null : <Status tone="unreachable">Key unreadable</Status>}
              <Button variant="ghost" size="xs" aria-label={`Edit ${connection.label}`} onClick={() => show({ kind: "edit", connection })}>
                Edit
              </Button>
              <Button variant="ghost" size="xs" aria-label={`Delete ${connection.label}`} onClick={() => show({ kind: "delete", connection })}>
                Delete
              </Button>
            </RowControls>
          </RowShell>
        ))}
      </ul>
      <RowShell className="justify-start">
        <Button onClick={() => show({ kind: "add" })}>
          <PlusIcon weight="regular" />
          Add
        </Button>
      </RowShell>
      <Dialog open={open.kind !== "closed"} onOpenChange={(next) => (next ? undefined : close())}>
        {shown?.kind === "add" || shown?.kind === "edit" ? (
          <ConnectionForm
            key={`${shown.kind}-${shown.n}`}
            editing={shown.kind === "edit" ? shown.connection : undefined}
            onCancel={close}
            onSaved={(connection) => {
              close();
              if (shown.kind === "edit") onUpdated(connection);
              else onAdded(connection);
            }}
          />
        ) : shown?.kind === "delete" ? (
          <DeleteConnection
            key={shown.n}
            connection={shown.connection}
            onCancel={close}
            onDeleted={() => {
              close();
              onDeleted(shown.connection.id);
            }}
          />
        ) : null}
      </Dialog>
    </Section>
  );
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

function ConnectionDialog({ pending, ...props }: React.ComponentProps<typeof DialogContent> & { pending: boolean }) {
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

function DeleteConnection({ connection, onCancel, onDeleted }: { connection: PublicConnection; onCancel: () => void; onDeleted: () => void }) {
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const latest = useLatestRequest();
  const pending = state.status === "pending";
  function remove() {
    if (pending) return;
    dispatch({ type: "submit" });
    void requestJson(`/api/connections/${encodeURIComponent(connection.id)}`, { method: "DELETE", signal: latest() }, {
      parse: deletedBody,
      onOk: () => {
        dispatch({ type: "succeed" });
        onDeleted();
      },
      onFailed: (failure) => dispatch({ type: "fail", error: (failure.kind === "http" && failure.error) || "Could not delete." }),
    });
  }
  return (
    <ConnectionDialog pending={pending} variant="calm">
      <DialogHeader>
        <DialogTitle className="leading-snug break-words">Delete {connection.label}?</DialogTitle>
      </DialogHeader>
      {state.status === "failed" ? <Alert text={state.error} className="mt-0" /> : null}
      <DialogFooter>
        <Button data-autofocus onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button variant="destructive" disabled={pending} onClick={remove}>
          Delete
        </Button>
      </DialogFooter>
    </ConnectionDialog>
  );
}

/**
 * Adds a connection (kind first, then its fields) or edits one. A blank key on edit keeps the saved key. `firstRun`
 * gives the first run's own layout: the kinds as rows, Back above the fields, and the name behind "Add a name". The
 * Settings dialog keeps its two kind buttons, its Name field first and Back in the footer.
 */
export function ConnectionForm({
  editing,
  onSaved,
  onCancel,
  firstRun = false,
}: {
  editing?: PublicConnection;
  onSaved: (connection: PublicConnection) => void;
  onCancel?: () => void;
  firstRun?: boolean;
}) {
  const ids = useId();
  const [kind, setKind] = useState<ConnectionKind | null>(editing?.kind ?? null);
  const [choosingKind, setChoosingKind] = useState(!editing);
  const [label, setLabel] = useState(editing?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(editing?.kind === "openai-compatible" ? editing.baseUrl : "");
  const [apiKey, setApiKey] = useState("");
  const [naming, setNaming] = useState(!firstRun);
  const nameField = useRef<HTMLInputElement>(null);
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const latest = useLatestRequest();
  const pending = state.status === "pending";

  function inDialog(content: React.ReactNode) {
    if (!onCancel) return content;
    return (
      <ConnectionDialog pending={pending}>
        <DialogHeader>
          <DialogTitle>{editing ? "Edit connection" : "Add connection"}</DialogTitle>
        </DialogHeader>
        {content}
      </ConnectionDialog>
    );
  }

  function choose(option: ConnectionKind) {
    if (option !== kind) {
      setLabel(option === "anthropic" ? KIND_LABELS.anthropic : "");
      setBaseUrl("");
      setApiKey("");
      // A name asked for under the other kind is not this kind's.
      setNaming(!firstRun);
    }
    setKind(option);
    setChoosingKind(false);
  }

  if (choosingKind || !kind) {
    return inDialog(
      <div className="flex flex-col gap-4">
        <div role="group" aria-label="Kind" className={firstRun ? "flex flex-col" : "grid gap-2 sm:grid-cols-2"}>
          {KINDS.map((option) =>
            firstRun ? (
              <button
                key={option}
                type="button"
                data-set-row=""
                data-hover=""
                data-connection-kind={option}
                data-autofocus={option === KINDS[0] || undefined}
                onClick={() => choose(option)}
                className="w-full cursor-pointer flex-nowrap text-left text-sm text-foreground focus-visible:-outline-offset-2 active:bg-fill-press"
              >
                <span className="min-w-0 wrap-anywhere">{KIND_LABELS[option]}</span>
                <CaretRightIcon aria-hidden className="size-3 shrink-0 text-tertiary" />
              </button>
            ) : (
              <Button
                key={option}
                type="button"
                variant="outline"
                data-connection-kind={option}
                data-autofocus={option === KINDS[0] || undefined}
                onClick={() => choose(option)}
                className="h-10 justify-start px-4"
              >
                {KIND_LABELS[option]}
              </Button>
            ),
          )}
        </div>
        {onCancel ? (
          <div className="flex justify-end">
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  function body() {
    const named = label.trim();
    if (!editing) {
      const fallback = kind === "openai-compatible" ? hostOf(baseUrl.trim()) : KIND_LABELS.anthropic;
      const fields = { label: named || fallback, apiKey: apiKey.trim() };
      return kind === "openai-compatible" ? { kind, ...fields, baseUrl: baseUrl.trim() } : { kind, ...fields };
    }
    return {
      label: named && named !== editing.label ? named : undefined,
      baseUrl: editing.kind === "openai-compatible" && baseUrl.trim() !== editing.baseUrl ? baseUrl.trim() : undefined,
      apiKey: apiKey.trim() || undefined,
    };
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    dispatch({ type: "submit" });
    const url = editing ? `/api/connections/${encodeURIComponent(editing.id)}` : "/api/connections";
    void requestJson(url, {
      method: editing ? "PATCH" : "POST",
      signal: latest(),
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body()),
    }, {
      parse: publicConnectionBody,
      onOk: (connection) => {
        dispatch({ type: "succeed" });
        onSaved(connection);
      },
      onFailed: (failure) => dispatch({ type: "fail", error: failureText(failure) }),
    });
  }

  const edit = () => dispatch({ type: "edit" });

  const nameRow = (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${ids}-label`}>
        Name
      </Label>
      <Input
        ref={nameField}
        data-autofocus={firstRun ? undefined : ""}
        id={`${ids}-label`}
        value={label}
        maxLength={100}
        autoComplete="off"
        onChange={(event) => { edit(); setLabel(event.target.value); }}
      />
    </div>
  );

  return inDialog(
    <form onSubmit={submit} data-connection-form={kind} className="flex flex-col gap-4">
      {firstRun ? (
        <div className="flex min-w-0 items-center gap-2">
          <Button type="button" variant="ghost" size="xs" disabled={pending} onClick={() => { edit(); setChoosingKind(true); }} className="-ml-2">
            <CaretLeftIcon aria-hidden />
            Back
          </Button>
          <span className="min-w-0 text-sm text-muted-foreground">{KIND_LABELS[kind]}</span>
        </div>
      ) : null}
      {firstRun ? null : nameRow}
      {kind === "openai-compatible" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-base-url`}>
            Server address
          </Label>
          <Input
            data-autofocus={firstRun ? "" : undefined}
            id={`${ids}-base-url`}
            type="url"
            inputMode="url"
            required
            value={baseUrl}
            maxLength={2048}
            autoComplete="off"
            onChange={(event) => { edit(); setBaseUrl(event.target.value); }}
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-api-key`}>
          API key
        </Label>
        <Input
          data-autofocus={firstRun && kind === "anthropic" ? "" : undefined}
          id={`${ids}-api-key`}
          type="password"
          required={!editing}
          value={apiKey}
          maxLength={4096}
          placeholder={editing ? "Key set" : ""}
          autoComplete="off"
          onChange={(event) => { edit(); setApiKey(event.target.value); }}
        />
      </div>
      {firstRun ? (
        naming ? nameRow : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="-ml-2 self-start"
            onClick={() => {
              setNaming(true);
              requestAnimationFrame(() => nameField.current?.focus());
            }}
          >
            Add a name
          </Button>
        )
      ) : null}
      <div className="flex flex-col gap-3">
        {state.status === "failed" ? <Alert text={state.error} className="mt-0" /> : null}
        <div className="flex items-center justify-end gap-2">
          {!firstRun && !editing ? (
            <Button type="button" variant="ghost" className="mr-auto" disabled={pending} onClick={() => { edit(); setChoosingKind(true); }}>
              Back
            </Button>
          ) : null}
          {onCancel ? (
            <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
              Cancel
            </Button>
          ) : null}
          <Button type="submit" disabled={pending}>
            {editing ? "Save" : "Add"}
          </Button>
        </div>
      </div>
    </form>
  );
}
