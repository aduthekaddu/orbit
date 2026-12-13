import { NextResponse, type NextRequest } from "next/server";
import { getAuth, getTrustedOrigins } from "@/lib/auth";
import { describeAuthMiss } from "@/lib/auth-miss";
import { isCrossOriginWrite } from "@/lib/auth-origins";
import { unauthorizedChat } from "@/lib/chat-refusal";
import { PUBLIC_SHARE_HEADER, PUBLIC_SHARE_HEADERS, isShareToken } from "@/lib/share/public-http";

const PUBLIC_PAGES = new Set(["/login", "/signup"]);

function isPublicPage(pathname: string) {
  return PUBLIC_PAGES.has(pathname) || pathname.startsWith("/invite/");
}

function publicShareResponse(request: NextRequest, pathname: string) {
  if (/^\/s\/[^/]+\/frame\/[^/]+$/.test(pathname)) {
    return NextResponse.next({ headers: PUBLIC_SHARE_HEADERS });
  }

  const token = pathname.split("/")[2] ?? "";
  // Next's internal URL can use its listening host. The Host header names the public document's host and port.
  const host = request.headers.get("host");
  const origin = (host && URL.parse(`${request.nextUrl.protocol}//${host}`)?.origin) || request.nextUrl.origin;
  const frameSource = isShareToken(token) ? `${origin}/s/${token}/frame/` : "'none'";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${crypto.randomUUID()}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    `frame-src ${frameSource}`,
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", csp);
  headers.set(PUBLIC_SHARE_HEADER, "1");
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  for (const [name, value] of Object.entries(PUBLIC_SHARE_HEADERS)) response.headers.set(name, value);
  return response;
}

function routeResponse(request: NextRequest, pathname: string, signedIn: boolean) {
  if (pathname.startsWith("/api")) {
    if (!signedIn) {
      if (request.method === "POST" && pathname === "/api/chat") return unauthorizedChat();
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (isCrossOriginWrite(request, getTrustedOrigins())) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return NextResponse.next();
  }
  if (!signedIn && !isPublicPage(pathname)) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (signedIn && isPublicPage(pathname)) {
    return NextResponse.redirect(new URL("/", request.url));
  }
  if (request.headers.has(PUBLIC_SHARE_HEADER)) {
    const headers = new Headers(request.headers);
    headers.delete(PUBLIC_SHARE_HEADER);
    return NextResponse.next({ request: { headers } });
  }
  return NextResponse.next();
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/s" || pathname.startsWith("/s/")) return publicShareResponse(request, pathname);
  if (
    pathname === "/_next" ||
    pathname.startsWith("/_next/") ||
    pathname === "/api/auth" ||
    pathname.startsWith("/api/auth/") ||
    pathname === "/api/setup" ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next();
  }

  const { response: session, headers } = await getAuth().api.getSession({
    headers: request.headers,
    returnHeaders: true,
  });
  if (!session && !isPublicPage(pathname)) console.warn(describeAuthMiss(pathname, request.headers));

  const response = routeResponse(request, pathname, Boolean(session));
  for (const cookie of headers.getSetCookie()) {
    response.headers.append("set-cookie", cookie);
  }
  return response;
}

export const config = {
  // Every API path runs the proxy, including one that ends in an image extension.
  matcher: ["/api/:path*", "/s/:path*", "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|woff2)$).*)"],
};
