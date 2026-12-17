import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initRepo, commitAll, head, changedFiles } from "../src/studio/git.js";

test("git helper inits, commits and lists changes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-git-"));
  initRepo(dir);
  const first = head(dir);
  assert.match(first, /^[0-9a-f]{40}$/);
  assert.match(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), /node_modules\//);
  fs.writeFileSync(path.join(dir, "a.txt"), "hi");
  const second = commitAll(dir, "add a");
  assert.match(second, /^[0-9a-f]{40}$/);
  assert.notEqual(second, first);
  assert.ok(changedFiles(dir, first).includes("a.txt"));
  assert.equal(commitAll(dir, "nothing"), null);
  assert.deepEqual(changedFiles(dir, second), []);
});
