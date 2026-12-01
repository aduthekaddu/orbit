export type ArtifactKind = "html" | "svg" | "react";

export type ArtifactLanguage = "html" | "svg" | "jsx" | "tsx";

export type Artifact = { key: string; kind: ArtifactKind; language: ArtifactLanguage; code: string };

/** The one key format for a block: the thread's CodeHeader, the stored row, and `?artifact=` all use it. */
export function artifactKey(messageId: string, textOrdinal: number, blockIndex: number): string {
  return `${messageId}.${textOrdinal}.${blockIndex}`;
}

/** The message a block key was made from, or null when the text is not a block key. */
export function artifactMessageId(key: string): string | null {
  return /^([\s\S]+)\.\d+\.\d+$/.exec(key)?.[1] ?? null;
}

const KIND_BY_LANGUAGE: Readonly<Record<ArtifactLanguage, ArtifactKind>> = {
  html: "html", svg: "svg", jsx: "react", tsx: "react",
};

export function isArtifactLanguage(language: string): language is ArtifactLanguage {
  return Object.hasOwn(KIND_BY_LANGUAGE, language);
}

export function artifactKind(language: string): ArtifactKind | undefined {
  return isArtifactLanguage(language) ? KIND_BY_LANGUAGE[language] : undefined;
}

export const ARTIFACT_INSTRUCTIONS = "For a page, chart, game, or interactive component, write one complete fenced code block tagged html, svg, or jsx. A jsx block imports only from react and default-exports one component.";
