export const raster: Record<"png" | "jpeg" | "gif" | "webp", Buffer>;
export const pdf: Buffer;
export function digest(bytes: Uint8Array): string;
export function filePart(id: string, filename: string, mediaType: string): {
  type: "file";
  url: string;
  mediaType: string;
  filename: string;
};
