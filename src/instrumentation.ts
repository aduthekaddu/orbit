export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getInstance } = await import("./lib/instance-settings");
    getInstance();
    const { maskSavedCredentialsAtStart } = await import("./lib/mask-saved-credentials");
    maskSavedCredentialsAtStart();
    const { backfillArtifacts } = await import("./lib/artifacts/backfill");
    const { skipped, ...counts } = backfillArtifacts();
    if (!skipped) console.info("[artifacts] backfill finished", counts);
    const { startFileSweep } = await import("./lib/files/sweep");
    startFileSweep();
    const { startDreamScheduler } = await import("./lib/memory/schedule");
    startDreamScheduler();
    const { sandboxEnabled } = await import("./lib/sandbox/enabled");
    if (sandboxEnabled()) {
      const { startSandboxSweep } = await import("./lib/sandbox/sweep");
      startSandboxSweep();
    }
  }
}
