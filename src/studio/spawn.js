import { execFile } from "node:child_process";
import { spawn } from "cross-spawn";

const KILL_GRACE_MS = 2000;
const WINDOWS = process.platform === "win32";

// Kill the child and everything it started, so a shell never leaves the app running.
function killTree(child) {
  if (WINDOWS) {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], (err) => {
      if (err) child.kill();
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

// Never rejects. With shell: true, `cmd` is the whole command string and `args` is empty.
// `env` is merged over process.env.
export function runProcess({ cmd, args = [], cwd, input = "", signal, timeoutMs, onLine, shell = false, env }) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let pending = "";
    let killed = false;
    let settled = false;
    let timer;
    let graceTimer;
    let child;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      signal?.removeEventListener("abort", stop);
      if (pending && onLine) onLine(pending);
      resolve({ code, stdout, stderr, killed });
    };

    const stop = () => {
      if (killed || settled) return;
      killed = true;
      if (child?.pid) killTree(child);
      // A process that escaped the tree kill can hold the pipes open forever; stop waiting for it.
      graceTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(null);
      }, KILL_GRACE_MS);
    };

    if (signal?.aborted) {
      resolve({ code: null, stdout, stderr, killed: true });
      return;
    }

    try {
      child = spawn(cmd, args, {
        cwd,
        shell,
        env: env ? { ...process.env, ...env } : process.env,
        detached: !WINDOWS,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ code: null, stdout, stderr: `${cmd}: ${err.message}`, killed });
      return;
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (!onLine) return;
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) onLine(line.replace(/\r$/, ""));
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdin.on("error", () => {}); // the process may exit before reading its input
    child.on("error", (err) => {
      stderr += `${cmd}: ${err.code === "ENOENT" ? "command not found" : err.message}`;
      finish(null);
    });
    child.on("close", (code) => finish(killed ? null : code));

    signal?.addEventListener("abort", stop, { once: true });
    if (timeoutMs) timer = setTimeout(stop, timeoutMs);
    child.stdin.end(input);
  });
}
