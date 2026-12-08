"use client";

import { useRef, useState } from "react";
import { z } from "zod";
import { Alert } from "@/components/page/failure";
import { ActionsRow, Row } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Status } from "@/components/page/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requestJson, useLatestRequest } from "@/lib/request-json";
import { appliedSave, type SettingsSnapshot } from "@/lib/settings-form";
import type { PublicUserGithub } from "@/lib/user-github";
import { SaveNotice } from "./save-notice";
import { useSettingsSave } from "./use-settings-save";

const savedBody = z.object({ githubTokenSet: z.boolean(), githubTokenReadable: z.boolean(), githubMcpUrl: z.string() });
const githubCheckBody = z.object({ ok: z.boolean(), login: z.string().optional(), error: z.string().optional() });
const GITHUB_UNAVAILABLE = "GitHub is unavailable.";

type GithubCheck =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "connected"; login: string }
  | { status: "failed"; error: string };

export function SettingsForm({ initial }: { initial: PublicUserGithub }) {
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState<SettingsSnapshot>({ url: initial.githubMcpUrl, secret: "" });
  const [check, setCheck] = useState<GithubCheck>({ status: "idle" });
  const current = useRef(form);
  const latestGithubCheck = useLatestRequest();
  const submit = useSettingsSave("/api/settings", "PUT", savedBody);
  const tokenSet = saved.githubTokenSet && form.secret !== null;
  const unreadable = tokenSet && !saved.githubTokenReadable;

  function setFields(fields: SettingsSnapshot) {
    current.current = fields;
    setForm(fields);
  }

  function edit(patch: Partial<SettingsSnapshot>) {
    if (check.status === "checking") latestGithubCheck();
    setCheck({ status: "idle" });
    submit.edit();
    setFields({ ...current.current, ...patch });
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    submit.save({
      githubMcpUrl: form.url.trim(),
      githubToken: form.secret === null ? null : form.secret || undefined,
    }, (body) => {
      const applied = appliedSave(form, current.current);
      setSaved(body);
      setFields({
        url: current.current.url === form.url ? body.githubMcpUrl : current.current.url,
        secret: applied.clearSecret ? "" : current.current.secret,
      });
      return applied.saved;
    });
  }

  function onCheckGithub() {
    setCheck({ status: "checking" });
    void requestJson(
      "/api/settings/github/check",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: latestGithubCheck(),
        body: JSON.stringify({ token: form.secret?.trim() || undefined, mcpUrl: form.url.trim() }),
      },
      {
        parse: githubCheckBody,
        onOk: (body) =>
          setCheck(body.ok && body.login ? { status: "connected", login: body.login } : { status: "failed", error: body.error || GITHUB_UNAVAILABLE }),
        onFailed: (failure) => setCheck({ status: "failed", error: (failure.kind === "http" && failure.error) || GITHUB_UNAVAILABLE }),
      },
    );
  }

  return (
    <Section as="form" id="github" heading="GitHub" headingId="github-heading" onSubmit={onSubmit}>
      <Row id="githubToken" label="Token" layout="wide" note={unreadable ? <Alert text="Token unreadable" className="mt-0" /> : undefined}>
        <Input id="githubToken" type="password" value={form.secret ?? ""} placeholder={tokenSet && !unreadable ? "Token set" : ""} autoComplete="off" onChange={(event) => edit({ secret: event.target.value })} />
        {tokenSet ? (
          <Button type="button" variant="ghost" size="xs" className="max-sm:min-h-touch" aria-label="Remove GitHub token" disabled={submit.pending} onClick={() => edit({ secret: null })}>
            Remove
          </Button>
        ) : null}
      </Row>
      <Row id="githubMcpUrl" label="MCP URL" layout="wide">
        <Input id="githubMcpUrl" value={form.url} autoComplete="off" onChange={(event) => edit({ url: event.target.value })} />
      </Row>
      <ActionsRow>
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-3">
          <Button type="button" disabled={submit.pending || form.secret === null || check.status === "checking"} onClick={onCheckGithub}>
            Check
          </Button>
          <GithubCheckStatus check={check} />
        </div>
        <SaveNotice state={submit.state} />
        <Button type="submit" disabled={submit.pending}>Save</Button>
      </ActionsRow>
    </Section>
  );
}

function GithubCheckStatus({ check }: { check: GithubCheck }) {
  if (check.status === "idle") return null;
  return (
    <Status
      data-github-status={check.status}
      role="status"
      tone={check.status === "connected" ? "working" : check.status === "failed" ? "unreachable" : "idle"}
      busy={check.status === "checking"}
      className="min-w-0 whitespace-normal text-meta wrap-anywhere"
    >
      {check.status === "checking" ? "Checking" : null}
      {check.status === "connected" ? <span className="min-w-0 wrap-anywhere">Connected <span className="text-foreground">{check.login}</span></span> : null}
      {check.status === "failed" ? <span className="min-w-0 wrap-anywhere text-destructive">{check.error}</span> : null}
    </Status>
  );
}
