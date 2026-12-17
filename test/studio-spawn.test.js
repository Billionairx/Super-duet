import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { runProcess } from "../src/studio/spawn.js";

const node = process.execPath;

test("stdin reaches the process unchanged", async () => {
  const input = 'He said "hi" & $HOME `x`\nline2';
  const r = await runProcess({
    cmd: node,
    args: ["-e", "process.stdin.pipe(process.stdout)"],
    input,
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, input);
  assert.equal(r.killed, false);
});

test("onLine receives each stdout line", async () => {
  const lines = [];
  await runProcess({
    cmd: node,
    args: ["-e", "console.log('a');console.log('b');process.stdout.write('c')"],
    onLine: (l) => lines.push(l),
  });
  assert.deepEqual(lines, ["a", "b", "c"]);
});

test("timeout kills the process", async () => {
  const t0 = Date.now();
  const r = await runProcess({
    cmd: node,
    args: ["-e", "setTimeout(()=>{},10000)"],
    timeoutMs: 200,
  });
  assert.equal(r.killed, true);
  assert.ok(Date.now() - t0 < 2000);
});

test("aborting the signal kills the process", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 150);
  const t0 = Date.now();
  const r = await runProcess({
    cmd: node,
    args: ["-e", "setTimeout(()=>{},10000)"],
    signal: ac.signal,
  });
  assert.equal(r.killed, true);
  assert.ok(Date.now() - t0 < 2000);
});

test("an already aborted signal resolves killed without running", async () => {
  const r = await runProcess({ cmd: node, args: ["-e", "1"], signal: AbortSignal.abort() });
  assert.equal(r.killed, true);
});

test("a missing command resolves with code null and names the command", async () => {
  const r = await runProcess({ cmd: "definitely-not-a-cmd-xyz", args: [] });
  assert.equal(r.code, null);
  assert.match(r.stderr, /definitely-not-a-cmd-xyz/);
});

test("shell mode runs a full command string", async () => {
  const r = await runProcess({ cmd: `"${node}" -e "console.log(40+2)"`, shell: true });
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), "42");
});

test("timeout kills the whole tree in shell mode", async () => {
  const app = "const s=require('http').createServer().listen(0,()=>console.log(s.address().port))";
  let port;
  const r = await runProcess({
    cmd: `"${node}" -e "${app}"`,
    shell: true,
    timeoutMs: 1500,
    onLine: (l) => { port = Number(l); },
  });
  assert.equal(r.killed, true);
  assert.ok(port, "the app reported its port");
  await new Promise((res) => setTimeout(res, 300));
  const open = await new Promise((res) => {
    const sock = net.connect(port, "127.0.0.1");
    sock.on("connect", () => { sock.destroy(); res(true); });
    sock.on("error", () => res(false));
  });
  assert.equal(open, false, "the app's port is closed");
});

test("resolves killed even when a grandchild escapes the kill and holds the pipes", { skip: process.platform === "win32" }, async () => {
  const script =
    "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)']," +
    "{detached:true,stdio:['ignore','inherit','inherit']});console.log(c.pid);setTimeout(()=>{},30000)";
  let grandchild;
  try {
    const t0 = Date.now();
    const r = await runProcess({
      cmd: node,
      args: ["-e", script],
      timeoutMs: 300,
      onLine: (l) => { grandchild = Number(l); },
    });
    assert.equal(r.killed, true);
    assert.ok(grandchild, "grandchild reported its pid");
    assert.ok(Date.now() - t0 < 5000, "resolved promptly");
  } finally {
    if (grandchild) try { process.kill(grandchild, "SIGKILL"); } catch {}
  }
});

test("env is merged over the parent environment", async () => {
  const r = await runProcess({
    cmd: node,
    args: ["-e", "console.log(process.env.STUDIO_TEST_PORT + ' ' + Boolean(process.env.PATH || process.env.Path))"],
    env: { STUDIO_TEST_PORT: "4123" },
  });
  assert.equal(r.stdout.trim(), "4123 true");
});
