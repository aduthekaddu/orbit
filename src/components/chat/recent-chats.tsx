"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { useChatList } from "@/components/shell/chat-list";
import { noClock, readClock, relativeTime, subscribeClock } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { chatLabel } from "./chat-row-menu";
import { useChatId } from "./chat-id";

const SHOWN = 3;

/**
 * The three chats that changed last, under the empty chat's composer (proto/core/css/empty.css .recents): rows in the
 * sidebar's look with the title and how long ago. The list is the one the shell already holds, so it sends no request.
 * The time reads the reader's clock, which the server never prints, so the server and the first render match.
 */
export function RecentChats({ className }: { className?: string }) {
  const chats = useChatList();
  const current = useChatId();
  const now = useSyncExternalStore(subscribeClock, readClock, noClock);
  const recent = chats.filter((chat) => chat.id !== current).slice(0, SHOWN);
  if (recent.length === 0) return null;
  return (
    <nav aria-label="Recent chats" className={cn("recents", className)}>
      {recent.map((chat) => (
        <Link key={chat.id} href={`/c/${chat.id}`} className="start-row">
          <span className="start-row-title">{chatLabel(chat.title)}</span>
          {now === null ? null : <span className="start-row-time">{relativeTime(chat.updatedAt, now)}</span>}
        </Link>
      ))}
    </nav>
  );
}
