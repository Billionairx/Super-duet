import "dotenv/config";
import { spawn } from "cross-spawn";
import { loadConfig } from "./config.js";
import { createApp } from "./server.js";
import { createStudio } from "./studio/routes.js";
import { findExecutable } from "./studio/which.js";

const SHUTDOWN_CAP_MS = 5000;

const config = loadConfig();
const studio = createStudio(config);
const app = createApp({ config, studio });

// A run that was mid-step when Studio last closed is shown as stopped (or as waiting for the
// owner, if it had already asked a question).
studio.runner.recover();

// Best effort: if no browser opens, the address is in the log. The opener is found by its
// full path, so nothing in Studio's own folder is run instead.
function openBrowser(url) {
  const [cmd, args] =
    process.platform === "win32"
      ? [process.env.ComSpec || "cmd.exe", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(findExecutable(cmd), args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // ignored, as above
  }
}

const server = app.listen(config.port, "127.0.0.1", () => {
  // The bound port, which differs from config.port when PORT=0 asks for any free one.
  const url = `http://127.0.0.1:${server.address().port}`;
  console.log(`Super-duet Studio is running at ${url}  (Duet: /duet/)`);
  if (config.mock) console.log("Mock mode: stand-in models, no API calls, no cost.");
  else if (!config.openaiKey) console.log("Note: OPENAI_API_KEY is not set, so Duet (/duet/) will refuse runs until it is.");
  if (process.env.NO_OPEN !== "1") openBrowser(url);
});

// Stop every running project and every app Studio started, then exit, within a few seconds.
// From the first signal on, Studio takes no new actions and no new connections.
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  studio.closing = true;
  server.close();
  const stopEverything = (async () => {
    const running = studio.store.listProjects().filter((p) => studio.runner.isRunning(p.id));
    // Apps go too, so a run that is checking its app isn't left waiting on it.
    await Promise.allSettled([...running.map((p) => studio.runner.stop(p.id)), studio.appRunner.stopAll()]);
    await studio.appRunner.stopAll();
  })();
  const cap = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_CAP_MS).unref());
  await Promise.race([stopEverything.catch(() => {}), cap]);
  process.exit(0);
}
// SIGHUP: the terminal (or, on Windows, the console window) was closed. SIGBREAK: Ctrl+Break on Windows.
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", ...(process.platform === "win32" ? ["SIGBREAK"] : [])];
for (const signal of SIGNALS) process.on(signal, shutdown);
