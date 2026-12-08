"use client";

import { useState } from "react";
import { z } from "zod";
import { Alert } from "@/components/page/failure";
import { Row } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { canTest, FixLink, StatusWord, TestButton, useToolTest } from "@/components/tools/tool-status";
import { Switch } from "@/components/ui/switch";
import type { MemoryPreference } from "@/lib/preferences";
import type { ToolView } from "@/lib/tools/status";
import { SaveNotice } from "./save-notice";
import { useSettingsSave } from "./use-settings-save";

const savedBody = z.object({ memory: z.enum(["on", "off"]) });

export function MemorySettings({ initial, tool }: { initial: MemoryPreference; tool: ToolView }) {
  const [memory, setMemory] = useState(initial);
  const submit = useSettingsSave("/api/preferences", "PATCH", savedBody);
  const { testing, error, test } = useToolTest(tool.id);
  const failing = tool.status.state === "failing" ? tool.status : null;

  return (
    <Section id="memory" heading="Memory" headingId="memory-heading">
      <Row id="memory-switch" label="Memory" labelledControl={false} busy={testing}>
        <SaveNotice state={submit.state} />
        <StatusWord status={tool.status} />
        {canTest(tool.status) ? <TestButton testing={testing} onClick={test} /> : null}
        <FixLink tool={tool} />
        <Switch
          aria-labelledby="memory-switch-label"
          checked={memory === "on"}
          disabled={submit.pending}
          className="relative before:absolute before:-inset-3"
          onCheckedChange={(checked) => submit.save({ memory: checked ? "on" : "off" }, (body) => setMemory(body.memory))}
        />
      </Row>
      {failing ? <Alert text={failing.error} /> : null}
      {error ? <Alert text={error} /> : null}
    </Section>
  );
}
