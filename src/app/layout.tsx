import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { AppearanceSync } from "@/components/appearance-sync";
import { InputModality } from "@/components/input-modality";
import { appearanceAttributes, colorSchemeFor, themeColorFor } from "@/lib/appearance";
import { appearanceForRequest } from "@/lib/preferences";
import { cn } from "@/lib/utils";
import "./globals.css";

// The prototype's interface and code faces (proto/core/fonts), self-hosted from their fontsource packages. next/font only takes literals.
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

const commitMono = localFont({
  src: "../../node_modules/@fontsource/commit-mono/files/commit-mono-latin-400-normal.woff2",
  weight: "400",
  // A file that arrives after code has painted waits for the next view, so a code block never changes face mid-view.
  display: "optional",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-commit-mono",
});

// The regular face of the serif reply; the other three load when a reply uses bold or italic.
const SERIF_FACE = "/fonts/newsreader-latin-400-normal.woff2";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "orbit",
};

export async function generateViewport(): Promise<Viewport> {
  const { theme } = await appearanceForRequest();
  // The layout viewport shrinks with an on-screen keyboard where the browser supports it, so the docked composer stays
  // above the keyboard.
  return { themeColor: themeColorFor(theme), colorScheme: colorSchemeFor(theme), interactiveWidget: "resizes-content" };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const appearance = await appearanceForRequest();
  return (
    <html
      lang="en"
      {...appearanceAttributes(appearance)}
      className={cn("h-full", schibsted.variable, commitMono.variable)}
    >
      {/* Newsreader is a fixed file (see globals.css), so only an account whose replies are serif asks for it up front. */}
      <head>{appearance.replyFont === "serif" ? <link rel="preload" href={SERIF_FACE} as="font" type="font/woff2" crossOrigin="anonymous" /> : null}</head>
      <body className="h-full">
        <AppearanceSync appearance={appearance} />
        <InputModality />
        {children}
      </body>
    </html>
  );
}
