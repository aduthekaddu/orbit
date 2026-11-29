import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OrbitMark } from "@/components/orbit-mark";
import { SharedPage } from "@/components/share/shared-thread";
import { shareByToken } from "@/lib/share/store";

export const dynamic = "force-dynamic";

type SharePageProps = { params: Promise<{ token: string }> };

const robots = { index: false, follow: false };

export async function generateMetadata({ params }: SharePageProps): Promise<Metadata> {
  const share = shareByToken((await params).token, Date.now());
  return { title: share?.snapshot.title ?? "Not found", robots };
}

// UTC, so the date reads the same wherever the page renders.
const updatedDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export default async function SharedChatPage({ params }: SharePageProps) {
  const { token } = await params;
  const share = shareByToken(token, Date.now());
  if (!share) notFound();
  const { snapshot, updatedAt } = share;
  return (
    <main className="min-h-full bg-background text-foreground">
      <header className="border-b">
        <div className="mx-auto flex h-12 w-full max-w-chat items-center gap-2 px-4 text-meta text-muted-foreground">
          <OrbitMark tone="mono" className="size-4" />
          Shared chat
        </div>
      </header>
      <div className="mx-auto w-full max-w-chat min-w-0 px-4 pt-10 pb-16">
        <SharedPage
          snapshot={snapshot}
          artifacts={{ token }}
          heading="h1"
          meta={<>Read-only copy · Updated <time dateTime={updatedAt}>{updatedDate.format(new Date(updatedAt))}</time></>}
        />
      </div>
    </main>
  );
}
