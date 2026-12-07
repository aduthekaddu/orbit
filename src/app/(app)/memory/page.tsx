import { MemoryList } from "@/components/memory/memory-list";
import { embedPending } from "@/lib/memory/embed";
import { dreamStatus, lastDoneRun, latestRun } from "@/lib/memory/dream";
import { listMemories, memoryJson } from "@/lib/memory/store";
import { NOTHING_PINNED, resolveChoice } from "@/lib/model-choice";
import { requireUser } from "@/lib/session";
import { toolViewFor } from "@/lib/tools/status";

export const dynamic = "force-dynamic";

export default async function MemoryPage() {
  const session = await requireUser();
  const { user } = session;
  // Memory's status is the page's first job, so a list that cannot be read, such as one whose vector table is gone, shows beside it.
  let memories: ReturnType<typeof memoryJson>[] = [];
  let unreadable = false;
  try {
    memories = listMemories(user.id).map(memoryJson);
  } catch (error) {
    console.error("memory list failed", { error: error instanceof Error ? error.name : "Error" });
    unreadable = true;
  }
  const tool = toolViewFor(user, "memory");
  // Vectors Ollama has not made yet fill in after the page renders, so the page never waits on Ollama.
  if (tool.status.state === "working" || tool.status.state === "untested") void embedPending(user.id);
  // The defaults alone decide whether a dream can run, as they do for a draft chat.
  const providerReady = resolveChoice(user, NOTHING_PINNED).ok;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <MemoryList initial={memories} unreadable={unreadable} tool={tool} dreamStatus={dreamStatus(latestRun(user.id), lastDoneRun(user.id), providerReady)} />
    </div>
  );
}
