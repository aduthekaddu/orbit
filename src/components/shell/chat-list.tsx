"use client";

import { createContext, useContext } from "react";
import type { ChatSummary } from "@/components/chat/chat-row-menu";

/** The chats the sidebar shows, newest first, as the shell holds them: the empty chat lists its recent ones from here. */
export const ChatListContext = createContext<readonly ChatSummary[]>([]);

export function useChatList() {
  return useContext(ChatListContext);
}
