// Studio's HTTP API under /api/studio, and createStudio(), which builds the real parts from config.
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { ZipArchive } from "archiver";
import { createStore } from "./store.js";
import * as git from "./git.js";
import { createRunner } from "./runner.js";
import { createAppRunner } from "./appRunner.js";
import { checkSetup } from "./setup.js";
import { runProcess } from "./spawn.js";
import { findExecutable } from "./which.js";
import { createClaudeEngine } from "./engines/claude.js";
import { createCodexEngine } from "./engines/codex.js";
import { createFakeEngines } from "./engines/fake.js";

const MAX_PROMPT_CHARS = 20_000;
const MAX_FILE_BYTES = 500 * 1024;
const KEEP_ALIVE_MS = 15_000;
const SKIPPED_DIRS = new Set([".git", "node_modules"]);

const BUSY = "Studio is still working on this project. Wait, or press Stop.";
const NOT_ALLOWED = {
  change: "Studio can't take a change for this project right now.",
  answer: "There's no question waiting for an answer.",
  stop: "This project isn't running.",
  resume: "This project can't be resumed right now.",
  anotherRound: "Another round is only possible when the last review left open issues.",
};

const NOT_FOUND_RESULT = { code: null, stdout: "", stderr: "", killed: false };

// { store, runner, appRunner, checkSetup }, plus `closing`, which index.js sets on shutdown.
// checkSetup() takes no arguments here. `find` and `run` are for tests.
export function createStudio(config, { find = findExecutable, run = runProcess } = {}) {
  const store = createStore(config.studioDir);
  const appRunner = createAppRunner();

  // Every CLI spawn: an absolute path only, found again each time (the owner may install a
  // CLI while Studio is open), so a file in a project folder can never stand in for a CLI.
  // NoDefaultCurrentDirectoryInExePath stops Windows (and an npm .cmd shim's bare `node`)
  // looking in the current folder first; it means nothing elsewhere and is set everywhere.
  const runCli = (opts) =>
    path.isAbsolute(opts.cmd)
      ? run({ ...opts, env: { ...opts.env, NoDefaultCurrentDirectoryInExePath: "1" } })
      : Promise.resolve(NOT_FOUND_RESULT);
  const bins = () => ({ claudeBin: find(config.claudeBin), codexBin: find(config.codexBin) });

  // An engine that finds its CLI for every run, and refuses without spawning when it's missing.
  function resolving(name, bin, make) {
    return {
      run(opts) {
        const found = find(bin);
        if (!path.isAbsolute(found)) {
          return Promise.resolve({ ok: false, kind: "error", message: `${name} isn't installed or can't be found.` });
        }
        return make({ bin: found, run: runCli }).run(opts);
      },
    };
  }

  const engines = config.mock
    ? createFakeEngines({ delayMs: config.mockDelayMs })
    : {
        claude: resolving("Claude Code", config.claudeBin, createClaudeEngine),
        codex: resolving("Codex", config.codexBin, createCodexEngine),
      };
  const runner = createRunner({ store, git, engines, appRunner, maxReviews: config.studioMaxReviews });
  return { store, runner, appRunner, checkSetup: () => checkSetup({ ...bins(), run: runCli }), closing: false };
}

// "Claude Code is not installed, and Codex is not signed in", or "" when both are ready.
function missingSetup(setup) {
  const names = { claude: "Claude Code", codex: "Codex" };
  const missing = [];
  for (const tool of ["claude", "codex"]) {
    const s = setup?.[tool];
    if (!s?.installed) missing.push(`${names[tool]} is not installed`);
    else if (!s.signedIn) missing.push(`${names[tool]} is not signed in`);
  }
  return missing.join(", and ");
}

const text = (value) => (typeof value === "string" ? value.trim() : "");

// Runner actions resolve only when the whole run settles. This finds out at once whether the
// action was accepted: they reject before any I/O, so a rejection lands before setImmediate.
// Returns null when accepted, or the error.
async function accepted(promise) {
  let error = null;
  promise.catch((err) => {
    error = err;
  });
  await new Promise((resolve) => setImmediate(resolve));
  return error;
}

