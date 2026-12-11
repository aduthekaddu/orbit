/**
 * The ink fill of an entry page's one action, with the ink mixed 86% into the page on hover, as the switch's. The accent
 * stays for Send.
 */
export const INK_BUTTON =
  "h-10 w-full bg-foreground text-primary-foreground inset-ring-0 hover:not-disabled:not-aria-disabled:bg-[color-mix(in_srgb,var(--ink)_86%,var(--bg-page))] disabled:text-primary-foreground aria-disabled:text-primary-foreground";

/** The word Orbit as plain text, as the sidebar sets it: the brand on pages with no sidebar. */
export function Wordmark() {
  return (
    <p data-entry-wordmark className="text-wordmark font-heading tracking-[-0.01em] text-foreground">
      Orbit
    </p>
  );
}

/**
 * The frame of the pages a visitor may see signed out (docs/slices/32.md): the wordmark at the top left and one centered
 * column a little above the middle, with no second pane and no drawing. On a short window the column starts 28px under
 * the wordmark and the page scrolls.
 */
export function EntryFrame({ children }: { children: React.ReactNode }) {
  return (
    <main data-entry-shell className="flex min-h-dvh flex-col bg-background text-foreground">
      <div className="p-4 md:px-6 md:py-5">
        <Wordmark />
      </div>
      <div className="flex flex-1 flex-col items-center justify-center pt-7 pb-[8dvh]">
        <div data-entry-column className="w-[min(22.5rem,100%-2*var(--gutter))] min-w-0">
          {children}
        </div>
      </div>
    </main>
  );
}

/** Sign in, sign up and invite: the frame, the title, then the form 24px under it. */
export function AuthShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <EntryFrame>
      <h1 className="mb-6 text-h1 text-foreground wrap-anywhere">{title}</h1>
      {children}
    </EntryFrame>
  );
}
