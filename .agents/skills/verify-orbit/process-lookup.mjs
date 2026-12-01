// macOS has no /proc, so the ps lookup asks ps, lsof and sysctl. Linux has those too, so its tests run both lookups.
// An answer a lookup cannot get is "" or null, never a guess, so a caller that needs a match signals nothing.
// A program that fails or prints to stderr is an error, never an empty answer, so a caller cannot take "unknown" for "nothing there".
// See docs/adr/0007-verify-orbit-on-macos.md.
import { spawnSync } from "node:child_process";
import fs from "node:fs";

const LOOKUP_NAMES = ["proc", "ps"];

export function lookupName(platform = process.platform, env = process.env) {
  const chosen = env.ORBIT_PROCESS_LOOKUP ?? "";
  if (chosen === "") return platform === "linux" ? "proc" : "ps";
  if (!LOOKUP_NAMES.includes(chosen)) throw new Error(`ORBIT_PROCESS_LOOKUP must be proc or ps. Got "${chosen}".`);
  return chosen;
}

export function processLookup(name = lookupName()) {
  return name === "proc" ? proc : ps;
}

function validPid(pid) {
  return Number.isInteger(pid) && pid > 0;
}

function procStat(pid) {
  if (!validPid(pid)) return [];
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  } catch {
    return [];
  }
}

function procCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ESRCH") return null;
    return "";
  }
}

function procCwd(pid) {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}

// After the command name, /proc/<pid>/stat field 3 is the state, field 5 the process group, and field 22 the start
// time in clock ticks since boot. A zombie (Z) or dead (X) process keeps its stat file but runs nothing.
const proc = {
  name: "proc",
  startTime(pid) {
    const fields = procStat(pid);
    return fields[0] === "Z" || fields[0] === "X" ? "" : (fields[19] ?? "");
  },
  group(pid) {
    const group = Number(procStat(pid)[2]);
    return validPid(group) ? group : null;
  },
  cwd(pid) {
    return validPid(pid) ? procCwd(pid) : null;
  },
  hasArgument(pid, argument) {
    if (!validPid(pid)) return null;
    const cmdline = procCmdline(pid);
    return cmdline === null ? null : cmdline.split("\0").includes(argument);
  },
  // /proc/net/tcp lists IPv4 sockets: local address 0100007F:<hex port> is 127.0.0.1, state 0A is LISTEN, field 10 the inode.
  listeners(port) {
    const needle = `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
    const inodes = new Set();
    let tcp = "";
    try {
      tcp = fs.readFileSync("/proc/net/tcp", "utf8");
    } catch {
      return [];
    }
    for (const line of tcp.split("\n").slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10 || parts[1]?.toUpperCase() !== needle || parts[3]?.toUpperCase() !== "0A") continue;
      inodes.add(parts[9]);
    }
    if (inodes.size === 0) return [];
    return procPids().filter((pid) => {
      let fds = [];
      try {
        fds = fs.readdirSync(`/proc/${pid}/fd`);
      } catch {
        return false;
      }
      return fds.some((fd) => {
        try {
          const match = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
          return Boolean(match && inodes.has(match[1]));
        } catch {
          return false;
        }
      });
    });
  },
  automaticPortRange() {
    try {
      return portRange(fs.readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8"));
    } catch {
      return null;
    }
  },
  processes() {
    return procPids().map((pid) => {
      const cmdline = procCmdline(pid);
      return { pid, command: cmdline ? cmdline.split("\0").join(" ").trim() : "", cwd: procCwd(pid) ?? "" };
    });
  },
};

function procPids() {
  return fs.readdirSync("/proc").filter((entry) => /^\d+$/.test(entry)).map(Number);
}

function portRange(text) {
  const [low, high] = text.trim().split(/\s+/).map(Number);
  return Number.isInteger(low) && Number.isInteger(high) ? [low, high] : null;
}

// ps and lsof exit 1 with no output at all when nothing matches. Any stderr text, or any other exit, is a failure the caller sees.
// LC_ALL=C keeps the text of ps and lsof the same from call to call, and TZ=UTC keeps ps's lstart the same in every time zone.
function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  const complaint = result.stderr.trim();
  if ((result.status === 0 || result.status === 1) && complaint === "") return result.stdout;
  throw new Error(`${command} ${args.join(" ")} ${result.status === null ? `was stopped by ${result.signal}` : `exited ${result.status}`}${complaint ? `: ${complaint}` : ""}`);
}

// ps(1) on macOS and procps on Linux both take these -o keywords: stat (state, Z for a zombie), pgid (process group),
// lstart (start time to the second, compared as text and never parsed), and command (the full argument list with -ww).
function psFields(pid) {
  if (!validPid(pid)) return null;
  const match = /^(\S+)\s+(\d+)\s+(.+)$/.exec(run("ps", ["-o", "stat=,pgid=,lstart=", "-p", String(pid)]).trim());
  return match ? { state: match[1], group: Number(match[2]), started: match[3].replace(/\s+/g, " ") } : null;
}

// lsof -F prints one field per line, led by its letter: p is the pid and n the name, here a path.
// Under LC_ALL=C lsof prints each byte of a non-ASCII character as \xhh, so such a path reads back as the bytes it holds.
function lsofField(output, letter) {
  return output.split("\n").filter((line) => line.startsWith(letter)).map((line) => line.slice(1));
}

function lsofPath(text) {
  return text.replace(/(?:\\x[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replace(/\\x/gi, ""), "hex").toString("utf8"));
}

const ps = {
  name: "ps",
  startTime(pid) {
    const fields = psFields(pid);
    return !fields || fields.state.startsWith("Z") ? "" : fields.started;
  },
  group(pid) {
    return psFields(pid)?.group ?? null;
  },
  // -a joins the selections. Without it lsof lists every process's cwd.
  cwd(pid) {
    if (!validPid(pid)) return null;
    const [cwd] = lsofField(run("lsof", ["-a", "-w", "-p", String(pid), "-d", "cwd", "-Fn"]), "n");
    return cwd === undefined ? null : lsofPath(cwd);
  },
  // No hasArgument: ps joins the arguments with spaces, so it cannot tell one argument from several that sit side by side.
  listeners(port) {
    return lsofField(run("lsof", ["-w", "-nP", `-iTCP@127.0.0.1:${port}`, "-sTCP:LISTEN", "-Fp"]), "p").map(Number);
  },
  // macOS sysctl names the automatic range net.inet.ip.portrange.first and .last. Linux sysctl names it net.ipv4.ip_local_port_range.
  automaticPortRange() {
    for (const names of [["net.inet.ip.portrange.first", "net.inet.ip.portrange.last"], ["net.ipv4.ip_local_port_range"]]) {
      const result = spawnSync("sysctl", ["-n", ...names], { encoding: "utf8" });
      if (result.status === 0) return portRange(result.stdout);
    }
    return null;
  },
  processes() {
    const cwds = new Map();
    let pid = 0;
    for (const line of run("lsof", ["-w", "-d", "cwd", "-Fpn"]).split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("n")) cwds.set(pid, lsofPath(line.slice(1)));
    }
    return run("ps", ["-A", "-ww", "-o", "pid=,command="]).split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) return [];
      const entry = Number(match[1]);
      return [{ pid: entry, command: match[2].trim(), cwd: cwds.get(entry) ?? "" }];
    });
  },
};
