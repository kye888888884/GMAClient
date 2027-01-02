import { execFile } from "node:child_process";
import path from "node:path";

function resolveTaskkillPath() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

export function killProcessTree(childOrPid) {
  const pid = typeof childOrPid === "number" ? childOrPid : childOrPid?.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(false);
  if (typeof childOrPid === "object" && childOrPid && childOrPid.exitCode !== null) {
    return Promise.resolve(false);
  }
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile(
        resolveTaskkillPath(),
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 5000 },
        (error) => resolve(!error)
      );
    });
  }
  try {
    process.kill(-pid, "SIGTERM");
    return Promise.resolve(true);
  } catch {
    try {
      process.kill(pid, "SIGTERM");
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }
}

export function killProcessTreeFireAndForget(childOrPid) {
  void killProcessTree(childOrPid).catch(() => {});
}
