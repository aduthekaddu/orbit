import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { AppearanceSync } from "@/components/appearance-sync";
import { appearanceAttributes, colorSchemeFor, themeColorFor } from "@/lib/appearance";
import { appearanceForRequest } from "@/lib/preferences";
import { cn } from "@/lib/utils";
import "./globals.css";

// The prototype's faces (proto/core/fonts), self-hosted from their fontsource packages. next/font only takes literals.
const schibsted = localFont({
  src: [
    { path: "../../node_modules/@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2", style: "normal" },
    { path: "../../node_modules/@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-italic.woff2", style: "italic" },
  ],
  weight: "400 900",
  display: "swap",
  preload: true,
  // The fallback face is in globals.css, so it can name Linux's metric-compatible fonts as well as Arial.
  adjustFontFallback: false,
  variable: "--font-schibsted",
});

const newsreader = localFont({
  src: [
    { path: "../../node_modules/@fontsource-variable/newsreader/files/newsreader-latin-standard-normal.woff2", style: "normal" },
    { path: "../../node_modules/@fontsource-variable/newsreader/files/newsreader-latin-standard-italic.woff2", style: "italic" },
  ],
  weight: "200 800",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-newsreader",
});

const commitMono = localFont({
  src: "../../node_modules/@fontsource/commit-mono/files/commit-mono-latin-400-normal.woff2",
  weight: "400",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-commit-mono",
});

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "orbit",
};

export async function generateViewport(): Promise<Viewport> {
  const { theme } = await appearanceForRequest();
  return { themeColor: themeColorFor(theme), colorScheme: colorSchemeFor(theme) };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const appearance = await appearanceForRequest();
  return (
    <html
      lang="en"
      {...appearanceAttributes(appearance)}
      className={cn("h-full", schibsted.variable, newsreader.variable, commitMono.variable)}
    >
      <body className="h-full">
        <AppearanceSync appearance={appearance} />
        {children}
      </body>
    </html>
  );
}
