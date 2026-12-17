import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createApp } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { createMockProvider } from "../src/providers/mock.js";

const servers = [];
after(() => servers.forEach((s) => s.close()));

async function start({ env = {}, delayMs = 0, makeProviders } = {}) {
  const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), "duet-srv-"));
  const config = loadConfig({ MOCK: "1", RUNS_DIR: runsDir, ...env });
  const app = createApp({
    config,
    makeProviders: makeProviders ?? (() => ({
      claude: createMockProvider("claude", { delayMs }),
      openai: createMockProvider("openai", { delayMs }),
    })),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, runsDir, config };
}

const post = (url, body) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Read SSE events until `done` or `limit` events; abort afterwards.
async function readEvents(url, limit = Infinity) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  try {
    while (events.length < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let i;
      while ((i = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
        if (data) events.push(JSON.parse(data));
        if (events.length >= limit) break;
      }
      if (events.at(-1)?.type === "done") break;
    }
  } finally {
    controller.abort();
  }
  return events;
}

test("a run streams to completion and is saved to history", async () => {
  const { base } = await start();
  const res = await post(`${base}/api/runs`, { task: "Write a slogan", lead: "claude", maxRounds: 3 });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  const events = await readEvents(`${base}/api/runs/${id}/events`);
  assert.equal(events.at(-1).type, "done");
  assert.equal(events.at(-1).status, "approved");
  const list = await (await fetch(`${base}/api/runs`)).json();
  assert.equal(list[0].id, id);
  const saved = await (await fetch(`${base}/api/runs/${id}`)).json();
  assert.equal(saved.task, "Write a slogan");
  assert.equal(saved.final, "Draft 2 for the task.");
  // a finished run's events endpoint still answers with its outcome
  const again = await readEvents(`${base}/api/runs/${id}/events`);
  assert.equal(again.at(-1).type, "done");
});

test("reconnecting mid-run replays earlier events, then continues", async () => {
  const { base } = await start({ delayMs: 40 });
  const { id } = await (await post(`${base}/api/runs`, { task: "T", lead: "openai" })).json();
  const firstTwo = await readEvents(`${base}/api/runs/${id}/events`, 2);
  assert.equal(firstTwo.length, 2);
  const all = await readEvents(`${base}/api/runs/${id}/events`);
  assert.deepEqual(all.slice(0, 2), firstTwo);
  assert.equal(all.at(-1).type, "done");
});

test("notes are queued for a live run", async () => {
  const { base } = await start({ delayMs: 40 });
  const { id } = await (await post(`${base}/api/runs`, { task: "T" })).json();
  const res = await post(`${base}/api/runs/${id}/notes`, { text: "Make it rhyme" });
  assert.equal(res.status, 202);
  const events = await readEvents(`${base}/api/runs/${id}/events`);
  assert.ok(events.some((e) => e.type === "note" && e.text === "Make it rhyme"));
});

test("stop ends a live run", async () => {
  const { base } = await start({ delayMs: 40 });
  const { id } = await (await post(`${base}/api/runs`, { task: "T" })).json();
  assert.equal((await post(`${base}/api/runs/${id}/stop`, {})).status, 202);
  const events = await readEvents(`${base}/api/runs/${id}/events`);
  assert.equal(events.at(-1).status, "stopped");
  assert.equal((await post(`${base}/api/runs/${id}/stop`, {})).status, 409);
});

test("bad requests get clear errors", async () => {
  const { base } = await start();
  const empty = await post(`${base}/api/runs`, { task: "   " });
  assert.equal(empty.status, 400);
  assert.ok((await empty.json()).error);
  assert.equal((await post(`${base}/api/runs`, { task: "x".repeat(20001) })).status, 400);
  assert.equal((await post(`${base}/api/runs`, { task: "T", lead: "gemini" })).status, 400);
  assert.equal((await post(`${base}/api/runs/nope/notes`, { text: "hi" })).status, 404);
  assert.equal((await fetch(`${base}/api/runs/nope/events`)).status, 404);
  assert.equal((await fetch(`${base}/api/runs/nope`)).status, 404);

  const { id } = await (await post(`${base}/api/runs`, { task: "T" })).json();
  await readEvents(`${base}/api/runs/${id}/events`);
  const late = await post(`${base}/api/runs/${id}/notes`, { text: "too late" });
  assert.equal(late.status, 409);
  assert.match((await late.json()).error, /finished/);
});

test("rounds are clamped to 1-10", async () => {
  const { base } = await start();
  const { id } = await (await post(`${base}/api/runs`, { task: "T", maxRounds: 50 })).json();
  await readEvents(`${base}/api/runs/${id}/events`);
  const saved = await (await fetch(`${base}/api/runs/${id}`)).json();
  assert.equal(saved.maxRounds, 10);
  const r2 = await (await post(`${base}/api/runs`, { task: "T", maxRounds: 0 })).json();
  await readEvents(`${base}/api/runs/${r2.id}/events`);
  assert.equal((await (await fetch(`${base}/api/runs/${r2.id}`)).json()).maxRounds, 1);
});

test("real mode refuses to start without an OpenAI key", async () => {
  const { base } = await start({ env: { MOCK: "0" } });
  const res = await post(`${base}/api/runs`, { task: "T" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /OPENAI_API_KEY is not set/);
});

test("API keys never appear in responses or saved runs", async () => {
  const { base, runsDir } = await start({ env: { ANTHROPIC_API_KEY: "sk-ant-secret", OPENAI_API_KEY: "sk-oai-secret" } });
  const cfg = await (await fetch(`${base}/api/config`)).text();
  const { id } = await (await post(`${base}/api/runs`, { task: "T" })).json();
  await readEvents(`${base}/api/runs/${id}/events`);
  const file = await fs.readFile(path.join(runsDir, `${id}.json`), "utf8");
  for (const text of [cfg, file]) {
    assert.ok(!text.includes("sk-ant-secret"));
    assert.ok(!text.includes("sk-oai-secret"));
  }
});

test("requests from other websites' host names are refused", async () => {
  const { base } = await start();
  const { port } = new URL(base);
  const status = (host) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/runs", method: "GET", headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
  assert.equal(await status("evil.example:" + port), 403);
  assert.equal(await status("127.0.0.1:" + port), 200);
  assert.equal(await status("localhost:" + port), 200);
});

test("an unexpected failure starting a run ends it with an error instead of crashing", async () => {
  const { base } = await start({
    makeProviders: () => {
      throw new Error("boom");
    },
  });
  const { id } = await (await post(`${base}/api/runs`, { task: "T" })).json();
  const events = await readEvents(`${base}/api/runs/${id}/events`);
  assert.equal(events.at(-1).type, "done");
  assert.equal(events.at(-1).status, "error");
  assert.match(events.at(-1).error, /boom/);
  assert.equal((await fetch(`${base}/api/config`)).status, 200);
});
