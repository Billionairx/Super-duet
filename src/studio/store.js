import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const STATUSES = ["running", "needs_you", "paused", "done", "done_with_issues", "stopped", "failed"];

const ID_RE = /^[a-z0-9-]+$/;
const DOC_RE = /^[a-z0-9-]+\.md$/;

function slug(title) {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return s || "project";
}

// Write to a temp file in the same folder, then rename it into place,
// so a crash mid-write can never leave a half-written file.
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function createStore(rootDir) {
  const dirOf = (id) => path.join(rootDir, id);
  const paths = (id) => ({ appDir: path.join(dirOf(id), "app"), dataDir: path.join(dirOf(id), "studio") });
  const metaFile = (id) => path.join(paths(id).dataDir, "project.json");

  function getProject(id) {
    if (typeof id !== "string" || !ID_RE.test(id)) return null;
    const meta = readJson(metaFile(id));
    if (!meta || typeof meta.title !== "string") return null;
    return { id, title: meta.title, status: meta.status, updatedAt: meta.updatedAt, ...paths(id) };
  }

  function createProject(prompt) {
    const title = String(prompt).trim().split(/\r?\n/)[0].trim().slice(0, 60).trim() || "Untitled project";
    const id = `${slug(title)}-${crypto.randomBytes(2).toString("hex")}`;
    const p = paths(id);
    fs.mkdirSync(p.appDir, { recursive: true });
    fs.mkdirSync(p.dataDir, { recursive: true });
    writeAtomic(metaFile(id), JSON.stringify({ title, status: "running", updatedAt: new Date().toISOString() }, null, 2));
    return { id, title, ...p };
  }

  function listProjects() {
    let names = [];
    try {
      names = fs.readdirSync(rootDir);
    } catch {
      return [];
    }
    return names
      .map((id) => getProject(id))
      .filter(Boolean)
      .map(({ id, title, status, updatedAt }) => ({ id, title, status, updatedAt }))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }

  function setStatus(id, status) {
    if (!STATUSES.includes(status)) throw new Error(`Unknown status: ${status}`);
    const meta = readJson(metaFile(id));
    if (!getProject(id) || !meta) throw new Error(`Unknown project: ${id}`);
    writeAtomic(metaFile(id), JSON.stringify({ ...meta, status, updatedAt: new Date().toISOString() }, null, 2));
  }

  function appendEvent(id, event) {
    const e = { ...event, at: new Date().toISOString() };
    fs.appendFileSync(path.join(paths(id).dataDir, "timeline.jsonl"), JSON.stringify(e) + "\n");
    return e;
  }

  function readTimeline(id) {
    let text;
    try {
      text = fs.readFileSync(path.join(paths(id).dataDir, "timeline.jsonl"), "utf8");
    } catch {
      return [];
    }
    const events = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        // skip a corrupted line
      }
    }
    return events;
  }

  const saveState = (id, state) => writeAtomic(path.join(paths(id).dataDir, "state.json"), JSON.stringify(state, null, 2));
  const loadState = (id) => readJson(path.join(paths(id).dataDir, "state.json"));

  function docFile(id, name) {
    if (!ID_RE.test(id) || !DOC_RE.test(name)) throw new Error(`Invalid document name: ${name}`);
    return path.join(paths(id).dataDir, name);
  }
  const saveDoc = (id, name, text) => writeAtomic(docFile(id, name), text);
  function readDoc(id, name) {
    try {
      return fs.readFileSync(docFile(id, name), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  return { createProject, listProjects, getProject, setStatus, appendEvent, readTimeline, saveState, loadState, saveDoc, readDoc, paths };
}
