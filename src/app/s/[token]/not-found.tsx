import { EntryFrame } from "@/components/auth/auth-shell";

/** A missing, expired, or revoked link. It says nothing about which, and links nowhere, since the reader may have no account. */
export default function ShareNotFound() {
  return (
    <EntryFrame>
      <h1 className="text-h1 text-foreground">Link not available</h1>
      <p className="mt-2 max-w-[30ch] text-sm text-muted-foreground">It may have expired or been turned off. Ask the person who shared it for a new link.</p>
    </EntryFrame>
  );
}
