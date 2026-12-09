import { Alert } from "@/components/page/failure";
import { Status } from "@/components/page/status";
import type { SubmitState } from "@/lib/submit-state";

/** The result of a save: `Saved` as a status word, or the failure line. */
export function SaveNotice({ state }: { state: SubmitState }) {
  if (state.status === "failed") return <Alert text={state.error} className="mt-0" />;
  return <span role="status">{state.status === "succeeded" ? <Status tone="working">Saved</Status> : null}</span>;
}
