import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicConfig } from "./config.js";
import { createProviders } from "./providers/index.js";
import { runCollaboration, hideKeys } from "./orchestrator.js";
import { newRunId, saveRun, listRuns, getRun } from "./runStore.js";
import { createStudio, studioRoutes, studioErrors } from "./studio/routes.js";

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const MAX_TASK_CHARS = 20_000;
const MAX_NOTE_CHARS = 5_000;

// `studio` is { store, runner, appRunner, checkSetup }; built from config when omitted.
export function createApp({ config, makeProviders = () => createProviders(config), studio = createStudio(config) }) {
  const app = express();

  // Only answer requests addressed to this computer, so other websites can't reach
  // the API through DNS rebinding (and start paid runs or read past ones).
  app.use((req, res, next) => {
    const host = (req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") return next();
    res.status(403).json({ error: "Super-duet only accepts requests from this computer." });
  });
  app.use(express.json({ limit: "1mb" }));

  // id -> { events, listeners, pendingNotes, controller }
  const live = new Map();

  const broadcast = (run, event) => {
    run.events.push(event);
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of run.listeners) res.write(line);
  };

  app.get("/api/config", (req, res) => res.json(publicConfig(config)));

  app.post("/api/runs", (req, res) => {
    const { task, lead = "claude", maxRounds } = req.body ?? {};
    const text = typeof task === "string" ? task.trim() : "";
    if (!text) return res.status(400).json({ error: "Please describe the task." });
    if (text.length > MAX_TASK_CHARS) {
      return res.status(400).json({ error: `The task is too long (max ${MAX_TASK_CHARS} characters).` });
    }
    if (lead !== "claude" && lead !== "openai") {
      return res.status(400).json({ error: "Lead must be Claude or ChatGPT." });
    }
    if (!config.mock && !config.openaiKey) {
      return res.status(400).json({ error: "OPENAI_API_KEY is not set. Add it to your .env file and restart." });
    }
    const requested = Number.isFinite(Number(maxRounds)) && maxRounds !== null && maxRounds !== ""
      ? Math.round(Number(maxRounds))
      : config.defaultRounds;
    const rounds = Math.min(10, Math.max(1, requested));

    const id = newRunId();
    const createdAt = new Date().toISOString();
    const run = { events: [], listeners: new Set(), pendingNotes: [], controller: new AbortController() };
    live.set(id, run);

    (async () => {
      let result;
      try {
        result = await runCollaboration({
        task: text,
        lead,
        maxRounds: rounds,
        providers: makeProviders(),
        prices: config.prices,
        spendCapUsd: config.spendCapUsd,
        signal: run.controller.signal,
        takeNotes: () => run.pendingNotes.splice(0),
        // The `done` event is sent after the run is saved, below.
        emit: (event) => { if (event.type !== "done") broadcast(run, event); },
        });
      } catch (err) {
        // Anything outside the orchestrator's own error handling (e.g. building the providers).
        result = { status: "error", final: null, turns: [], notes: [], totalUsd: 0, error: hideKeys(err?.message || err) };
      }
      try {
        await saveRun(config.runsDir, {
          id,
          task: text,
          lead,
          maxRounds: rounds,
          createdAt,
          models: { claude: config.claudeModel, openai: config.openaiModel },
          ...result,
        });
      } catch (err) {
        console.error(`Could not save run ${id}: ${err.message}`);
      }
      broadcast(run, { type: "done", ...result });
      for (const res of run.listeners) res.end();
      live.delete(id);
    })().catch((err) => {
      console.error(`Run ${id} failed unexpectedly: ${hideKeys(err?.message || err)}`);
      live.delete(id);
    });

    res.status(201).json({ id });
  });

  const openStream = (res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
  };

  app.get("/api/runs/:id/events", async (req, res) => {
    const run = live.get(req.params.id);
    if (run) {
      openStream(res);
      for (const event of run.events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      run.listeners.add(res);
      req.on("close", () => run.listeners.delete(res));
      return;
    }
    const saved = await getRun(config.runsDir, req.params.id);
    if (!saved) return res.status(404).json({ error: "No run with that id." });
    openStream(res);
    const { status, final, turns, notes, totalUsd, error } = saved;
    res.end(`data: ${JSON.stringify({ type: "done", status, final, turns, notes, totalUsd, error })}\n\n`);
  });

  const finishedOrMissing = async (id, res) => {
    const saved = await getRun(config.runsDir, id);
    if (saved) return res.status(409).json({ error: "This run has finished." });
    return res.status(404).json({ error: "No run with that id." });
  };

  app.post("/api/runs/:id/notes", async (req, res) => {
    const run = live.get(req.params.id);
    if (!run) return finishedOrMissing(req.params.id, res);
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text) return res.status(400).json({ error: "The note is empty." });
    if (text.length > MAX_NOTE_CHARS) {
      return res.status(400).json({ error: `The note is too long (max ${MAX_NOTE_CHARS} characters).` });
    }
    run.pendingNotes.push(text);
    res.status(202).json({ queued: true });
  });

  app.post("/api/runs/:id/stop", async (req, res) => {
    const run = live.get(req.params.id);
    if (!run) return finishedOrMissing(req.params.id, res);
    run.controller.abort();
    res.status(202).json({ stopping: true });
  });

  app.get("/api/runs", async (req, res) => res.json(await listRuns(config.runsDir)));

  app.get("/api/runs/:id", async (req, res) => {
    const saved = await getRun(config.runsDir, req.params.id);
    if (!saved) return res.status(404).json({ error: "No run with that id." });
    res.json(saved);
  });

  app.use("/api/studio", studioRoutes({ config, studio }), studioErrors);

  // Duet's page uses relative asset paths, so it needs the trailing slash.
  app.use((req, res, next) => (req.path === "/duet" ? res.redirect(301, "/duet/") : next()));
  app.use("/duet", express.static(path.join(publicDir, "duet")));
  app.use(express.static(path.join(publicDir, "studio")));
  return app;
}
