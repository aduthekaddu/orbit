/** A missing, expired, or revoked link. It says nothing about which, and links nowhere, since the reader may have no account. */
export default function ShareNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground">
      <p className="tabular-nums text-5xl font-light tracking-tight text-muted-foreground">404</p>
      <h1 className="mt-3 text-base font-medium">Link not available</h1>
      <p className="max-w-xs text-sm text-balance text-muted-foreground">It may have expired or been turned off. Ask the person who shared it for a new link.</p>
    </main>
  );
}
