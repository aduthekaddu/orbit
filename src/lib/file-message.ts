import type { AppendMessage, CompleteAttachment } from "@assistant-ui/react";
import type { CreateUIMessage, UIMessage } from "ai";
import { fileRefPart, type FileRefPart } from "@/lib/files/limits";
import { attachmentFileId, type ComposerAttachment } from "@/lib/file-chips";

export const OLDER_ATTACHMENT = "Older attachments can't be sent again. Remove it and attach the file.";

function fileRef(attachment: CompleteAttachment): FileRefPart {
  const id = attachmentFileId(attachment as ComposerAttachment);
  if (!id) throw new Error(OLDER_ATTACHMENT);
  const part = attachment.content[0]!;
  const mediaType = (part.type === "file" ? part.mimeType : undefined) ?? attachment.contentType ?? "application/octet-stream";
  const filename = ("filename" in part && part.filename) || attachment.name;
  return fileRefPart({ id, name: filename, mediaType });
}

/**
 * Orbit's replacement for the SDK's message builder. A user message carries its text and, for each attachment, the
 * canonical `/api/files/<id>` reference with the receipt's name and type. The SDK builder would turn a relative image
 * URL into a data URL, which the chat route refuses, and would let an edit's kept file lose its reference.
 */
export function orbitCreateMessage<UI_MESSAGE extends UIMessage = UIMessage>(message: AppendMessage): CreateUIMessage<UI_MESSAGE> {
  const parts: CreateUIMessage<UIMessage>["parts"] = message.content.map((part) => {
    if (part.type !== "text") throw new Error(`Unsupported part type: ${part.type}`);
    return { type: "text", text: part.text };
  });
  for (const attachment of message.attachments ?? []) parts.push(fileRef(attachment));
  return { role: message.role, parts, metadata: message.metadata } satisfies CreateUIMessage<UIMessage> as CreateUIMessage<UI_MESSAGE>;
}
