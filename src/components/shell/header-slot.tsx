"use client";

import { createContext, useContext } from "react";

/** The header's icon buttons (proto/core/css/header.css): 32px with 18px icons, 40px on a phone or a touch screen. */
export const headerButton = "max-md:size-10 pointer-coarse:size-10";
export const headerIcon = "size-[1.125rem]";

export const HeaderSlotContext = createContext<HTMLElement | null>(null);

export function useHeaderSlot() {
  return useContext(HeaderSlotContext);
}

/** What an open chat tells the shell: the header line that names its model, and whether its reply is being written. */
export type ChatShell = {
  modelSlot: HTMLElement | null;
  /** Marks `chatId` as writing a reply, or not, for the dot on its sidebar row. */
  setWriting: (chatId: string, writing: boolean) => void;
};

export const ChatShellContext = createContext<ChatShell | null>(null);

export function useChatShell() {
  return useContext(ChatShellContext);
}
