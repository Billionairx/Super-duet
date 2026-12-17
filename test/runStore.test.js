import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { newRunId, saveRun, listRuns, getRun } from "../src/runStore.js";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "duet-runs-"));

test("newRunId has a date-time prefix and a hex suffix", () => {
  assert.match(newRunId(), /^\d{8}-\d{6}-[0-9a-f]{4}$/);
});

test("saved runs are listed newest first and round-trip", async () => {
  const dir = path.join(await tmp(), "nested");
  const older = { id: "20261217-100000-aaaa", task: "x".repeat(300), createdAt: "2026-12-17T10:00:00.000Z", status: "approved", totalUsd: 0.1, turns: [] };
  const newer = { id: "20261217-110000-bbbb", task: "short", createdAt: "2026-12-17T11:00:00.000Z", status: "max_rounds", totalUsd: 0.2, turns: [] };
  await saveRun(dir, older);
  await saveRun(dir, newer);
  const list = await listRuns(dir);
  assert.deepEqual(list.map((r) => r.id), [newer.id, older.id]);
  assert.equal(list[1].task.length, 120);
  assert.deepEqual(Object.keys(list[0]).sort(), ["createdAt", "id", "status", "task", "totalUsd"]);
  assert.deepEqual(await getRun(dir, older.id), older);
});

test("getRun rejects ids that could escape the folder", async () => {
  const dir = await tmp();
  assert.equal(await getRun(dir, "../etc/passwd"), null);
  assert.equal(await getRun(dir, "does-not-exist"), null);
});

test("listRuns skips unreadable files and handles a missing folder", async () => {
  assert.deepEqual(await listRuns(path.join(os.tmpdir(), "duet-missing-" + Date.now())), []);
  const dir = await tmp();
  await fs.writeFile(path.join(dir, "broken.json"), "{not json");
  assert.deepEqual(await listRuns(dir), []);
});
