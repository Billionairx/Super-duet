// The Studio page in a real browser, against `--mock`. Skipped where Playwright isn't installed (CI).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Playwright is a global install here, which only require() finds (through NODE_PATH).
function loadPlaywright() {
  try {
    return createRequire(import.meta.url)("playwright");
  } catch {
    return null;
  }
}

// Starts Studio in mock mode on a free port and resolves with its address.
async function startStudio(t) {
  const studioDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-ui-"));
  const child = spawn(process.execPath, [path.join(root, "src", "index.js"), "--mock"], {
    cwd: root,
    env: { ...process.env, NO_OPEN: "1", PORT: "0", STUDIO_DIR: studioDir, MOCK_DELAY_MS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  t.after(async () => {
    // SIGTERM lets Studio stop the apps it started before it exits.
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
      await exited;
      clearTimeout(timer);
    }
    fs.rmSync(studioDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Studio didn't start:\n${log}`)), 10_000);
    child.stdout.on("data", (d) => {
      log += d;
      const m = /running at (http:\/\/127\.0\.0\.1:\d+)/.exec(log);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.on("exit", () => reject(new Error(`Studio exited:\n${log}`)));
  });
  return url;
}

test("Studio page: build a mock project, open it, list its files, and come back after a reload", async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) return t.skip("Playwright is not installed");

  const url = await startStudio(t);
  const browser = await playwright.chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${url}/`);
  await page.getByPlaceholder("Describe the app you want…").fill('A "notes" app with $HOME & `ticks`\nand a second line');
  await page.getByRole("button", { name: "Build", exact: true }).click();

  const status = page.locator("#project-status");
  await status.filter({ hasText: /^Done$/ }).waitFor({ timeout: 15_000 });
  assert.equal(await page.locator("#project-title").textContent(), 'A "notes" app with $HOME & `ticks`');
  assert.ok((await page.locator("#timeline .row").count()) >= 6, "at least six timeline rows");

  // The prompt row expands to show the whole prompt, unchanged.
  await page.locator("#timeline .row").first().click();
  assert.equal(
    await page.locator("#timeline .detail").first().textContent(),
    'A "notes" app with $HOME & `ticks`\nand a second line',
  );

  // Open app runs the app and opens it in a new tab.
  const [popup] = await Promise.all([
    context.waitForEvent("page", { timeout: 15_000 }),
    page.getByRole("button", { name: "Open app" }).click(),
  ]);
  await popup.waitForLoadState();
  assert.ok((await popup.locator("body").innerText()).trim().length > 0, "the app's page has content");
  await popup.close();

  await page.getByRole("button", { name: "Files" }).click();
  const file = page.locator("#files-list button", { hasText: /^studio\.json/ });
  await file.waitFor({ timeout: 5_000 });
  await file.click();
  await page.locator("#file-text").filter({ hasText: '"start": "node server.js"' }).waitFor({ timeout: 5_000 });

  const hash = new URL(page.url()).hash;
  assert.match(hash, /^#[a-z0-9-]+$/);
  await page.reload();
  await status.filter({ hasText: /^Done$/ }).waitFor({ timeout: 5_000 });
  assert.equal(new URL(page.url()).hash, hash);
  assert.equal(await page.locator("#project-title").textContent(), 'A "notes" app with $HOME & `ticks`');
  assert.equal(await page.locator("#project-list [aria-current='page'] .title").textContent(), 'A "notes" app with $HOME & `ticks`');

  assert.deepEqual(errors, [], "no script errors on the page");
});
