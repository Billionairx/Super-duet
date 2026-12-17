import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { runProcess } from "./spawn.js";

const MISSING = "The app has no studio.json, so Studio doesn't know how to start it.";
const TEST_OUTPUT_CHARS = 20000;
const POLL_MS = 500;
const CONNECT_TIMEOUT_MS = 1000;

const invalid = (reason) => ({ ok: false, error: `studio.json is invalid: ${reason}` });

export function readStudioJson(appDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(appDir, "studio.json"), "utf8");
  } catch (err) {
    return err.code === "ENOENT" ? { ok: false, error: MISSING } : invalid(err.message);
  }
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (err) {
    return invalid(err.message);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return invalid("it must be a JSON object.");
  if (typeof data.start !== "string" || !data.start.trim()) return invalid('"start" must be a command.');
  const { port } = data;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return invalid('"port" must be a whole number between 1024 and 65535.');
  }
  if (data.test !== undefined && typeof data.test !== "string") return invalid('"test" must be a command.');
  const result = { ok: true, start: data.start.trim(), port };
  if (data.test?.trim()) result.test = data.test.trim();
  return result;
}

// True when something accepts a TCP connection on 127.0.0.1:<port>.
function portAnswers(port) {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1");
    const done = (open) => {
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(CONNECT_TIMEOUT_MS, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const lastLine = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? "";

function seconds(ms) {
  const s = Number((ms / 1000).toFixed(1));
  return `${s} second${s === 1 ? "" : "s"}`;
}

export function createAppRunner({ run = runProcess, startTimeoutMs = 60000, testTimeoutMs = 300000 } = {}) {
  const live = new Set(); // every app this runner has started and not yet seen settle
  const opened = new Map(); // projectId -> app started by open()
  const opening = new Map(); // projectId -> open() in progress

  async function stop(app) {
    app.controller.abort();
    await app.done;
  }

  // Start the app and wait for its port. Resolves { ok: true, app } or { ok: false, error }.
  async function start(appDir, { start: cmd, port }) {
    // Our own open apps on this folder or this port would block it; stop them first.
    for (const [id, app] of opened) {
      if (app.appDir === appDir || app.port === port) {
        opened.delete(id);
        await stop(app);
      }
    }
    if (await portAnswers(port)) return { ok: false, error: `Port ${port} is already in use by another program.` };

    const controller = new AbortController();
    const app = { appDir, port, controller, exited: null };
    app.done = run({ cmd, shell: true, cwd: appDir, env: { PORT: String(port) }, signal: controller.signal }).then(
      (r) => {
        app.exited = r;
        live.delete(app);
        return r;
      },
    );
    live.add(app);

    const deadline = Date.now() + startTimeoutMs;
    for (;;) {
      if (await portAnswers(port)) return { ok: true, app };
      if (app.exited) {
        if (controller.signal.aborted) return { ok: false, error: "The app was stopped." };
        const { code, stdout, stderr } = app.exited;
        const line = lastLine(stderr) || lastLine(stdout);
        return {
          ok: false,
          error: line ? `The app stopped right away: ${line}` : `The app stopped right away (exit code ${code}).`,
        };
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        await stop(app);
        return { ok: false, error: `The app didn't open port ${port} within ${seconds(startTimeoutMs)}.` };
      }
      await Promise.race([sleep(Math.min(POLL_MS, left)), app.done]);
    }
  }

  async function check(appDir) {
    appDir = path.resolve(appDir);
    const config = readStudioJson(appDir);
    if (!config.ok) return { ok: false, error: config.error, testOutput: "" };

    let testOutput = "";
    if (config.test) {
      const r = await run({ cmd: config.test, shell: true, cwd: appDir, timeoutMs: testTimeoutMs });
      testOutput = [r.stdout, r.stderr].filter(Boolean).join("\n");
      if (r.killed) testOutput += `\nThe tests were stopped after ${seconds(testTimeoutMs)}.`;
      testOutput = testOutput.slice(-TEST_OUTPUT_CHARS);
    }

    const started = await start(appDir, config);
    if (!started.ok) return { ok: false, error: started.error, testOutput };
    await stop(started.app);
    return { ok: true, testOutput };
  }

  async function openApp(projectId, appDir) {
    const existing = opened.get(projectId);
    if (existing) {
      if (!existing.exited && (await portAnswers(existing.port))) {
        return { ok: true, url: `http://127.0.0.1:${existing.port}` };
      }
      opened.delete(projectId);
      await stop(existing);
    }
    const config = readStudioJson(appDir);
    if (!config.ok) return { ok: false, error: config.error };
    const started = await start(appDir, config);
    if (!started.ok) return { ok: false, error: started.error };
    opened.set(projectId, started.app);
    return { ok: true, url: `http://127.0.0.1:${config.port}` };
  }

  // One open() at a time per project, so two clicks don't start two apps.
  function open(projectId, appDir) {
    if (opening.has(projectId)) return opening.get(projectId);
    const p = openApp(projectId, path.resolve(appDir)).finally(() => opening.delete(projectId));
    opening.set(projectId, p);
    return p;
  }

  async function stopAll() {
    opened.clear();
    await Promise.all([...live].map(stop));
  }

  return { check, open, stopAll };
}
