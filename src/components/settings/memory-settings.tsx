"use client";

import { useState } from "react";
import { z } from "zod";
import { Row } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { Switch } from "@/components/ui/switch";
import type { MemoryPreference } from "@/lib/preferences";
import { SaveNotice } from "./save-notice";
import { useSettingsSave } from "./use-settings-save";

const savedBody = z.object({ memory: z.enum(["on", "off"]) });

export function MemorySettings({ initial }: { initial: MemoryPreference }) {
  const [memory, setMemory] = useState(initial);
  const submit = useSettingsSave("/api/preferences", "PATCH", savedBody);

  return (
    <Section id="memory" heading="Memory" headingId="memory-heading">
      <Row id="memory-switch" label="Memory" labelledControl={false}>
        <SaveNotice state={submit.state} />
        <Switch
          aria-labelledby="memory-switch-label"
          checked={memory === "on"}
          disabled={submit.pending}
          onCheckedChange={(checked) => submit.save({ memory: checked ? "on" : "off" }, (body) => setMemory(body.memory))}
        />
      </Row>
    </Section>
  );
}
