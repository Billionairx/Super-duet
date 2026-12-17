import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSetup } from "../src/studio/setup.js";

function fakeRun(overrides = {}) {
  return async ({ cmd, args }) => {
    const key = `${cmd} ${args.join(" ")}`;
    if (key in overrides) return overrides[key];
    if (key === "claude auth status") return { code: 0, stdout: '{"loggedIn":true}', stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
}

const bins = { claudeBin: "claude", codexBin: "codex" };

test("everything present gives all four flags true", async () => {
  const r = await checkSetup({ ...bins, run: fakeRun() });
  assert.deepEqual(r, {
    claude: { installed: true, signedIn: true },
    codex: { installed: true, signedIn: true },
  });
});

test("loggedIn false means claude is not signed in", async () => {
  const run = fakeRun({ "claude auth status": { code: 0, stdout: '{"loggedIn":false}', stderr: "" } });
  const r = await checkSetup({ ...bins, run });
  assert.equal(r.claude.installed, true);
  assert.equal(r.claude.signedIn, false);
});

test("non-JSON auth output means not signed in", async () => {
  const run = fakeRun({ "claude auth status": { code: 0, stdout: "oops", stderr: "" } });
  assert.equal((await checkSetup({ ...bins, run })).claude.signedIn, false);
});

test("missing codex is neither installed nor signed in", async () => {
  const run = fakeRun({ "codex --version": { code: null, stdout: "", stderr: "codex: not found" } });
  const r = await checkSetup({ ...bins, run });
  assert.deepEqual(r.codex, { installed: false, signedIn: false });
  assert.equal(r.claude.installed, true);
});

test("codex login status failing means not signed in", async () => {
  const run = fakeRun({ "codex login status": { code: 1, stdout: "", stderr: "" } });
  const r = await checkSetup({ ...bins, run });
  assert.deepEqual(r.codex, { installed: true, signedIn: false });
});

test("each check uses a 15000 ms timeout", async () => {
  const seen = [];
  const run = async (o) => { seen.push(o.timeoutMs); return { code: 0, stdout: '{"loggedIn":true}', stderr: "" }; };
  await checkSetup({ ...bins, run });
  assert.ok(seen.length >= 4);
  assert.ok(seen.every((t) => t === 15000));
});
