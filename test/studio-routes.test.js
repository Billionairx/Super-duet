import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createApp } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { createStudio } from "../src/studio/routes.js";

const READY = { claude: { installed: true, signedIn: true }, codex: { installed: true, signedIn: true } };
const BUSY = "Studio is still working on this project. Wait, or press Stop.";

// A server on a free port with its own temp Studio folder. Cleanup stops runs and apps
// before deleting the folder, because Windows won't delete a folder a running app uses.
// `checkSetup: null` keeps createStudio's own; `options` go to createStudio.
async function start(t, { env = {}, checkSetup = async () => READY, options, change = (s) => s } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-routes-"));
  const config = loadConfig({ MOCK: "1", STUDIO_DIR: root, ...env }, []);
  const made = createStudio(config, options);
  const studio = change(checkSetup ? { ...made, checkSetup } : made);
  const app = createApp({ config, studio });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const running = studio.store.listProjects().filter((p) => studio.runner.isRunning(p.id));
    await Promise.all(running.map((p) => studio.runner.stop(p.id).catch(() => {})));
    await studio.appRunner.stopAll();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, root, studio, api: `${base}/api/studio` };
}

const post = (url, body = {}, headers = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

// A process runner that records every call and answers like a signed-in CLI.
function recordingRun() {
  const calls = [];
  const run = async (opts) => {
    calls.push(opts);
    return { code: 0, stdout: '{"loggedIn":true}', stderr: "", killed: false };
  };
  return { calls, run };
}

async function waitFor(fn, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function getProject(api, id) {
  return (await fetch(`${api}/projects/${id}`)).json();
}

// Waits until the project's run has settled and returns its status.
async function settled(api, id, studio) {
  await waitFor(() => !studio.runner.isRunning(id));
  return (await getProject(api, id)).project.status;
}

async function newProject(api, prompt = "Build a todo app") {
  const res = await post(`${api}/projects`, { prompt });
  assert.equal(res.status, 201);
  return (await res.json()).id;
}

// The file names in a zip, read from its central directory.
function zipNames(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, "the zip has an end-of-central-directory record");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    names.push(buf.toString("utf8", at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return names.sort();
}

function rawStatus(base, urlPath, host) {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: urlPath, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

test("the Studio page is at / and Duet is at /duet/", async (t) => {
  const { base } = await start(t);
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  assert.match(await home.text(), /Super-duet Studio/);

  const duet = await fetch(`${base}/duet/`);
  assert.equal(duet.status, 200);
  assert.match(await duet.text(), /<title>Duet<\/title>/);
  assert.equal((await fetch(`${base}/duet/app.js`)).status, 200);
  assert.equal((await fetch(`${base}/duet/style.css`)).status, 200);

  const redirect = await fetch(`${base}/duet`, { redirect: "manual" });
  assert.ok([301, 302].includes(redirect.status), `status ${redirect.status}`);
  assert.equal(redirect.headers.get("location"), "/duet/");
});

test("requests from other websites' host names are refused", async (t) => {
  const { base } = await start(t);
  assert.equal(await rawStatus(base, "/api/studio/projects", "evil.example"), 403);
  assert.equal(await rawStatus(base, "/", "evil.example"), 403);
  assert.equal(await rawStatus(base, "/api/studio/projects", "127.0.0.1"), 200);
});

test("setup: mock mode reports everything ready without checking", async (t) => {
  let called = false;
  const { api } = await start(t, {
    checkSetup: async () => {
      called = true;
      return READY;
    },
  });
  const body = await (await fetch(`${api}/setup`)).json();
  assert.deepEqual(body, { ...READY, mock: true });
  assert.equal(called, false);
});

test("setup: real mode reports what checkSetup found", async (t) => {
  const found = { claude: { installed: true, signedIn: false }, codex: { installed: false, signedIn: false } };
  const { api } = await start(t, { env: { MOCK: "0" }, checkSetup: async () => found });
  assert.deepEqual(await (await fetch(`${api}/setup`)).json(), { ...found, mock: false });
});

test("a new project builds in the background to done, then shows its files", async (t) => {
  const { api, studio } = await start(t);
  const id = await newProject(api);
  assert.match(id, /^build-a-todo-app-[0-9a-f]{4}$/);

  const status = await waitFor(async () => {
    const s = (await getProject(api, id)).project.status;
    return s === "done" ? s : null;
  });
  assert.equal(status, "done");
  await settled(api, id, studio);

  const body = await getProject(api, id);
  assert.deepEqual(Object.keys(body).sort(), ["project", "state", "timeline"]);
  assert.equal(body.project.id, id);
  assert.equal(body.project.title, "Build a todo app");
  assert.deepEqual(Object.keys(body.state).sort(), ["openIssues", "paused", "pendingQuestion", "phase", "round"]);
  assert.equal(body.state.phase, "done");
  assert.equal(body.state.round, 2);
  assert.equal(body.timeline[0].step, "prompt");
  assert.equal(body.timeline[0].detail, "Build a todo app");

  const list = await (await fetch(`${api}/projects`)).json();
  assert.deepEqual(list.map((p) => [p.id, p.status]), [[id, "done"]]);

  const files = await (await fetch(`${api}/projects/${id}/files`)).json();
  const names = files.map((f) => f.path);
  assert.deepEqual(names, [".gitignore", "README.md", "index.html", "server.js", "studio.json"]);
  assert.ok(files.every((f) => Number.isInteger(f.size) && f.size > 0));

  const file = await fetch(`${api}/projects/${id}/file?path=index.html`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-type"), /^text\/plain/);
  assert.match(await file.text(), /Starter app/);
});

test("a prompt with quotes, newlines and shell characters is stored unchanged", async (t) => {
  const { api, studio } = await start(t);
  const prompt = `Build "Tom's" app\nwith $HOME, \`ls\` & more`;
  const id = await newProject(api, prompt);
  await settled(api, id, studio);
  const { timeline } = await getProject(api, id);
  assert.equal(timeline[0].detail, prompt);
});

test("new project: empty, too long, or setup unfinished", async (t) => {
  const { api } = await start(t);
  const empty = await post(`${api}/projects`, { prompt: "   " });
  assert.equal(empty.status, 400);
  assert.deepEqual(await empty.json(), { error: "Please describe the app you want." });
  assert.equal((await post(`${api}/projects`, {})).status, 400);
  const long = await post(`${api}/projects`, { prompt: "x".repeat(20001) });
  assert.equal(long.status, 400);
  assert.match((await long.json()).error, /20000/);
});

test("a project folder that can't be made gives a plain 500, and the server keeps going", async (t) => {
  const { api } = await start(t, {
    change: (studio) => ({
      ...studio,
      store: {
        ...studio.store,
        createProject() {
          throw new Error("disk full");
        },
      },
    }),
  });
  const logged = t.mock.method(console, "error", () => {});
  const res = await post(`${api}/projects`, { prompt: "Build a todo app" });
  assert.equal(res.status, 500);
  assert.equal(logged.mock.callCount(), 1);
  const { error } = await res.json();
  assert.equal(error, "Studio ran into an unexpected problem. Try again, or restart Studio.");
  assert.match(logged.mock.calls[0].arguments.join(" "), /disk full/, "the details go to the terminal");
  assert.equal((await fetch(`${api}/projects`)).status, 200);
});

test("new project: real mode refuses until setup is finished, naming what's missing", async (t) => {
  const { api, root } = await start(t, {
    env: { MOCK: "0" },
    checkSetup: async () => ({ claude: { installed: true, signedIn: true }, codex: { installed: true, signedIn: false } }),
  });
  const res = await post(`${api}/projects`, { prompt: "Build a todo app" });
  assert.equal(res.status, 409);
  const { error } = await res.json();
  assert.match(error, /^Finish setup first: .*\.$/);
  assert.match(error, /Codex/);
  assert.match(error, /not signed in/);
  assert.doesNotMatch(error, /Claude/);
  assert.deepEqual(fs.readdirSync(root), [], "no project folder is made");
});

test("new project: the setup error names both tools when both are missing", async (t) => {
  const { api } = await start(t, {
    env: { MOCK: "0" },
    checkSetup: async () => ({ claude: { installed: false, signedIn: false }, codex: { installed: true, signedIn: false } }),
  });
  const res = await post(`${api}/projects`, { prompt: "Build a todo app" });
  assert.equal(res.status, 409);
  assert.equal(
    (await res.json()).error,
    "Finish setup first: Claude Code is not installed, and Codex is not signed in.",
  );
});

test("messages while running are refused; stop, then resume to done", async (t) => {
  const { api, studio } = await start(t, { env: { MOCK_DELAY_MS: "300" } });
  const id = await newProject(api);

  const busy = await post(`${api}/projects/${id}/messages`, { text: "Make it blue" });
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { error: BUSY });
  assert.equal((await post(`${api}/projects/${id}/resume`)).status, 409);
  assert.equal((await post(`${api}/projects/${id}/another-round`)).status, 409);

  assert.equal((await post(`${api}/projects/${id}/stop`)).status, 202);
  assert.equal(await settled(api, id, studio), "stopped");
  const again = await post(`${api}/projects/${id}/stop`);
  assert.equal(again.status, 409);
  assert.ok((await again.json()).error);

  assert.equal((await post(`${api}/projects/${id}/resume`)).status, 202);
  assert.equal(await settled(api, id, studio), "done");
});

test("a message after a finished run starts a change request", async (t) => {
  const { api, studio } = await start(t);
  const id = await newProject(api);
  assert.equal(await settled(api, id, studio), "done");

  assert.equal((await post(`${api}/projects/${id}/messages`, { text: "  " })).status, 400);
  const res = await post(`${api}/projects/${id}/messages`, { text: "Make it blue" });
  assert.equal(res.status, 202);
  assert.equal(await settled(api, id, studio), "done");
  const { timeline } = await getProject(api, id);
  const prompts = timeline.filter((e) => e.step === "prompt").map((e) => e.detail);
  assert.deepEqual(prompts, ["Build a todo app", "Make it blue"]);
});

test("a message answers a pending question", async (t) => {
  const { api, studio } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  studio.store.saveState(id, {
    request: "Build a todo app",
    kind: "new",
    phase: "build",
    round: 0,
    checkRetries: 0,
    claudeSession: null,
    pendingQuestion: "Which colour?",
    paused: null,
    openIssues: null,
    plan: "1. Pages",
    testOutput: null,
    pendingAnswer: null,
  });
  studio.store.setStatus(id, "needs_you");

  const before = await getProject(api, id);
  assert.equal(before.state.pendingQuestion, "Which colour?");
  assert.equal("pendingAnswer" in before.state, false);

  assert.equal((await post(`${api}/projects/${id}/messages`, { text: "Blue" })).status, 202);
  assert.equal(await settled(api, id, studio), "done");
  const { timeline } = await getProject(api, id);
  assert.ok(timeline.some((e) => e.step === "answer" && e.detail === "Blue"));
});

test("events stream the run live", async (t) => {
  const { api, studio } = await start(t, { env: { MOCK_DELAY_MS: "100" } });
  const id = await newProject(api);
  const controller = new AbortController();
  const res = await fetch(`${api}/projects/${id}/events`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const messages = [];
  try {
    while (!messages.some((m) => m.type === "status" && m.status !== "running")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      let i;
      while ((i = text.indexOf("\n\n")) !== -1) {
        const block = text.slice(0, i);
        text = text.slice(i + 2);
        const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
        if (data) messages.push(JSON.parse(data));
      }
    }
  } finally {
    controller.abort();
  }
  assert.ok(messages.some((m) => m.type === "event" && m.event.step === "build"));
  assert.ok(messages.some((m) => m.type === "activity"));
  assert.deepEqual(messages.at(-1), { type: "status", status: "done" });
  await settled(api, id, studio);
});

test("file view refuses paths outside the app folder", async (t) => {
  const { api, studio } = await start(t);
  const id = await newProject(api);
  await settled(api, id, studio);
  const { appDir } = studio.store.getProject(id);
  for (const p of ["../studio/state.json", "/etc/passwd", "..", "", "sub/../../studio/project.json", path.join(appDir, "index.html")]) {
    const res = await fetch(`${api}/projects/${id}/file?path=${encodeURIComponent(p)}`);
    assert.equal(res.status, 400, `path ${JSON.stringify(p)}`);
    assert.ok((await res.json()).error);
  }
  assert.equal((await fetch(`${api}/projects/${id}/file`)).status, 400);
  assert.equal((await fetch(`${api}/projects/${id}/file?path=missing.txt`)).status, 404);

  fs.writeFileSync(path.join(appDir, "big.txt"), "x".repeat(500 * 1024 + 1));
  assert.equal((await fetch(`${api}/projects/${id}/file?path=big.txt`)).status, 413);
  fs.writeFileSync(path.join(appDir, "..notes.txt"), "dots");
  assert.equal(await (await fetch(`${api}/projects/${id}/file?path=..notes.txt`)).text(), "dots");
  fs.mkdirSync(path.join(appDir, "lib"));
  fs.writeFileSync(path.join(appDir, "lib", "util.js"), "module.exports = 1;\n");
  const nested = await fetch(`${api}/projects/${id}/file?path=lib/util.js`);
  assert.equal(nested.status, 200);
  assert.equal(await nested.text(), "module.exports = 1;\n");
  assert.equal((await fetch(`${api}/projects/${id}/file?path=lib`)).status, 404);
});

test("files and file view never follow a file symlink out of the app folder", async (t) => {
  const { api, studio, root } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  const { appDir } = studio.store.getProject(id);
  const secret = path.join(root, "secret.txt");
  fs.writeFileSync(secret, "top secret");
  try {
    fs.symlinkSync(secret, path.join(appDir, "link.txt"));
  } catch (err) {
    if (err.code === "EPERM") return t.skip("file symlinks need extra rights here");
    throw err;
  }
  fs.writeFileSync(path.join(appDir, "ok.txt"), "fine");

  const files = await (await fetch(`${api}/projects/${id}/files`)).json();
  assert.deepEqual(files.map((f) => f.path), ["ok.txt"]);
  const res = await fetch(`${api}/projects/${id}/file?path=link.txt`);
  assert.equal(res.status, 400);
  assert.doesNotMatch(await res.text(), /top secret/);
});

// Junctions need no extra rights on Windows, so this runs everywhere.
test("files and file view never follow a directory link (junction) out of the app folder", async (t) => {
  const { api, studio, root } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  const { appDir } = studio.store.getProject(id);
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "top secret");
  fs.symlinkSync(outside, path.join(appDir, "linkdir"), "junction");
  fs.writeFileSync(path.join(appDir, "ok.txt"), "fine");

  const files = await (await fetch(`${api}/projects/${id}/files`)).json();
  assert.deepEqual(files.map((f) => f.path), ["ok.txt"]);
  for (const p of ["linkdir/secret.txt", "linkdir\\secret.txt"]) {
    const res = await fetch(`${api}/projects/${id}/file?path=${encodeURIComponent(p)}`);
    assert.ok([400, 404].includes(res.status), `${p}: ${res.status}`);
    assert.doesNotMatch(await res.text(), /top secret/);
  }
  const zip = Buffer.from(await (await fetch(`${api}/projects/${id}/download`)).arrayBuffer());
  assert.deepEqual(zipNames(zip), ["ok.txt"]);
});

test("file view: Windows-style paths never reach outside the app folder, on any system", async (t) => {
  const { api, studio } = await start(t);
  const id = await newProject(api);
  await settled(api, id, studio);
  const { appDir, dataDir } = studio.store.getProject(id);
  const stateText = fs.readFileSync(path.join(dataDir, "state.json"), "utf8");
  assert.ok(fs.existsSync(path.join(appDir, "index.html")));
  for (const p of ["..\\studio\\state.json", "\\\\server\\share\\x", "C:foo", "C:\\Windows\\win.ini", "\\studio\\state.json", "app\\..\\..\\studio\\state.json"]) {
    const res = await fetch(`${api}/projects/${id}/file?path=${encodeURIComponent(p)}`);
    assert.ok([400, 404].includes(res.status), `${JSON.stringify(p)}: ${res.status}`);
    const body = await res.text();
    assert.ok(!body.includes(stateText.slice(0, 40)), `${JSON.stringify(p)} returned the state file`);
    assert.ok(JSON.parse(body).error);
  }
  for (const p of ["\\\\server\\share\\x", "C:\\Windows\\win.ini"]) {
    assert.equal((await fetch(`${api}/projects/${id}/file?path=${encodeURIComponent(p)}`)).status, 400, p);
  }
});

test("files list skips .git and node_modules at any depth, with / separators, sorted", async (t) => {
  const { api, studio } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  const { appDir } = studio.store.getProject(id);
  const write = (rel, text = "x") => {
    fs.mkdirSync(path.dirname(path.join(appDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(appDir, rel), text);
  };
  write("b.js");
  write("a/z.js", "zz");
  write("a/node_modules/dep/index.js");
  write("node_modules/dep/index.js");
  write(".git/config");
  write("a/.git/HEAD");
  write("A.txt");
  const files = await (await fetch(`${api}/projects/${id}/files`)).json();
  assert.deepEqual(files, [
    { path: "A.txt", size: 1 },
    { path: "a/z.js", size: 2 },
    { path: "b.js", size: 1 },
  ]);
});

test("download is a zip of the app without .git or node_modules", async (t) => {
  const { api, studio } = await start(t);
  const id = await newProject(api);
  await settled(api, id, studio);
  const { appDir } = studio.store.getProject(id);
  fs.mkdirSync(path.join(appDir, "node_modules", "dep"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "node_modules", "dep", "index.js"), "1");
  fs.mkdirSync(path.join(appDir, "public"));
  fs.writeFileSync(path.join(appDir, "public", "app.js"), "2");

  const res = await fetch(`${api}/projects/${id}/download`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/zip");
  assert.equal(res.headers.get("content-disposition"), `attachment; filename="${id}.zip"`);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.toString("latin1", 0, 2), "PK");
  assert.deepEqual(zipNames(buf), [".gitignore", "README.md", "index.html", "public/app.js", "server.js", "studio.json"]);
});

test("open starts the app and gives its address", async (t) => {
  const { api, studio } = await start(t);
  const id = await newProject(api);
  await settled(api, id, studio);
  const res = await post(`${api}/projects/${id}/open`);
  assert.equal(res.status, 200);
  const { url } = await res.json();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(await (await fetch(url)).text(), /Starter app/);
});

test("open explains why the app can't start", async (t) => {
  const { api, studio } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  const res = await post(`${api}/projects/${id}/open`);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /studio\.json/);
});

test("unknown or invalid project ids give 404", async (t) => {
  const { api } = await start(t);
  const notFound = { error: "No such project." };
  const get = async (p) => {
    const res = await fetch(`${api}${p}`);
    return [res.status, await res.json()];
  };
  assert.deepEqual(await get("/projects/nope-1234"), [404, notFound]);
  assert.deepEqual(await get("/projects/Bad_Id"), [404, notFound]);
  assert.deepEqual(await get("/projects/nope-1234/files"), [404, notFound]);
  assert.deepEqual(await get("/projects/nope-1234/file?path=a"), [404, notFound]);
  assert.deepEqual(await get("/projects/nope-1234/download"), [404, notFound]);
  assert.deepEqual(await get("/projects/nope-1234/events"), [404, notFound]);
  for (const action of ["messages", "stop", "resume", "another-round", "open"]) {
    const res = await post(`${api}/projects/nope-1234/${action}`, { text: "hi" });
    assert.equal(res.status, 404, action);
  }
});

test("real mode: a CLI that isn't found is not installed, is never spawned, and blocks new projects", async (t) => {
  const { calls, run } = recordingRun();
  const { api, studio } = await start(t, { env: { MOCK: "0" }, checkSetup: null, options: { find: (name) => name, run } });
  const setup = await (await fetch(`${api}/setup`)).json();
  assert.deepEqual(setup, {
    claude: { installed: false, signedIn: false },
    codex: { installed: false, signedIn: false },
    mock: false,
  });
  const res = await post(`${api}/projects`, { prompt: "Build a todo app" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "Finish setup first: Claude Code is not installed, and Codex is not installed.");

  // Even when a run is started directly, the engine refuses instead of spawning a bare name.
  const id = studio.store.createProject("Build a todo app").id;
  assert.equal(await studio.runner.start(id, "Build a todo app", "new"), "failed");
  const last = studio.store.readTimeline(id).at(-1);
  assert.match(last.summary, /Codex isn't installed/);
  assert.equal(calls.length, 0, "nothing was spawned");
});

test("real mode: a CLI installed after Studio started is found without a restart", async (t) => {
  const { calls, run } = recordingRun();
  let installed = false;
  const find = (name) => (installed ? process.execPath : name);
  const { api, studio } = await start(t, { env: { MOCK: "0" }, checkSetup: null, options: { find, run } });

  assert.equal((await (await fetch(`${api}/setup`)).json()).codex.installed, false);
  assert.equal((await post(`${api}/projects`, { prompt: "Build a todo app" })).status, 409);

  installed = true;
  assert.deepEqual(await (await fetch(`${api}/setup`)).json(), { ...READY, mock: false });
  const id = await newProject(api);
  await settled(api, id, studio);

  const { appDir } = studio.store.getProject(id);
  assert.ok(calls.length >= 5, "setup checks and at least one engine call");
  for (const c of calls) {
    assert.equal(c.cmd, process.execPath);
    assert.equal(c.env?.NoDefaultCurrentDirectoryInExePath, "1");
  }
  assert.ok(calls.some((c) => c.cwd === appDir && c.args[0] === "exec"), "Codex ran in the app folder");
});

test("an undecodable project id gives the plain 404, without echoing the request", async (t) => {
  const { api } = await start(t);
  for (const p of ["/projects/%E0", "/projects/%E0/files"]) {
    const res = await fetch(`${api}${p}`);
    assert.equal(res.status, 404, p);
    assert.deepEqual(await res.json(), { error: "No such project." });
  }
});

test("a broken JSON body gives a plain 400 that doesn't echo it", async (t) => {
  const { api } = await start(t);
  const res = await fetch(`${api}/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"prompt": "evil-marker',
  });
  assert.equal(res.status, 400);
  assert.match(res.headers.get("content-type"), /application\/json/);
  const body = await res.text();
  assert.doesNotMatch(body, /evil-marker/);
  assert.ok(JSON.parse(body).error);
});

test("Studio actions from other websites are refused", async (t) => {
  const { api, base, studio } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  const url = `${api}/projects/${id}/resume`;
  const host = new URL(base).host;

  for (const headers of [
    { origin: "http://evil.example" },
    { origin: "null" },
    { origin: `http://localhost:${new URL(base).port}` },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: base, "sec-fetch-site": "cross-site" },
  ]) {
    const res = await post(url, {}, headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.ok((await res.json()).error);
  }
  for (const action of ["stop", "another-round", "open", "messages"]) {
    assert.equal((await post(`${api}/projects/${id}/${action}`, { text: "hi" }, { origin: "http://evil.example" })).status, 403);
  }
  assert.equal((await post(`${api}/projects`, { prompt: "x" }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal(studio.store.listProjects().length, 1, "no new project");

  // The page itself: same origin, or a request with no browser headers at all.
  for (const headers of [{ origin: base }, { origin: `http://${host.toUpperCase()}` }, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}]) {
    const res = await post(url, {}, headers);
    assert.equal(res.status, 409, JSON.stringify(headers)); // allowed through, then "can't resume"
  }
});

test("Studio actions must send JSON", async (t) => {
  const { api, studio } = await start(t);
  const id = studio.store.createProject("Build a todo app").id;
  const plain = await fetch(`${api}/projects/${id}/resume`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
  assert.equal(plain.status, 415);
  assert.ok((await plain.json()).error);
  const form = await fetch(`${api}/projects`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "prompt=Build",
  });
  assert.equal(form.status, 415);
  assert.equal((await fetch(`${api}/projects/${id}/stop`, { method: "POST" })).status, 415);
  const ok = await fetch(`${api}/projects/${id}/resume`, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: "{}",
  });
  assert.equal(ok.status, 409);
});

test("while Studio shuts down, new actions are refused and reading still works", async (t) => {
  const { api, studio } = await start(t);
  studio.closing = true;
  const res = await post(`${api}/projects`, { prompt: "Build a todo app" });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "Studio is shutting down." });
  assert.deepEqual(studio.store.listProjects(), []);
  assert.equal((await fetch(`${api}/projects`)).status, 200);
});
