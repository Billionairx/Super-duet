import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { readStudioJson, createAppRunner } from "../src/studio/appRunner.js";

const nodeCmd = `"${process.execPath}"`;

const SERVER =
  "require('http').createServer((req,res)=>res.end(String(process.pid)))" +
  ".listen(Number(process.env.PORT),'127.0.0.1');";

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1");
    // On Windows a refused loopback connect is retried for ~2 s; a local listener answers in ms.
    sock.setTimeout(300, () => { sock.destroy(); resolve(false); });
    sock.on("connect", () => { sock.destroy(); resolve(true); });
    sock.on("error", () => resolve(false));
  });
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
}

// One cleanup per test: stop the apps first, then delete their folders.
// Windows refuses to delete a folder a running app is using, and a leftover app
// keeps the test process from exiting.
const cleanups = new WeakMap();
function cleanupFor(t) {
  if (!cleanups.has(t)) {
    const c = { runners: [], dirs: [] };
    cleanups.set(t, c);
    t.after(async () => {
      await Promise.all(c.runners.map((r) => r.stopAll()));
      for (const dir of c.dirs) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });
  }
  return cleanups.get(t);
}

// A temp app folder with server.js and (unless studio is null) a studio.json.
function makeApp(t, { server = SERVER, studio } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio app-"));
  cleanupFor(t).dirs.push(dir);
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"commonjs"}');
  fs.writeFileSync(path.join(dir, "server.js"), server);
  if (studio !== null) {
    const text = typeof studio === "string" ? studio : JSON.stringify(studio);
    fs.writeFileSync(path.join(dir, "studio.json"), text);
  }
  return dir;
}

function makeRunner(t, opts) {
  const runner = createAppRunner(opts);
  cleanupFor(t).runners.push(runner);
  return runner;
}

test("readStudioJson: a missing file gives the exact missing-file error", (t) => {
  const dir = makeApp(t, { studio: null });
  assert.deepEqual(readStudioJson(dir), {
    ok: false,
    error: "The app has no studio.json, so Studio doesn't know how to start it.",
  });
});

test("readStudioJson: an empty start or a low port is invalid", (t) => {
  const dir = makeApp(t, { studio: { start: "", port: 80 } });
  const r = readStudioJson(dir);
  assert.equal(r.ok, false);
  assert.match(r.error, /^studio\.json is invalid/);
});

test("readStudioJson: bad JSON, a non-integer port and a port above 65535 are invalid", (t) => {
  for (const studio of ["{not json", { start: "node server.js", port: 4100.5 }, { start: "node server.js", port: "4100" }, { start: "node server.js", port: 70000 }]) {
    const r = readStudioJson(makeApp(t, { studio }));
    assert.equal(r.ok, false, JSON.stringify(studio));
    assert.match(r.error, /^studio\.json is invalid: ./);
  }
});

test("readStudioJson: a good file gives start, port and test", (t) => {
  const dir = makeApp(t, { studio: { start: "node server.js", port: 4100, test: "npm test" } });
  assert.deepEqual(readStudioJson(dir), { ok: true, start: "node server.js", port: 4100, test: "npm test" });
  const noTest = makeApp(t, { studio: { start: "node server.js", port: 4100 } });
  assert.deepEqual(readStudioJson(noTest), { ok: true, start: "node server.js", port: 4100 });
});

test("check: a good server is ok, and is stopped afterwards", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, { studio: { start: `${nodeCmd} server.js`, port } });
  const r = await makeRunner(t).check(dir);
  assert.deepEqual(r, { ok: true, testOutput: "" });
  assert.equal(await portOpen(port), false, "the app's port is closed after the check");
});

test("check: a missing studio.json fails with the missing-file error", async (t) => {
  const dir = makeApp(t, { studio: null });
  const r = await makeRunner(t).check(dir);
  assert.equal(r.ok, false);
  assert.equal(r.error, "The app has no studio.json, so Studio doesn't know how to start it.");
});

test("check: a server that exits at once fails within 5 s with its last error line", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, {
    server: "console.error('first');console.error('boom');process.exit(1)",
    studio: { start: `${nodeCmd} server.js`, port },
  });
  const t0 = Date.now();
  const r = await makeRunner(t).check(dir);
  assert.equal(r.ok, false);
  assert.equal(r.error, "The app stopped right away: boom");
  assert.ok(Date.now() - t0 < 5000);
});

test("check: a server that never listens fails within 4 s", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, {
    server: "setInterval(()=>{},1000)",
    studio: { start: `${nodeCmd} server.js`, port },
  });
  const t0 = Date.now();
  const r = await makeRunner(t, { startTimeoutMs: 1500 }).check(dir);
  assert.equal(r.ok, false);
  assert.match(r.error, /didn't open port/);
  assert.equal(r.error, `The app didn't open port ${port} within 1.5 seconds.`);
  assert.ok(Date.now() - t0 < 4000);
});

