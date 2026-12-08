import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["better-sqlite3", "dockerode", "sqlite-vec"],
  turbopack: {
    resolveAlias: {
      // `ai` imports the gateway for server-side model lookup, and the chat page never runs it. Remove with https://github.com/aduthekaddu/orbit/issues/480.
      "@ai-sdk/gateway": { browser: "./src/lib/browser-stubs/ai-gateway.ts" },
    },
  },
  experimental: {
    // The proxy buffers at most this much of a request body and passes on a truncated body above it. The headroom
    // sits above the 10 MiB upload and 32 MiB chat caps, so the route always sees enough bytes to refuse an oversize one.
    proxyClientMaxBodySize: 40 * 1024 * 1024,
  },
  async headers() {
    return [
      {
        source: "/((?!s(?:/|$)).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
      ...["/", "/new", "/login", "/signup", "/settings", "/admin", "/memory", "/tools", "/artifacts", "/files", "/c/:id", "/invite/:token"].map((source) => ({
        source,
        headers: [
          { key: "Content-Security-Policy", value: "frame-src 'none'; frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      })),
      {
        // The self-hosted serif files never change under one name, so a browser keeps them.
        source: "/fonts/:file",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/invite/:token",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
