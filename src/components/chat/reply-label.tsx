"use client";

import { useAuiState } from "@assistant-ui/react";
import { replyLabel } from "@/lib/model-picker";

// The record arrives on the stream's metadata and on the saved message; assistant-ui keeps both under `custom`.
export function ReplyLabel() {
  const label = useAuiState((s) => replyLabel(s.message.metadata.custom?.reply));
  if (!label) return null;
  return (
    <p data-reply-label className="reply-model">
      {label}
    </p>
  );
}
