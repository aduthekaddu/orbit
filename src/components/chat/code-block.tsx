"use client";

import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import type { CodeHeaderProps, SyntaxHighlighterProps } from "@assistant-ui/react-markdown";
import { CheckIcon, CopyIcon, PencilSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { artifactKey, artifactKind, isArtifactLanguage } from "@/lib/artifacts/detect";
import { artifactTitle } from "@/lib/artifacts/title";
import { useArtifact } from "@/components/artifacts/use-artifact";
import { preloadArtifactPanel } from "@/components/artifacts/artifact-workspace";
import { codeBodyStart, replaceCode } from "@/lib/chat-parts";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { ArtifactCard } from "./artifact-card";
import { useCodeEdit } from "./code-edit-context";
import { EditorFooter } from "./editor-footer";
import { codeHeaderClass, HighlightedCode } from "./highlighted-code";
import { useCopy } from "./use-copy";
import { useReturnFocus } from "./use-return-focus";

// The prototype's quiet text button (base.css .text-btn): 28px, 12.5/16, 14px icons; 40px on touch.
const headerButton = cn(buttonVariants({ variant: "ghost", size: "xs" }), "pointer-coarse:h-10 max-[45rem]:h-10");
const headerIconButton = cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "rounded-sm [&_svg]:size-3.5 pointer-coarse:size-10 max-[45rem]:size-10");

type BlockNode = CodeHeaderProps["node"] | SyntaxHighlighterProps["node"];

function fenceOffset(node: BlockNode) {
  const value = node?.properties?.["data-code-fence"];
  return typeof value === "number" ? value : node?.position?.start?.offset;
}

function codeIndex(node: BlockNode) {
  const value = node?.properties?.["data-code-index"];
  return typeof value === "number" ? value : undefined;
}

/**
 * Where a fenced block sits in its message, and whether it is an artifact. Only assistant text parts
 * have a text ordinal, so a block inside Reasoning has no key and stays a plain code block (#137).
 */
function useCodeBlock(language: string | undefined, code: string, node: BlockNode) {
  const edit = useCodeEdit();
  const artifacts = useArtifact();
  const start = edit ? codeBodyStart(edit.text, fenceOffset(node), code) : -1;
  const active = Boolean(edit?.enabled) && edit?.active === start;
  const index = codeIndex(node);
  const sourceLanguage = typeof language === "string" && isArtifactLanguage(language) ? language : undefined;
  const kind = sourceLanguage && artifactKind(sourceLanguage);
  const key = edit && index !== undefined && edit.textOrdinal !== undefined ? artifactKey(edit.messageId, edit.textOrdinal, index) : null;
  const artifact = artifacts && sourceLanguage && kind && key ? { key, kind, language: sourceLanguage } : null;
  const wrapped = index !== undefined && Boolean(edit?.wrapped.has(index));
  return { edit, artifacts, start, active, index, artifact, wrapped };
}

