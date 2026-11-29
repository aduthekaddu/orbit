import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SharedThread } from "@/components/share/shared-thread";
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
      <div className="mx-auto flex w-full max-w-chat min-w-0 flex-col gap-8 px-4 pt-10 pb-16">
        <header className="flex flex-col gap-1">
          <h1 className="text-h2 font-semibold tracking-tight text-balance break-words">{snapshot.title}</h1>
          <p className="text-meta text-muted-foreground">
            Updated <time dateTime={updatedAt}>{updatedDate.format(new Date(updatedAt))}</time>
          </p>
        </header>
        <SharedThread snapshot={snapshot} artifacts={{ token }} />
      </div>
    </main>
  );
}
