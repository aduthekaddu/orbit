"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/page/failure";
import { Row } from "@/components/page/row";
import { Section } from "@/components/page/section";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  appearanceSchema,
  applyAppearance,
  nextPatch,
  reduceSaveQueue,
  saveQueue,
  shownAppearance,
  type Appearance,
  type SaveQueue,
  type SaveQueueEvent,
} from "@/lib/appearance";
import { requestJson } from "@/lib/request-json";
import { cn } from "@/lib/utils";

type Option<K extends keyof Appearance> = { value: Appearance[K]; label: string; content?: React.ReactNode };

const THEME_OPTIONS: Option<"theme">[] = [
  { value: "dark", label: "Dark" },
  { value: "dim", label: "Dim" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

const TEXT_SIZE_OPTIONS: Option<"textSize">[] = [
  { value: "sm", label: "Small", content: <span className="text-[15px]">Aa</span> },
  { value: "md", label: "Medium", content: <span className="text-[16px]">Aa</span> },
  { value: "lg", label: "Large", content: <span className="text-[18px]">Aa</span> },
  { value: "xl", label: "Extra large", content: <span className="text-[20px]">Aa</span> },
];

const REPLY_FONT_OPTIONS: Option<"replyFont">[] = [
  { value: "sans", label: "Sans", content: <span className="font-sans">Sans</span> },
  { value: "serif", label: "Serif", content: <span className="font-(family-name:--font-newsreader) text-[1.0625em]">Serif</span> },
];

const CHAT_WIDTH_OPTIONS: Option<"chatWidth">[] = [
  { value: "normal", label: "Normal" },
  { value: "wide", label: "Wide" },
];

const swatch = (color: string, name: string) => (
  <>
    <span aria-hidden className={cn("size-3 shrink-0 rounded-full shadow-[inset_0_0_0_1px_var(--line)]", color)} />
    {name}
  </>
);

const ACCENT_OPTIONS: Option<"accent">[] = [
  { value: "pear", label: "Pear", content: swatch("bg-(--accent-preset-pear)", "Pear") },
  { value: "cobalt", label: "Cobalt", content: swatch("bg-(--accent-preset-cobalt)", "Cobalt") },
  { value: "ink", label: "Ink", content: swatch("bg-(--accent-preset-ink)", "Ink") },
];

export function AppearanceSettings({ initial }: { initial: Appearance }) {
  const router = useRouter();
  const [queue, setQueue] = useState(() => saveQueue(initial));
  const current = useRef<SaveQueue>(queue);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A refresh after an unclear failure can show that the save landed after all.
  const { theme, textSize, replyFont, chatWidth, accent } = initial;
  useEffect(() => {
    dispatch({ type: "synced", appearance: { theme, textSize, replyFont, chatWidth, accent } });
  }, [theme, textSize, replyFont, chatWidth, accent]);

  function dispatch(event: SaveQueueEvent) {
    current.current = reduceSaveQueue(current.current, event);
    if (mounted.current) {
      setQueue(current.current);
      applyAppearance(shownAppearance(current.current));
    }
    return current.current;
  }

  function flush() {
    const patch = nextPatch(current.current);
    if (!patch) return;
    dispatch({ type: "send" });
    void requestJson(
      "/api/preferences",
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) },
      {
        parse: appearanceSchema,
        onOk: (appearance) => {
          if (nextPatch(dispatch({ type: "saved", appearance }))) flush();
          else router.refresh();
        },
        onFailed: (failure) => {
          if (nextPatch(dispatch({ type: "failed", error: (failure.kind === "http" && failure.error) || "Could not save" }))) flush();
          else router.refresh();
        },
      },
    );
  }

  function select<K extends keyof Appearance>(key: K, value: string) {
    // Radix's single ToggleGroup sends "" when the chosen item is clicked again.
    if (!value) return;
    dispatch({ type: "select", patch: { [key]: value } as Partial<Appearance> });
    flush();
  }

  const shown = shownAppearance(queue);

  return (
    <Section id="appearance" heading="Appearance" headingId="appearance-heading">
      <Choice id="theme" label="Theme" value={shown.theme} options={THEME_OPTIONS} onChange={(value) => select("theme", value)} />
      <Choice id="accent" label="Accent" value={shown.accent} options={ACCENT_OPTIONS} onChange={(value) => select("accent", value)} />
      <Choice id="textSize" label="Text size" value={shown.textSize} options={TEXT_SIZE_OPTIONS} onChange={(value) => select("textSize", value)} />
      <Choice
        id="replyFont"
        label="Reply font"
        value={shown.replyFont}
        options={REPLY_FONT_OPTIONS}
        onChange={(value) => select("replyFont", value)}
        note={<span aria-hidden className="font-reply text-prose text-muted-foreground">At 7%, 10,000 dollars grows to 76,123 in 30 years.</span>}
      />
      <Choice
        id="chatWidth"
        label="Chat width"
        value={shown.chatWidth}
        options={CHAT_WIDTH_OPTIONS}
        onChange={(value) => select("chatWidth", value)}
        className="max-md:hidden"
      />
      {queue.error ? <Alert text={queue.error} /> : null}
    </Section>
  );
}

function Choice<K extends keyof Appearance>({
  id,
  label,
  value,
  options,
  onChange,
  className,
  note,
}: {
  id: string;
  label: string;
  value: Appearance[K];
  options: Option<K>[];
  onChange: (value: string) => void;
  className?: string;
  note?: React.ReactNode;
}) {
  return (
    <Row id={id} label={label} note={note} labelledControl={false} layout="segmented" className={className}>
      <ToggleGroup
        type="single"
        value={value}
        onValueChange={onChange}
        aria-labelledby={`${id}-label`}
        className="auto-cols-[minmax(4.25rem,1fr)] @max-[21.25rem]/page:w-full @max-[21.25rem]/page:auto-cols-[minmax(0,1fr)]"
      >
        {options.map((option) => (
          <ToggleGroupItem key={option.value} value={option.value} aria-label={option.label}>
            {option.content ?? option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Row>
  );
}
