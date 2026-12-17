import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/studio/store.js";

function tmpStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-store-"));
  return { root, store: createStore(root) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("createProject titles from the first line and makes both folders", () => {
  const { store } = tmpStore();
  const p = store.createProject("Build a salon booking app\nwith reminders");
  assert.equal(p.title, "Build a salon booking app");
  assert.match(p.id, /^build-a-salon-booking-app-[0-9a-f]{4}$/);
  assert.ok(fs.statSync(p.appDir).isDirectory());
  assert.ok(fs.statSync(p.dataDir).isDirectory());
  assert.equal(path.basename(p.appDir), "app");
  assert.equal(path.basename(p.dataDir), "studio");
});

test("unsafe titles give a safe folder name", () => {
  const { root, store } = tmpStore();
  const p = store.createProject("🚀/../" + "x".repeat(500));
  assert.match(p.id, /^[a-z0-9-]{1,45}$/);
  assert.equal(path.dirname(p.appDir), path.join(root, p.id));
  assert.ok(p.title.length <= 60);
  const q = store.createProject("🚀🚀");
  assert.match(q.id, /^project-[0-9a-f]{4}$/);
});

test("timeline round-trips and skips a corrupted line", () => {
  const { store } = tmpStore();
  const p = store.createProject("t");
  const e = store.appendEvent(p.id, { type: "a", n: 1 });
  assert.ok(e.at);
  store.appendEvent(p.id, { type: "b" });
  fs.appendFileSync(path.join(p.dataDir, "timeline.jsonl"), "{not json\n");
  store.appendEvent(p.id, { type: "c" });
  assert.deepEqual(store.readTimeline(p.id).map((x) => x.type), ["a", "b", "c"]);
});

test("state round-trips and a missing state is null", () => {
  const { store } = tmpStore();
  const p = store.createProject("t");
  assert.equal(store.loadState(p.id), null);
  store.saveState(p.id, { step: 2, list: [1] });
  assert.deepEqual(store.loadState(p.id), { step: 2, list: [1] });
  assert.deepEqual(fs.readdirSync(p.dataDir).filter((f) => f.endsWith(".tmp")), []);
});

test("getProject rejects bad ids and unknown projects", () => {
  const { store } = tmpStore();
  assert.equal(store.getProject("../etc"), null);
  assert.equal(store.getProject("nope-1234"), null);
  const p = store.createProject("Hello");
  const g = store.getProject(p.id);
  assert.equal(g.title, "Hello");
  assert.equal(g.status, "running");
  assert.equal(g.appDir, p.appDir);
});

test("listProjects is newest first and setStatus bumps updatedAt", async () => {
  const { store } = tmpStore();
  const a = store.createProject("first");
  await sleep(5);
  const b = store.createProject("second");
  assert.deepEqual(store.listProjects().map((x) => x.id), [b.id, a.id]);
  await sleep(5);
  store.setStatus(a.id, "done");
  const list = store.listProjects();
  assert.deepEqual(list.map((x) => x.id), [a.id, b.id]);
  assert.equal(list[0].status, "done");
  assert.ok(list[0].updatedAt);
});

test("docs are read and written by safe names only", () => {
  const { store } = tmpStore();
  const p = store.createProject("t");
  assert.equal(store.readDoc(p.id, "plan.md"), null);
  store.saveDoc(p.id, "plan.md", "# Plan");
  assert.equal(store.readDoc(p.id, "plan.md"), "# Plan");
  assert.throws(() => store.saveDoc(p.id, "../x.md", "no"));
  assert.throws(() => store.readDoc(p.id, "../x.md"));
});