test("check: a port already in use by another program fails at once", async (t) => {
  const blocker = net.createServer();
  await new Promise((res) => blocker.listen(0, "127.0.0.1", res));
  t.after(() => blocker.close());
  const { port } = blocker.address();
  const dir = makeApp(t, { studio: { start: `${nodeCmd} server.js`, port } });
  const t0 = Date.now();
  const r = await makeRunner(t).check(dir);
  assert.equal(r.ok, false);
  assert.equal(r.error, `Port ${port} is already in use by another program.`);
  assert.ok(Date.now() - t0 < 2000);
});

test("check: the test command's output is kept, and a failing test does not fail the check", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, {
    studio: {
      start: `${nodeCmd} server.js`,
      port,
      test: `${nodeCmd} -e "console.log('3 passing');console.error('1 failing');process.exit(1)"`,
    },
  });
  const r = await makeRunner(t).check(dir);
  assert.equal(r.ok, true);
  assert.match(r.testOutput, /3 passing/);
  assert.match(r.testOutput, /1 failing/);
});

test("check: only the last 20000 characters of test output are kept", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, {
    studio: { start: `${nodeCmd} server.js`, port, test: `${nodeCmd} -e "process.stdout.write('a'.repeat(30000)+'END')"` },
  });
  const r = await makeRunner(t).check(dir);
  assert.equal(r.testOutput.length, 20000);
  assert.ok(r.testOutput.endsWith("END"));
});

test("open: gives a url that answers 200, reuses the running app, and stopAll closes it", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, { studio: { start: `${nodeCmd} server.js`, port } });
  const runner = makeRunner(t);
  const r = await runner.open("p1", dir);
  assert.deepEqual(r, { ok: true, url: `http://127.0.0.1:${port}` });
  const first = await get(r.url);
  assert.equal(first.status, 200);

  const again = await runner.open("p1", dir);
  assert.deepEqual(again, r);
  assert.equal((await get(r.url)).body, first.body, "the same app process answers");

  await runner.stopAll();
  assert.equal(await portOpen(port), false, "the port is closed after stopAll");
});

test("open: starts a fresh app when the previous one has died", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, { studio: { start: `${nodeCmd} server.js`, port } });
  const runner = makeRunner(t);
  const r = await runner.open("p1", dir);
  const pid = Number((await get(r.url)).body);
  process.kill(pid, "SIGKILL");
  await new Promise((res) => setTimeout(res, 300));

  const again = await runner.open("p1", dir);
  assert.equal(again.ok, true);
  const res = await get(again.url);
  assert.equal(res.status, 200);
  assert.notEqual(Number(res.body), pid);
});

test("open: reports a studio.json error", async (t) => {
  const dir = makeApp(t, { studio: { start: "node server.js", port: 80 } });
  const r = await makeRunner(t).open("p1", dir);
  assert.equal(r.ok, false);
  assert.match(r.error, /^studio\.json is invalid/);
});

test("check: stops the project's open app first instead of reporting its port as busy", async (t) => {
  const port = await freePort();
  const dir = makeApp(t, { studio: { start: `${nodeCmd} server.js`, port } });
  const runner = makeRunner(t);
  assert.equal((await runner.open("p1", dir)).ok, true);
  const r = await runner.check(dir);
  assert.deepEqual(r, { ok: true, testOutput: "" });
});

test("open and check at once on one app never start two copies, and each result is true", async (t) => {
  const port = await freePort();
  // Listens after 300 ms, so a second copy started meanwhile would crash with EADDRINUSE.
  const server =
    "const fs=require('fs');setTimeout(()=>require('http').createServer((q,s)=>s.end(String(process.pid)))" +
    ".on('error',(e)=>{fs.appendFileSync('log.txt','crash '+e.code+'\\n');process.exit(1)})" +
    ".listen(Number(process.env.PORT),'127.0.0.1',()=>fs.appendFileSync('log.txt','listen\\n')),300)";
  const dir = makeApp(t, { server, studio: { start: `${nodeCmd} server.js`, port } });
  const runner = makeRunner(t);
  const [o, c] = await Promise.all([runner.open("p1", dir), runner.check(dir)]);
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.equal(c.ok, true, JSON.stringify(c));
  const log = fs.readFileSync(path.join(dir, "log.txt"), "utf8");
  assert.doesNotMatch(log, /crash/, "no second copy was started on the same port");
});

test("check: an app that exited fails even if something else then answers on its port", async (t) => {
  const port = await freePort();
  // The start command leaves a detached server on the port, then exits with an error.
  const server =
    "const c=require('child_process').spawn(process.execPath,['-e'," +
    "\"require('http').createServer().listen(Number(process.env.PORT),'127.0.0.1')\"]," +
    "{detached:true,stdio:'ignore',cwd:require('os').tmpdir()});c.unref();" +
    // The server runs outside the app folder: on Windows a process's working folder can't be deleted.
    "require('fs').writeFileSync('pid.txt',String(c.pid));" +
    "setTimeout(()=>{console.error('launcher gone');process.exit(1)},400)";
  const dir = makeApp(t, { server, studio: { start: `${nodeCmd} server.js`, port } });
  const r = await makeRunner(t).check(dir);
  try { process.kill(Number(fs.readFileSync(path.join(dir, "pid.txt"), "utf8")), "SIGKILL"); } catch {}
  assert.equal(r.ok, false);
  assert.equal(r.error, "The app stopped right away: launcher gone");
});
