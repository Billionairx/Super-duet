import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const ID_PATTERN = /^[a-z0-9-]+$/;

export function newRunId(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}-${time}-${crypto.randomBytes(2).toString("hex")}`;
}

export async function saveRun(dir, run) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${run.id}.json`), JSON.stringify(run, null, 2));
}

export async function listRuns(dir) {
  let files;
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const runs = [];
  for (const file of files.filter((f) => f.endsWith(".json"))) {
    try {
      const run = JSON.parse(await fs.readFile(path.join(dir, file), "utf8"));
      runs.push({
        id: run.id,
        task: String(run.task ?? "").slice(0, 120),
        createdAt: run.createdAt,
        status: run.status,
        totalUsd: run.totalUsd,
      });
    } catch {
      // skip unreadable or partial files
    }
  }
  return runs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function getRun(dir, id) {
  if (!ID_PATTERN.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}
