"use client";

import { useRef, useState } from "react";
import { z } from "zod";
import { Alert } from "@/components/page/failure";
import { ActionsRow, Row } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Status } from "@/components/page/status";
import { SaveNotice } from "@/components/settings/save-notice";
import { useSettingsSave } from "@/components/settings/use-settings-save";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { PublicInstanceSettings } from "@/lib/instance-settings";
import { appliedSave, type SettingsSnapshot } from "@/lib/settings-form";
import { HostingSettings, InviteSettings, UserSettings, useAdminLists } from "./account-settings";

const url = "/api/admin/settings";
const searchBody = z.object({ searxngUrl: z.string(), tavilyKeySet: z.boolean(), tavilyKeyReadable: z.boolean() });
const sandboxBody = z.object({ sandbox: z.boolean() });
const dreamBody = z.object({ dreamHour: z.number().int().min(0).max(23) });
const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);

export function AdminForm({ initial }: { initial: PublicInstanceSettings }) {
  const [mode, setMode] = useState({ hostingMode: initial.hostingMode, signupMode: initial.signupMode });
  const { users, invites } = useAdminLists(mode.hostingMode);

  return (
    <>
      <HostingSettings mode={mode} users={users.state} invites={invites.state} onSaved={setMode} />
      {mode.hostingMode === "personal" ? null : <InviteSettings key={mode.hostingMode} invites={invites} />}
      <UserSettings users={users} />
      <SearchSettings initial={initial} />
      <SandboxSettings available={initial.sandboxAvailable} initial={initial.sandbox} />
      <DreamSettings initial={initial.dreamHour} />
    </>
  );
}

function SearchSettings({ initial }: { initial: Pick<PublicInstanceSettings, "searxngUrl" | "tavilyKeySet" | "tavilyKeyReadable"> }) {
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState<SettingsSnapshot>({ url: initial.searxngUrl, secret: "" });
  const current = useRef(form);
  const submit = useSettingsSave(url, "PUT", searchBody);
  const keySet = saved.tavilyKeySet && form.secret !== null;
  const unreadable = keySet && !saved.tavilyKeyReadable;

  function setFields(fields: SettingsSnapshot) {
    current.current = fields;
    setForm(fields);
  }

  function edit(patch: Partial<SettingsSnapshot>) {
    submit.edit();
    setFields({ ...current.current, ...patch });
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    submit.save({
      searxngUrl: form.url.trim(),
      tavilyApiKey: form.secret === null ? null : form.secret || undefined,
    }, (body) => {
      const applied = appliedSave(form, current.current);
      setSaved(body);
      setFields({
        url: current.current.url === form.url ? body.searxngUrl : current.current.url,
        secret: applied.clearSecret ? "" : current.current.secret,
      });
      return applied.saved;
    });
  }

  return (
    <Section as="form" id="search" heading="Search" headingId="search-heading" onSubmit={onSubmit}>
      <Row id="searxngUrl" label="SearXNG URL" layout="wide">
        <Input id="searxngUrl" value={form.url} autoComplete="off" onChange={(event) => edit({ url: event.target.value })} />
      </Row>
      <Row id="tavilyApiKey" label="Tavily key" layout="wide" note={unreadable ? <Alert text="Key unreadable" className="mt-0" /> : undefined}>
        <Input id="tavilyApiKey" type="password" value={form.secret ?? ""} placeholder={keySet && !unreadable ? "Key set" : ""} autoComplete="off" onChange={(event) => edit({ secret: event.target.value })} />
        {keySet ? (
          <Button type="button" variant="ghost" size="xs" className="max-sm:min-h-touch" aria-label="Remove Tavily key" disabled={submit.pending} onClick={() => edit({ secret: null })}>
            Remove
          </Button>
        ) : null}
      </Row>
      <ActionsRow>
        <SaveNotice state={submit.state} />
        <Button type="submit" disabled={submit.pending}>Save</Button>
      </ActionsRow>
    </Section>
  );
}

function SandboxSettings({ available, initial }: { available: boolean; initial: boolean }) {
  const [enabled, setEnabled] = useState(initial);
  const submit = useSettingsSave(url, "PUT", sandboxBody);

  return (
    <Section id="sandbox" heading="Code sandbox" headingId="sandbox-heading">
      <Row id="sandbox-switch" label="Code sandbox" labelledControl={false}>
        <SaveNotice state={submit.state} />
        <Status data-sandbox-status={enabled ? "on" : "off"} tone={enabled ? "working" : "idle"}>{enabled ? "On" : "Off"}</Status>
        {available ? <Switch
          aria-labelledby="sandbox-switch-label"
          checked={enabled}
          disabled={submit.pending}
          className="relative before:absolute before:-inset-3"
          onCheckedChange={(checked) => submit.save({ sandbox: checked ? "on" : "off" }, (body) => setEnabled(body.sandbox))}
        /> : null}
      </Row>
    </Section>
  );
}

function DreamSettings({ initial }: { initial: number }) {
  const [hour, setHour] = useState(initial);
  const submit = useSettingsSave(url, "PUT", dreamBody);

  return (
    <Section heading="Dreaming" headingId="dream-heading">
      <Row id="dream-hour" label="Hour" labelledControl={false}>
        <SaveNotice state={submit.state} />
        <Select value={String(hour)} disabled={submit.pending} onValueChange={(value) => submit.save({ dreamHour: Number(value) }, (body) => setHour(body.dreamHour))}>
          <SelectTrigger aria-labelledby="dream-hour-label" className="w-52 max-w-full tabular-nums"><SelectValue /></SelectTrigger>
          <SelectContent align="end">
            {hours.map((label, index) => <SelectItem key={label} value={String(index)} className="tabular-nums max-sm:min-h-touch">{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </Row>
    </Section>
  );
}
