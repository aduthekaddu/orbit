import { FILE_LIMITS, TEXT_EXTENSIONS, type FileKind } from "./limits";

/** The longest signature Orbit reads before it decides what an upload is. */
export const SIGNATURE_BYTES = 12;

type Binary = { kind: Exclude<FileKind, "text">; mediaType: string };

const startsWith = (bytes: Uint8Array, signature: readonly number[], at = 0) =>
  bytes.length >= at + signature.length && signature.every((byte, index) => bytes[at + index] === byte);
const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

/** The raster image or PDF these first bytes start, read from the bytes alone. */
export function sniffBinary(head: Uint8Array): Binary | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mediaType: "image/png" };
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: "image", mediaType: "image/jpeg" };
  if (startsWith(head, ascii("GIF87a")) || startsWith(head, ascii("GIF89a"))) return { kind: "image", mediaType: "image/gif" };
  if (startsWith(head, ascii("RIFF")) && startsWith(head, ascii("WEBP"), 8)) return { kind: "image", mediaType: "image/webp" };
  if (startsWith(head, ascii("%PDF-"))) return { kind: "pdf", mediaType: "application/pdf" };
  return null;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function allowsText(name: string) {
  return TEXT_EXTENSIONS.has(extensionOf(name));
}

// Controls, the directional marks and overrides, and the characters a Content-Disposition header gives meaning to.
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069"\\;]/g;

/**
 * The display name Orbit keeps for an upload: the basename, without controls, directional overrides, or header
 * delimiters, at most 255 code points. Empty when nothing usable is left.
 */
export function sanitizeName(raw: string): string {
  const base = raw.split(/[/\\]/).at(-1) ?? "";
  const clean = base.normalize("NFC").replace(UNSAFE_NAME, "").replace(/\s+/g, " ").trim();
  if (clean === "." || clean === "..") return "";
  return Array.from(clean).slice(0, FILE_LIMITS.nameChars).join("").trim();
}

const FALLBACK_NAMES: Record<string, string> = {
  "image/png": "image.png", "image/jpeg": "image.jpg", "image/gif": "image.gif", "image/webp": "image.webp",
  "application/pdf": "document.pdf",
};

/** A clipboard image can arrive with no name. Text needs its extension, so it has no fallback. */
export function fallbackName(mediaType: string): string | null {
  return FALLBACK_NAMES[mediaType] ?? null;
}

/** Counts code points in decoded text: every UTF-16 unit except the second half of a surrogate pair. */
export function codePoints(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit < 0xdc00 || unit > 0xdfff) count++;
  }
  return count;
}

/** Validates UTF-8 across chunk boundaries and counts its code points. It refuses invalid bytes and NUL. */
export class TextCheck {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  chars = 0;
  ok = true;

  push(chunk: Uint8Array) {
    if (this.ok) this.read(() => this.decoder.decode(chunk, { stream: true }));
  }

  finish() {
    if (this.ok) this.read(() => this.decoder.decode());
    return this.ok;
  }

  private read(decode: () => string) {
    try {
      const text = decode();
      if (text.includes("\0")) this.ok = false;
      else this.chars += codePoints(text);
    } catch {
      this.ok = false;
    }
  }
}

/** The first `limit` code points of `text`, ending on a whole code point. */
export function codePointPrefix(text: string, limit: number): string {
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xdc00 && unit <= 0xdfff) continue;
    if (count === limit) return text.slice(0, index);
    count++;
  }
  return text;
}
