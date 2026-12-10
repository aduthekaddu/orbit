import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Wordmark } from "@/components/auth/auth-shell";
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
      <header data-share-bar="" className="sticky top-0 z-10 flex h-12 items-center bg-background px-4">
        <Wordmark />
      </header>
      <div className="px-(--gutter) pt-10 pb-24">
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
