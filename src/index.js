import "dotenv/config";
import { spawn } from "cross-spawn";
import { loadConfig } from "./config.js";
import { createApp } from "./server.js";
import { createStudio } from "./studio/routes.js";

const SHUTDOWN_CAP_MS = 5000;

const config = loadConfig();
const studio = createStudio(config);
const app = createApp({ config, studio });

// A run that was mid-step when Studio last closed is shown as stopped.
studio.runner.recover();

// Best effort: if no browser opens, the address is in the log.
function openBrowser(url) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // ignored, as above
  }
}

app.listen(config.port, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${config.port}`;
  console.log(`Super-duet Studio is running at ${url}  (Duet: /duet/)`);
  if (config.mock) console.log("Mock mode: stand-in models, no API calls, no cost.");
  else if (!config.openaiKey) console.log("Note: OPENAI_API_KEY is not set, so Duet (/duet/) will refuse runs until it is.");
  if (process.env.NO_OPEN !== "1") openBrowser(url);
});

// Stop every running project and every app Studio started, then exit, within a few seconds.
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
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
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
