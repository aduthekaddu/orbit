export const SHARE_TOKEN_LENGTH = 43;
export const PUBLIC_SHARE_HEADER = "x-orbit-public-share";

export function isShareToken(token: string): boolean {
  return token.length === SHARE_TOKEN_LENGTH && !/[^A-Za-z0-9_-]/.test(token);
}

export const PUBLIC_SHARE_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
};
