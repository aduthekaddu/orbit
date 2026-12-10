import { EntryFrame } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";

function Content() {
  return (
    <>
      <h1 className="text-h1 text-foreground">Not found</h1>
      <Button asChild className="mt-6">
        <a href="/">Back to chats</a>
      </Button>
    </>
  );
}

/**
 * The entry pages' column with the title and Back to chats (docs/slices/32.md). Inside the app shell the page already
 * sits in its <main> beside the sidebar, so the view is the column alone, centered in the pane.
 */
export function NotFoundView({ landmark = true }: { landmark?: boolean }) {
  if (landmark) {
    return (
      <EntryFrame>
        <Content />
      </EntryFrame>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-background pt-7 pb-[8dvh] text-foreground">
      <div data-entry-column className="w-[min(22.5rem,100%-2*var(--gutter))] min-w-0">
        <Content />
      </div>
    </div>
  );
}