// Every file in the app folder as { path, size } with / separators, sorted, skipping
// .git and node_modules at any depth. Symlinks are skipped, never followed.
function listFiles(appDir) {
  const files = [];
  const walk = (dir, prefix) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(full, rel);
      } else if (entry.isFile()) {
        try {
          files.push({ path: rel, size: fs.statSync(full).size, full });
        } catch {
          // removed while listing
        }
      }
    }
  };
  walk(appDir, "");
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// True when `target` is strictly inside `root` (both absolute).
function inside(root, target) {
  const rel = path.relative(root, target);
  return Boolean(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// The real path of a file inside the app folder, or { status, error }.
function resolveAppFile(appDir, relPath) {
  const outside = { status: 400, error: "That path is outside the app folder." };
  if (typeof relPath !== "string" || !relPath) return { status: 400, error: "Please give a file path." };
  if (path.isAbsolute(relPath) || path.win32.isAbsolute(relPath) || path.posix.isAbsolute(relPath)) return outside;
  const resolved = path.resolve(appDir, relPath);
  if (!inside(appDir, resolved)) return outside;
  let realRoot;
  let real;
  try {
    realRoot = fs.realpathSync(appDir);
    real = fs.realpathSync(resolved);
  } catch {
    return { status: 404, error: "No such file." };
  }
  if (!inside(realRoot, real)) return outside;
  return { file: real };
}

// Express 4 doesn't catch a rejected async handler; this passes the error on instead of crashing.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// True when an Origin header names the host the request was sent to (already checked to be this computer).
function sameOrigin(origin, host) {
  try {
    const o = new URL(origin);
    return o.protocol === "http:" && o.host === new URL(`http://${host}`).host;
  } catch {
    return false;
  }
}

export function studioRoutes({ config, studio }) {
  const { store, runner, appRunner } = studio;
  const router = express.Router();

  // Actions come only from Studio's own page. A browser marks other websites' requests with
  // Sec-Fetch-Site or Origin; and requiring JSON rules out the "simple" form and text posts
  // a page elsewhere could send without asking first.
  router.use((req, res, next) => {
    if (req.method !== "POST") return next();
    const site = req.get("sec-fetch-site");
    const origin = req.get("origin");
    if ((site && site !== "same-origin" && site !== "none") || (origin !== undefined && !sameOrigin(origin, req.get("host")))) {
      return res.status(403).json({ error: "Studio only accepts actions from its own page." });
    }
    if (!req.is("application/json")) return res.status(415).json({ error: "Studio expects a JSON request." });
    // Set by index.js on shutdown, so no new run starts while Studio is closing.
    if (studio.closing) return res.status(503).json({ error: "Studio is shutting down." });
    next();
  });

  // Checked before any other store call, so an invalid id never reaches the disk.
  router.param("id", (req, res, next, id) => {
    const project = store.getProject(id);
    if (!project) return res.status(404).json({ error: "No such project." });
    req.project = project;
    next();
  });

  // Answers 202 when the runner accepted the action, or 409 with plain wording.
  async function act(res, promise, notAllowed) {
    const err = await accepted(promise);
    if (!err) return res.status(202).json({ ok: true });
    if (err.message === "busy") return res.status(409).json({ error: BUSY });
    if (err.message === "not allowed") return res.status(409).json({ error: notAllowed });
    throw err;
  }

  router.get("/setup", safe(async (req, res) => {
    if (config.mock) {
      const ready = { installed: true, signedIn: true };
      return res.json({ claude: ready, codex: ready, mock: true });
    }
    const { claude, codex } = await studio.checkSetup();
    res.json({ claude, codex, mock: false });
  }));

  router.get("/projects", (req, res) => res.json(store.listProjects()));

  router.post("/projects", safe(async (req, res) => {
    const prompt = text(req.body?.prompt);
    if (!prompt) return res.status(400).json({ error: "Please describe the app you want." });
    if (prompt.length > MAX_PROMPT_CHARS) {
      return res.status(400).json({ error: `The description is too long (max ${MAX_PROMPT_CHARS} characters).` });
    }
    if (!config.mock) {
      const missing = missingSetup(await studio.checkSetup());
      if (missing) return res.status(409).json({ error: `Finish setup first: ${missing}.` });
    }
    const { id } = store.createProject(prompt);
    const err = await accepted(runner.start(id, prompt, "new"));
    if (err) throw err;
    res.status(201).json({ id });
  }));

  router.get("/projects/:id", (req, res) => {
    const { id, title, status, updatedAt } = req.project;
    const s = store.loadState(id);
    res.json({
      project: { id, title, status, updatedAt },
      timeline: store.readTimeline(id),
      state: {
        phase: s?.phase ?? null,
        round: s?.round ?? 0,
        pendingQuestion: s?.pendingQuestion ?? null,
        paused: s?.paused ?? null,
        openIssues: s?.openIssues ?? null,
      },
    });
  });

  router.get("/projects/:id/events", (req, res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write("retry: 3000\n\n");
    const unsubscribe = runner.subscribe(req.project.id, (message) => {
      res.write(`data: ${JSON.stringify(message)}\n\n`);
    });
    const keepAlive = setInterval(() => res.write(": keep-alive\n\n"), KEEP_ALIVE_MS);
    req.on("close", () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  router.post("/projects/:id/messages", safe(async (req, res) => {
    const { id } = req.project;
    const message = text(req.body?.text);
    if (!message) return res.status(400).json({ error: "Please write a message." });
    if (message.length > MAX_PROMPT_CHARS) {
      return res.status(400).json({ error: `The message is too long (max ${MAX_PROMPT_CHARS} characters).` });
    }
    if (store.loadState(id)?.pendingQuestion) return act(res, runner.answer(id, message), NOT_ALLOWED.answer);
    if (runner.isRunning(id)) return res.status(409).json({ error: BUSY });
    return act(res, runner.start(id, message, "change"), NOT_ALLOWED.change);
  }));

  router.post("/projects/:id/stop", safe((req, res) => act(res, runner.stop(req.project.id), NOT_ALLOWED.stop)));
  router.post("/projects/:id/resume", safe((req, res) => act(res, runner.resume(req.project.id), NOT_ALLOWED.resume)));
  router.post(
    "/projects/:id/another-round",
    safe((req, res) => act(res, runner.anotherRound(req.project.id), NOT_ALLOWED.anotherRound)),
  );

  router.post("/projects/:id/open", safe(async (req, res) => {
    const result = await appRunner.open(req.project.id, req.project.appDir);
    if (!result.ok) return res.status(409).json({ error: result.error });
    res.json({ url: result.url });
  }));

  router.get("/projects/:id/files", (req, res) => {
    res.json(listFiles(req.project.appDir).map(({ path: p, size }) => ({ path: p, size })));
  });

  router.get("/projects/:id/file", (req, res) => {
    const found = resolveAppFile(req.project.appDir, req.query.path);
    if (found.error) return res.status(found.status).json({ error: found.error });
    let stat;
    try {
      stat = fs.statSync(found.file);
    } catch {
      return res.status(404).json({ error: "No such file." });
    }
    if (!stat.isFile()) return res.status(404).json({ error: "No such file." });
    if (stat.size > MAX_FILE_BYTES) return res.status(413).json({ error: "That file is too large to show (over 500 KB)." });
    res.set({ "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" });
    res.send(fs.readFileSync(found.file));
  });

  router.get("/projects/:id/download", (req, res) => {
    const { id, appDir } = req.project;
    res.set({ "content-type": "application/zip", "content-disposition": `attachment; filename="${id}.zip"` });
    const archive = new ZipArchive();
    archive.on("error", (err) => {
      console.error(`Studio couldn't zip project ${id}: ${err.message}`);
      res.destroy();
    });
    res.on("close", () => {
      if (!res.writableFinished) archive.abort();
    });
    archive.pipe(res);
    for (const f of listFiles(appDir)) archive.file(f.full, { name: f.path });
    // Errors also arrive on the "error" event above.
    archive.finalize().catch(() => {});
  });

  return router;
}

const CLIENT_ERRORS = { 413: "That request is too large." };

// Mounted after the routes at /api/studio, so it also sees body-parser errors. It never echoes
// the request: details of unexpected problems go to the terminal only.
// Express knows an error handler by its four arguments, so `next` stays even though it's unused.
export function studioErrors(err, req, res, next) {
  if (res.headersSent) return res.destroy();
  // Express's own message for an id it can't decode (like %E0); that can't be a project.
  if (/^Failed to decode param/.test(err?.message)) return res.status(404).json({ error: "No such project." });
  const status = err?.status ?? err?.statusCode;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ error: CLIENT_ERRORS[status] ?? "Studio couldn't read that request." });
  }
  console.error(`Studio ran into a problem: ${err?.message ?? err}`);
  res.status(500).json({ error: "Studio ran into an unexpected problem. Try again, or restart Studio." });
}
