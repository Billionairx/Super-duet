import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { STOPPED } from "./result.js";

const PORT_MIN = 4100;
const PORT_MAX = 4999;

function portIsFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

// Starts at a random port so test files running in parallel rarely pick the same one.
async function freePort() {
  const span = PORT_MAX - PORT_MIN + 1;
  const start = Math.floor(Math.random() * span);
  for (let i = 0; i < span; i++) {
    const port = PORT_MIN + ((start + i) % span);
    if (await portIsFree(port)) return port;
  }
  return null;
}

// Resolves true when the wait finished, false when it was aborted.
async function wait(delayMs, signal) {
  if (signal?.aborted) return false;
  if (!delayMs) return true;
  try {
    await sleep(delayMs, undefined, { signal });
    return true;
  } catch {
    return false;
  }
}

function serverJs(port) {
  return `const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const port = Number(process.env.PORT) || ${port};

http
  .createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(fs.readFileSync(path.join(__dirname, "index.html")));
  })
  .listen(port, "127.0.0.1", () => console.log(\`Listening on http://127.0.0.1:\${port}\`));
`;
}

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Starter app</title>
</head>
<body>
<h1>Starter app</h1>
<p>Built by the fake engines.</p>
</body>
</html>
`;

const README = `# Starter app

A demo app written by Studio's fake engines. Start it with \`node server.js\`.
`;

export function createFakeEngines({
  delayMs = 0,
  reviews = ["VERDICT: REVISE\n- Add a page title.", "VERDICT: APPROVED\nLooks good."],
} = {}) {
  let reviewIndex = 0;

  const claude = {
    async run({ cwd, signal, onActivity, sessionId }) {
      if (!(await wait(delayMs, signal))) return STOPPED;
      const port = await freePort();
      if (signal?.aborted) return STOPPED;
      if (!port) return { ok: false, kind: "error", message: `No free port between ${PORT_MIN} and ${PORT_MAX}.` };
      const files = {
        "server.js": serverJs(port),
        "index.html": INDEX_HTML,
        "README.md": README,
        "studio.json": `${JSON.stringify({ start: "node server.js", port }, null, 2)}\n`,
      };
      fs.mkdirSync(cwd, { recursive: true });
      for (const [name, content] of Object.entries(files)) {
        onActivity?.(`Write ${name}`);
        fs.writeFileSync(path.join(cwd, name), content);
      }
      return {
        ok: true,
        text: `Wrote ${Object.keys(files).join(", ")}.\nSUMMARY: Built a starter app.`,
        sessionId: sessionId ?? "fake-claude-session",
      };
    },
  };

  const codex = {
    async run({ prompt, signal, onActivity }) {
      if (!(await wait(delayMs, signal))) return STOPPED;
      if (!String(prompt).includes("VERDICT:")) {
        onActivity?.("Drafting a plan");
        return { ok: true, text: "1. Pages\n2. Storage", sessionId: null };
      }
      onActivity?.("Reviewing the app");
      const text = reviews[Math.min(reviewIndex, reviews.length - 1)];
      reviewIndex += 1;
      return { ok: true, text, sessionId: null };
    },
  };

  return { claude, codex };
}
