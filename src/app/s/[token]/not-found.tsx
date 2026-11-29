/** A missing, expired, or revoked link. It says nothing about why and links nowhere, since the reader may have no account. */
export default function ShareNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-6 text-center text-foreground">
      <p className="num text-5xl font-light tracking-tight text-muted-foreground">404</p>
      <h1 className="text-base font-medium">Link not available</h1>
    </main>
  );
}
