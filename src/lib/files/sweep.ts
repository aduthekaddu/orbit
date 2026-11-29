import fs from "node:fs";
import path from "node:path";
import { FILE_LIMITS } from "./limits";
import { expirePending, filesRoot, ownerOfDir, reclaimBlobs, SHA, TEMP_PREFIX, uploadActive } from "./store";

const SWEEP_EVERY_MS = 60 * 60 * 1000;

export type SweepCounts = { expired: number; orphans: number; temps: number; dirs: number };

/**
 * Expires pending uploads after 24 hours, removes blobs no live row needs, removes stale temporary files, and prunes
 * empty owner directories. A second run finds nothing left to do, and an upload this process is streaming keeps its file.
 */
export function sweepFiles({ now = Date.now() }: { now?: number } = {}): SweepCounts {
  const counts: SweepCounts = { expired: expirePending(new Date(now - FILE_LIMITS.pendingTtlMs)), orphans: 0, temps: 0, dirs: 0 };
  const root = filesRoot();
  const owners = fs.existsSync(root) && fs.statSync(root).isDirectory() ? fs.readdirSync(root, { withFileTypes: true }) : [];
  for (const owner of owners) {
    const userId = owner.isDirectory() ? ownerOfDir(owner.name) : null;
    if (!userId) continue;
    const dir = path.join(root, owner.name);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(dir, entry.name);
      if (entry.name.startsWith(TEMP_PREFIX)) {
        // Another process's live upload writes at least once per stall window, or it gives up.
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (uploadActive({ temp: file }) || !stat || stat.mtimeMs >= now - FILE_LIMITS.stallMs) continue;
        fs.rmSync(file, { force: true });
        counts.temps++;
        continue;
      }
      if (!SHA.test(entry.name)) continue;
      reclaimBlobs([{ userId, sha256: entry.name }]);
      if (!fs.existsSync(file)) counts.orphans++;
    }
    if (!uploadActive({ userId }) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
      counts.dirs++;
    }
  }
  return counts;
}

/** Sweeps at start and then hourly. The timer never keeps the process alive. */
export function startFileSweep() {
  const sweep = () => {
    try {
      const counts = sweepFiles();
      if (Object.values(counts).some((count) => count > 0)) console.info("[files] sweep finished", counts);
    } catch (error) {
      console.error("[files] sweep failed", (error as NodeJS.ErrnoException)?.code ?? "unknown");
    }
  };
  sweep();
  setInterval(sweep, SWEEP_EVERY_MS).unref();
}
