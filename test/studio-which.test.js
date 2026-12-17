import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findExecutable } from "../src/studio/which.js";

const WINDOWS = process.platform === "win32";

// A temp folder holding one executable named `name` (`name.cmd` on Windows).
function binDir(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-which-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, WINDOWS ? `${name}.cmd` : name);
  fs.writeFileSync(file, WINDOWS ? "@echo off\r\n" : "#!/bin/sh\n");
  fs.chmodSync(file, 0o755);
  return { dir, file };
}

const envWith = (dirs) => ({ PATH: dirs.join(path.delimiter), PATHEXT: ".COM;.EXE;.BAT;.CMD" });

test("finds a command on PATH and gives its absolute path", (t) => {
  const empty = binDir(t, "other-tool");
  const { dir, file } = binDir(t, "my-tool");
  assert.equal(findExecutable("my-tool", { env: envWith([empty.dir, dir]) }), file);
});

test("the first folder on PATH wins", (t) => {
  const first = binDir(t, "my-tool");
  const second = binDir(t, "my-tool");
  assert.equal(findExecutable("my-tool", { env: envWith([first.dir, second.dir]) }), first.file);
});

test("a command that isn't on PATH keeps its bare name", (t) => {
  const { dir } = binDir(t, "other-tool");
  assert.equal(findExecutable("my-tool", { env: envWith([dir]) }), "my-tool");
  assert.equal(findExecutable("my-tool", { env: {} }), "my-tool");
});

test("the current folder and relative PATH entries are never searched", (t) => {
  const { dir } = binDir(t, "my-tool");
  const cwd = process.cwd();
  process.chdir(dir);
  // Leave the folder before cleanup deletes it: Windows can't delete the current folder.
  try {
    assert.equal(findExecutable("my-tool", { env: envWith(["", ".", "relative"]) }), "my-tool");
  } finally {
    process.chdir(cwd);
  }
});

test("a path given with folders is made absolute, not searched", (t) => {
  const { file } = binDir(t, "my-tool");
  assert.equal(findExecutable(file, { env: {} }), file);
  assert.equal(findExecutable(path.join("some", "tool"), { env: {} }), path.resolve("some", "tool"));
});

test("a folder with the command's name is not a match", (t) => {
  const { dir } = binDir(t, "other-tool");
  fs.mkdirSync(path.join(dir, WINDOWS ? "my-tool.cmd" : "my-tool"));
  assert.equal(findExecutable("my-tool", { env: envWith([dir]) }), "my-tool");
});

test("POSIX: a file without execute permission is not a match", { skip: WINDOWS }, (t) => {
  const { dir, file } = binDir(t, "my-tool");
  fs.chmodSync(file, 0o644);
  assert.equal(findExecutable("my-tool", { env: envWith([dir]) }), "my-tool");
});

test("a PATH folder wrapped in double quotes is still searched", (t) => {
  const { dir, file } = binDir(t, "my-tool");
  assert.equal(findExecutable("my-tool", { env: envWith([`"${dir}"`]) }), file);
});