export function CodeHeader({ language, code, node }: CodeHeaderProps) {
  const { copied, failed, copy } = useCopy();
  const { edit, artifacts, start, active, index, artifact, wrapped } = useCodeBlock(language, code, node);
  const editButton = useReturnFocus<HTMLButtonElement>(active);
  const register = artifacts?.register;
  const messageId = edit?.messageId;
  const key = artifact?.key;
  const kind = artifact?.kind;
  const sourceLanguage = artifact?.language;
  useEffect(() => {
    if (!register || !kind || !key || !sourceLanguage || !messageId) return;
    return register({ key, kind, code, language: sourceLanguage });
  }, [register, kind, key, code, sourceLanguage, messageId]);
  const derivedTitle = useMemo(() => (kind ? artifactTitle({ kind, code }) : ""), [kind, code]);

  if (artifacts && kind && key && !active) {
    const stored = artifacts.storedFor(key);
    // The server masks a saved title. Reading one from the code here can join a credential split by tags.
    const title = stored?.title ?? derivedTitle;
    return (
      <ArtifactCard
        openerKey={key}
        kind={kind}
        title={title}
        version={stored && stored.versions.length > 1 ? stored.number : undefined}
        streaming={Boolean(edit?.streaming)}
        onOpen={() => artifacts.open(key)}
        onPreload={preloadArtifactPanel}
        onEdit={edit?.enabled ? () => edit.setActive(start) : undefined}
        editRef={editButton}
      />
    );
  }

  return (
    <div className={codeHeaderClass}>
      <span className="code-lang">{language || "text"}</span>
      <span aria-live="polite" className="sr-only">{copied ? "Copied" : failed ? "Copy failed" : ""}</span>
      {active ? null : (
        <div className="flex items-center gap-0.5">
          {edit && index !== undefined ? (
            <button
              type="button"
              aria-pressed={wrapped}
              onClick={() => edit.toggleWrap(index)}
              className={cn(headerButton, "aria-pressed:bg-fill-selected aria-pressed:text-foreground aria-pressed:hover:not-disabled:bg-fill-selected")}
            >
              Wrap
            </button>
          ) : null}
          {edit?.enabled ? (
            <button ref={editButton} type="button" onClick={() => edit.setActive(start)} aria-label="Edit code" className={headerIconButton}>
              <PencilSimpleIcon weight="bold" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => copy(code)}
            aria-label={copied ? "Copied" : failed ? "Copy failed" : "Copy code"}
            className={cn(headerButton, copied && "text-foreground")}
          >
            {copied ? (
              <>
                <CheckIcon weight="bold" className="code-copied" />
                Copied
              </>
            ) : failed ? (
              <>
                <WarningCircleIcon weight="bold" className="text-destructive" />
                Copy failed
              </>
            ) : (
              <>
                <CopyIcon weight="bold" />
                Copy
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

function CodeEditor({ code, start, language }: { code: string; start: number; language: string }) {
  const edit = useCodeEdit();
  const [draft, setDraft] = useState(code);

  async function commit() {
    if (!edit || edit.saving) return;
    const next = replaceCode(edit.text, code, draft, start, start + code.length);
    if (next === edit.text) {
      edit.setActive(null);
      return;
    }
    if (await edit.save(edit.messageId, next)) edit.setActive(null);
  }

  function onEditorKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      edit?.setActive(null);
    }
  }

  function onTextKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!edit?.saving) void commit();
    }
  }

  return (
    <div onKeyDown={onEditorKeyDown} className="code-body has-[textarea:focus]:shadow-[inset_0_0_0_1px_var(--line-focus)]">
      <textarea
        autoFocus
        spellCheck={false}
        readOnly={edit?.saving}
        value={draft}
        aria-label={`Edit ${language || "code"} block`}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onTextKeyDown}
        className="block max-h-[60vh] min-h-20 w-full resize-none bg-transparent px-4 pt-1 pb-3 font-mono text-field whitespace-pre outline-none field-sizing-content scrollbar-thin"
      />
      <EditorFooter error={edit?.error} saving={edit?.saving} onCancel={() => edit?.setActive(null)} onSave={() => void commit()} />
    </div>
  );
}

/** `standalone` is a block shown without CodeHeader above it, such as a schema on /tools, so every corner is round. */
export function SyntaxHighlighter({
  code,
  language,
  node,
  standalone = false,
}: Omit<SyntaxHighlighterProps, "components"> & Partial<Pick<SyntaxHighlighterProps, "components">> & { standalone?: boolean }) {
  const { start, active, artifact, wrapped } = useCodeBlock(language, code, node);

  if (active) return <CodeEditor code={code} start={start} language={language} />;
  // The artifact card in CodeHeader stands in for the code until someone edits it.
  if (artifact) return null;
  return <HighlightedCode code={code} language={language} wrapped={wrapped} standalone={standalone} />;
}
