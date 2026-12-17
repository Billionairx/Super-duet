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

test("a write that dies half-way leaves the old ledger intact", () => {
  const dir = tmp();
  const f = path.join(dir, "job.json");
  recordCall(f, 0.5);
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = (file, data, ...rest) => {
    realWrite(file, String(data).slice(0, 10), ...rest); // half-written, then the process "crashes"
    throw new Error("crash");
  };
  try {
    assert.throws(() => recordCall(f, 0.25), /crash/);
  } finally {
    fs.writeFileSync = realWrite;
  }
  const l = readLedger(f);
  assert.ok(Math.abs(l.spentUsd - 0.5) < 1e-9);
  assert.equal(l.calls, 1);
});

test("ledger writes leave no temp files behind", () => {
  const dir = tmp();
  const f = path.join(dir, "job.json");
  startJob(f, "x");
  recordCall(f, 0.1);
  assert.deepEqual(fs.readdirSync(dir), ["job.json"]);
});
