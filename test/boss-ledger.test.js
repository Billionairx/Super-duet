import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLedger, startJob, recordCall } from "../src/boss/ledger.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));

test("readLedger on a missing file gives a fresh job", () => {
  const l = readLedger(path.join(tmp(), "nope.json"));
  assert.equal(l.spentUsd, 0);
  assert.equal(l.calls, 0);
});

test("readLedger on a broken file gives a fresh job", () => {
  const f = path.join(tmp(), "job.json");
  for (const text of ["{not json", "", '{"spentUsd":"lots"}']) {
    fs.writeFileSync(f, text);
    const l = readLedger(f);
    assert.equal(l.spentUsd, 0);
    assert.equal(l.calls, 0);
  }
});

test("recordCall adds up across calls", () => {
  const f = path.join(tmp(), "job.json");
  recordCall(f, 0.02);
  recordCall(f, 0.03);
  const l = readLedger(f);
  assert.ok(Math.abs(l.spentUsd - 0.05) < 1e-9);
  assert.equal(l.calls, 2);
});

test("startJob resets spend and keeps the title", () => {
  const f = path.join(tmp(), "sub", "job.json");
  recordCall(f, 0.02);
  recordCall(f, 0.03);
  const l = startJob(f, "Essay");
  assert.equal(l.spentUsd, 0);
  assert.equal(l.calls, 0);
  assert.equal(l.title, "Essay");
  assert.equal(readLedger(f).title, "Essay");
});
