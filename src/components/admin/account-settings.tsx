"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { z } from "zod";
import { useCopy } from "@/components/chat/use-copy";
import { Alert } from "@/components/page/failure";
import { Row, RowControls, RowShell, RowText } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { SaveNotice } from "@/components/settings/save-notice";
import { useSettingsSave } from "@/components/settings/use-settings-save";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { PublicInstanceSettings } from "@/lib/instance-settings";
import { requestJson, useLatestRequest, useLoaded, type Loaded, type RequestFailure } from "@/lib/request-json";
import { idleSubmit, submitTransition } from "@/lib/submit-state";
import { neighbourId } from "./neighbour";

const modeBody = z.object({
  hostingMode: z.enum(["personal", "team", "community"]),
  signupMode: z.enum(["invite", "open"]),
});
const invite = z.object({ id: z.string(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime() });
const inviteList = z.object({ invites: z.array(invite) });
const inviteCreated = invite.extend({ link: z.url() });
const account = z.object({ id: z.string(), email: z.string(), name: z.string(), role: z.enum(["admin", "member"]), createdAt: z.iso.datetime() });
const accountList = z.object({ users: z.array(account) });
const deleted = z.object({ ok: z.literal(true) });
const hosted = z.enum(["team", "community"]);
const switchCopy = {
  team: { title: "Switch to Team?", body: "Members will use your connections." },
  community: { title: "Switch to Community?", body: "Members will need their own connections." },
};

type InviteList = z.infer<typeof inviteList>;
type AccountList = z.infer<typeof accountList>;
type List<T> = { state: Loaded<T>; load: () => void; replace: (next: Loaded<T>) => void };

const invitesUrl = "/api/admin/invites";
const usersUrl = "/api/admin/users";
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const expiryDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function requestError(failure: RequestFailure, fallback: string) {
  return (failure.kind === "http" && failure.error) || fallback;
}

function useList<T>(url: string, parse: z.ZodType<T>): List<T> {
  const [state, loadFrom, , replace] = useLoaded<T>({ status: "pending" });
  const load = useCallback(() => loadFrom(url, {}, parse), [loadFrom, url, parse]);
  return { state, load, replace };
}

export function useAdminLists(hostingMode: z.infer<typeof modeBody>["hostingMode"]) {
  const users = useList(usersUrl, accountList);
  const invites = useList(invitesUrl, inviteList);
  const loadUsers = users.load;
  const loadInvites = invites.load;

  useEffect(() => loadUsers(), [loadUsers]);
  useEffect(() => {
    if (hostingMode !== "personal") loadInvites();
  }, [hostingMode, loadInvites]);

  return { users, invites };
}

// Keeps keyboard focus in the list after the row that held it is removed.
function useRestoredFocus() {
  const targets = useRef(new Map<string, HTMLElement>());
  const wanted = useRef<string | null>(null);

  useEffect(() => {
    if (wanted.current === null) return;
    targets.current.get(wanted.current)?.focus();
    wanted.current = null;
  });

  return {
    register: (key: string) => (element: HTMLElement | null) => {
      if (element) targets.current.set(key, element);
      else targets.current.delete(key);
    },
    request: (key: string) => { wanted.current = key; },
  };
}

export function HostingSettings({
  mode,
  users,
  invites,
  onSaved,
}: {
  mode: Pick<PublicInstanceSettings, "hostingMode" | "signupMode">;
  users: Loaded<AccountList>;
  invites: Loaded<InviteList>;
  onSaved: (mode: z.infer<typeof modeBody>) => void;
}) {
  const submit = useSettingsSave("/api/admin/settings", "PUT", modeBody);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<z.infer<typeof hosted>>("team");
  const trigger = useRef<HTMLButtonElement>(null);
  const hasMembers = users.status !== "done" || users.data.users.length > 1;
  const pendingInvites = invites.status === "done" && invites.data.invites.length > 0;
  const copy = switchCopy[target];

  function chooseHosting(value: string) {
    const to = hosted.safeParse(value);
    const from = hosted.safeParse(mode.hostingMode);
    if (hasMembers && to.success && from.success && to.data !== from.data) {
      setTarget(to.data);
      setOpen(true);
      return;
    }
    submit.save({ hostingMode: value }, onSaved);
  }

  function changeOpen(next: boolean) {
    if (submit.pending) return;
    if (!next) submit.edit();
    setOpen(next);
  }

  function confirm() {
    submit.save({ hostingMode: target }, (saved) => {
      onSaved(saved);
      setOpen(false);
    });
  }

  return (
    <>
      <Section heading="Hosting" headingId="hosting-heading">
        <Row id="hosting-mode" label="Hosting mode" labelledControl={false}>
          {!open && (submit.state.status === "succeeded" || submit.state.status === "failed") ? <SaveNotice state={submit.state} /> : null}
          <Select value={mode.hostingMode} disabled={submit.pending} onValueChange={chooseHosting}>
            <SelectTrigger ref={trigger} aria-labelledby="hosting-mode-label" className="w-52 max-w-full"><SelectValue /></SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="personal" className="pointer-coarse:min-h-touch">Personal</SelectItem>
              <SelectItem value="team" className="pointer-coarse:min-h-touch">Team</SelectItem>
              <SelectItem value="community" className="pointer-coarse:min-h-touch">Community</SelectItem>
            </SelectContent>
          </Select>
        </Row>
      </Section>
      {mode.hostingMode === "community" ? (
        <Section heading="Signup" headingId="signup-heading">
          <Row id="signup-mode" label="Signup mode" labelledControl={false}>
            <Select value={mode.signupMode} disabled={submit.pending} onValueChange={(signupMode) => submit.save({ signupMode }, onSaved)}>
              <SelectTrigger aria-labelledby="signup-mode-label" className="w-52 max-w-full"><SelectValue /></SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="invite" className="pointer-coarse:min-h-touch">Invite only</SelectItem>
                <SelectItem value="open" className="pointer-coarse:min-h-touch">Open</SelectItem>
              </SelectContent>
            </Select>
          </Row>
        </Section>
      ) : null}
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          variant="calm"
          onEscapeKeyDown={(event) => { if (submit.pending) event.preventDefault(); }}
          onInteractOutside={(event) => { if (submit.pending) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>
              {copy.body}
              {pendingInvites ? <> Pending invites will be revoked.</> : null}
            </DialogDescription>
          </DialogHeader>
          {submit.state.status === "failed" ? <SaveNotice state={submit.state} /> : null}
          <DialogFooter>
            <Button data-autofocus className="pointer-coarse:min-h-touch" disabled={submit.pending} onClick={() => changeOpen(false)}>Cancel</Button>
            <Button className="pointer-coarse:min-h-touch" disabled={submit.pending} onClick={confirm}>Switch</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function InviteSettings({ invites: { state: list, load, replace } }: { invites: List<InviteList> }) {
  const focus = useRestoredFocus();
  const [newLink, setNewLink] = useState<{ id: string; link: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const changing = useRef(false);
  const latest = useLatestRequest();

  function start() {
    if (changing.current) return false;
    changing.current = true;
    setPending(true);
    setError("");
    return true;
  }

  function finish() {
    changing.current = false;
    setPending(false);
  }

  function create() {
    if (list.status !== "done" || !start()) return;
    void requestJson(invitesUrl, { method: "POST", signal: latest() }, {
      parse: inviteCreated,
      onOk: ({ link, ...created }) => {
        replace({ status: "done", data: { invites: [created, ...list.data.invites] } });
        setNewLink({ id: created.id, link });
        finish();
      },
      onFailed: (failure) => {
        setError(requestError(failure, "Could not create invite."));
        finish();
      },
    });
  }

  function revoke(id: string) {
    if (list.status !== "done" || !start()) return;
    void requestJson(`${invitesUrl}/${encodeURIComponent(id)}`, { method: "DELETE", signal: latest() }, {
      parse: deleted,
      onOk: () => {
        focus.request(neighbourId(list.data.invites.map((item) => item.id), id) ?? "create");
        replace({ status: "done", data: { invites: list.data.invites.filter((item) => item.id !== id) } });
        setNewLink((current) => current?.id === id ? null : current);
        finish();
      },
      onFailed: (failure) => {
        setError(requestError(failure, "Could not revoke invite."));
        finish();
      },
    });
  }

  return (
    <Section
      heading="Invites"
      headingId="invites-heading"
      busy={list.status === "pending" || pending}
      action={
        <Button ref={focus.register("create")} disabled={pending || list.status !== "done"} onClick={create}>
          Create invite
        </Button>
      }
    >
      {newLink ? <InviteLink key={newLink.id} link={newLink.link} /> : null}
      {list.status === "pending" ? <Skeleton aria-label="Loading invites" role="status" className="my-4 h-4 w-32" /> : null}
      {list.status === "failed" ? <Alert text={requestError(list.failure, "Could not load invites.")} onRetry={load} className="mt-0" /> : null}
      {list.status === "done" && list.data.invites.length === 0 ? <p className="py-3 text-sm text-muted-foreground">No pending invites</p> : null}
      {list.status === "done" && list.data.invites.length > 0 ? (
        <ul>
          {list.data.invites.map(({ id, expiresAt }) => (
            <RowShell as="li" key={id}>
              <RowText title={<>Expires <time dateTime={expiresAt}>{expiryDate.format(new Date(expiresAt))}</time></>} />
              <RowControls>
                <Button ref={focus.register(id)} variant="destructive" size="xs" className="pointer-coarse:min-h-touch" disabled={pending} onClick={() => revoke(id)}>
                  Revoke
                </Button>
              </RowControls>
            </RowShell>
          ))}
        </ul>
      ) : null}
      {error ? <Alert text={error} /> : null}
    </Section>
  );
}

function InviteLink({ link }: { link: string }) {
  const { copied, failed, copy } = useCopy();
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => field.current?.focus(), []);

  return (
    <div>
      <RowShell className="flex-nowrap">
        <Input ref={field} aria-label="Invite link" data-evidence-redact readOnly value={link} className="min-w-0 flex-1 font-mono" onFocus={(event) => event.target.select()} />
        <Button className="shrink-0" onClick={() => copy(link)}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </RowShell>
      {copied ? <span role="status" className="sr-only">Link copied</span> : null}
      {failed ? <Alert text="Could not copy link." className="mt-0" /> : null}
    </div>
  );
}

export function UserSettings({ users: { state: list, load, replace } }: { users: List<AccountList> }) {
  const focus = useRestoredFocus();

  function removed(id: string) {
    if (list.status !== "done") return;
    const members = list.data.users.filter((account) => account.role === "member").map((account) => account.id);
    focus.request(neighbourId(members, id) ?? "heading");
    replace({ status: "done", data: { users: list.data.users.filter((account) => account.id !== id) } });
  }

  return (
    <Section heading="Users" headingId="users-heading" headingRef={focus.register("heading")} headingTabIndex={-1} busy={list.status === "pending"}>
      {list.status === "pending" ? <Skeleton aria-label="Loading users" role="status" className="my-4 h-4 w-32" /> : null}
      {list.status === "failed" ? <Alert text={requestError(list.failure, "Could not load users.")} onRetry={load} className="mt-0" /> : null}
      {list.status === "done" ? (
        <ul>
          {list.data.users.map(({ id, email, role, createdAt }) => (
            <RowShell as="li" note key={id}>
              <RowText
                title={<span title={email}>{email}</span>}
                note={<time dateTime={createdAt} aria-label="Account created">{date.format(new Date(createdAt))}</time>}
              />
              <RowControls>
                {role === "admin" ? <span className="text-meta text-muted-foreground">Admin</span> : (
                  <RemoveUser id={id} email={email} buttonRef={focus.register(id)} onRemoved={() => removed(id)} />
                )}
              </RowControls>
            </RowShell>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function RemoveUser({ id, email, buttonRef, onRemoved }: { id: string; email: string; buttonRef: (element: HTMLElement | null) => void; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const [state, dispatch] = useReducer(submitTransition, idleSubmit);
  const removing = useRef(false);
  const latest = useLatestRequest();
  const pending = state.status === "pending";

  function changeOpen(next: boolean) {
    if (removing.current) return;
    dispatch({ type: "edit" });
    setOpen(next);
  }

  function remove() {
    if (removing.current) return;
    removing.current = true;
    dispatch({ type: "submit" });
    void requestJson(`${usersUrl}/${encodeURIComponent(id)}`, { method: "DELETE", signal: latest() }, {
      parse: deleted,
      onOk: () => {
        removing.current = false;
        setOpen(false);
        onRemoved();
      },
      onFailed: (failure) => {
        removing.current = false;
        dispatch({ type: "fail", error: requestError(failure, "Could not remove account.") });
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button ref={buttonRef} variant="destructive" size="xs" aria-label={`Remove ${email}`} className="shrink-0 pointer-coarse:min-h-touch">Remove</Button>
      </DialogTrigger>
      <DialogContent
        variant="calm"
        onEscapeKeyDown={(event) => { if (removing.current) event.preventDefault(); }}
        onInteractOutside={(event) => { if (removing.current) event.preventDefault(); }}
      >
        <DialogHeader>
          <DialogTitle>Remove account</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            <span className="block font-medium text-foreground">{email}</span>
            This deletes the account and its data.
          </DialogDescription>
        </DialogHeader>
        <SaveNotice state={state} />
        <DialogFooter>
          <Button data-autofocus className="pointer-coarse:min-h-touch" disabled={pending} onClick={() => changeOpen(false)}>Cancel</Button>
          <Button variant="destructive" className="pointer-coarse:min-h-touch" disabled={pending} onClick={remove}>Remove</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
