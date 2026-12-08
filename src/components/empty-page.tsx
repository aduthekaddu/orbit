import { PageFrame } from "@/components/page/page-frame";

/** A page with nothing in it yet: the page frame and one quiet line 12px under the title. */
export function EmptyPage({ title, label }: { title: string; label: string }) {
  return (
    <PageFrame title={title}>
      <p className="mt-3 text-sm text-muted-foreground">{label}</p>
    </PageFrame>
  );
}
