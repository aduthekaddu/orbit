"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useAISDKChat } from "@assistant-ui/react-ai-sdk";

type Chat = ReturnType<typeof useAISDKChat>;

const ChatHandleContext = createContext<RefObject<Chat> | null>(null);

/**
 * `useAISDKChat()` returns a new object on every streamed token, so a component that calls it renders again per token.
 * This is the one caller for the thread: it keeps the live chat in a ref, and the context value never changes.
 */
export function ChatHandleProvider({ children }: { children: ReactNode }) {
  const chat = useAISDKChat();
  const latest = useRef(chat);
  useLayoutEffect(() => {
    latest.current = chat;
  });
  return <ChatHandleContext.Provider value={latest}>{children}</ChatHandleContext.Provider>;
}

/** A getter for the live chat. Call it in an event handler or an effect, never while rendering. */
export function useChatHandle(): () => Chat {
  const latest = useContext(ChatHandleContext);
  return useCallback(() => latest?.current, [latest]);
}
