import type Docker from "dockerode";
import { sandboxImages } from "./images";
import { sandboxLabels, type SandboxOwner } from "./owner.mjs";
import { RUN_TIMEOUT_SECONDS, type RunCodeInput } from "./spec";

export function containerSpec(input: RunCodeInput, owner: SandboxOwner): Docker.ContainerCreateOptions {
  const runtime = sandboxImages[input.language];
  return {
    Image: runtime.image,
    // The container keeps the time limit itself, so it holds when the Orbit process dies mid-run.
    Cmd: ["timeout", "-s", "KILL", String(RUN_TIMEOUT_SECONDS), ...runtime.command],
    User: "65534:65534",
    NetworkDisabled: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    OpenStdin: true,
    StdinOnce: true,
    Tty: false,
    Labels: sandboxLabels(owner),
    HostConfig: {
      NetworkMode: "none",
      ReadonlyRootfs: true,
      Tmpfs: { "/tmp": "rw,noexec,nosuid,size=64m" },
      Memory: 268435456,
      MemorySwap: 268435456,
      NanoCpus: 1000000000,
      PidsLimit: 64,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      AutoRemove: false,
      LogConfig: { Type: "none", Config: {} },
    },
  };
}
