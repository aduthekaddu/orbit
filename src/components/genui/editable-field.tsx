"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from "react";

export type EditMode = "plaintext-only" | "true";

/** `plaintext-only` where the browser knows it; elsewhere an unknown value would leave the field not editable. */
export function pickEditMode(probe: () => boolean): EditMode {
  return probe() ? "plaintext-only" : "true";
}

function browserKnowsPlaintextOnly() {
  // The setter throws a SyntaxError for a value the browser does not know.
  try {
    const el = document.createElement("div");
    el.contentEditable = "plaintext-only";
    return el.contentEditable === "plaintext-only";
  } catch {
    return false;
  }
}

let detected: EditMode | undefined;
const detect = () => (detected ??= pickEditMode(browserKnowsPlaintextOnly));
const noSubscription = () => () => {};

/** The text of a field with its line breaks (`<br>` and block nodes) as the reader sees them. */
export function fieldText(el: HTMLElement) {
  return el.innerText;
}

/** Puts `text` at the caret, replacing the selection, as one text node. */
function insertPlain(el: HTMLElement, text: string) {
  const selection = el.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0 || !el.contains(selection.anchorNode)) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = el.ownerDocument.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * A text field the reader changes in place. The content is a React text child, so nothing typed is read as markup.
 * While the reader has not touched it, it follows `content`; once touched it keeps their text and stays mounted
 * (focus and caret stay). Where `plaintext-only` is missing, the field is `contentEditable="true"` and takes a paste
 * or a drop as `text/plain` only, and refuses formatting commands.
 */
export function EditableField({
  as: Tag,
  content,
  label,
  className,
  fieldRef,
  spellCheck,
  fieldProps,
}: {
  as: "div" | "pre";
  content: string;
  label: string;
  className: string;
  fieldRef: RefObject<HTMLElement | null>;
  spellCheck: boolean;
  fieldProps?: { "data-text-field": "" };
}) {
  const mode = useSyncExternalStore(noSubscription, detect, () => "plaintext-only" as const);
  const [first] = useState(content);
  const touched = useRef(false);
  useEffect(() => {
    const el = fieldRef.current;
    if (el && !touched.current && el.textContent !== content) el.textContent = content;
  }, [content, fieldRef]);
  const plain = mode === "plaintext-only";
  // The native event carries `inputType`; React's own beforeinput event, built from keypress and text input, does not.
  useEffect(() => {
    const el = fieldRef.current;
    if (!el || plain) return;
    const refuseFormat = (event: InputEvent) => {
      if (event.inputType.startsWith("format")) event.preventDefault();
    };
    el.addEventListener("beforeinput", refuseFormat);
    return () => el.removeEventListener("beforeinput", refuseFormat);
  }, [plain, fieldRef]);
  const props = {
    ref: fieldRef as RefObject<never>,
    role: "textbox",
    contentEditable: mode,
    "aria-label": label,
    "aria-multiline": true,
    spellCheck,
    suppressContentEditableWarning: true,
    className,
    onInput: () => { touched.current = true; },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Escape") event.currentTarget.blur();
    },
    ...(plain ? {} : {
      onPaste: (event: ClipboardEvent<HTMLElement>) => {
        event.preventDefault();
        insertPlain(event.currentTarget, event.clipboardData.getData("text/plain"));
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        insertPlain(event.currentTarget, event.dataTransfer.getData("text/plain"));
      },
    }),
    ...fieldProps,
  };
  return <Tag {...props}>{first}</Tag>;
}
