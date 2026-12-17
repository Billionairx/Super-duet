import fs from "node:fs";
import path from "node:path";

const WINDOWS = process.platform === "win32";

// Windows env names are case-insensitive, but a plain object's keys are not.
function envVar(env, name) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key ? env[key] : undefined;
}

function isExecutable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!WINDOWS) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The absolute path of a command found on PATH (with PATHEXT on Windows), or the bare name
// when it isn't found (callers must never spawn a bare name; see createStudio). Only absolute PATH folders are searched, never the current folder:
// Studio runs the CLIs inside project folders, where a generated file named like a CLI
// (claude.cmd, say) must never be picked up instead.
export function findExecutable(name, { env = process.env } = {}) {
  if (/[\\/]/.test(name)) return path.resolve(name);
  const dirs = (envVar(env, "PATH") ?? "")
    .split(path.delimiter)
    .map((d) => (/^".*"$/.test(d) ? d.slice(1, -1) : d)) // Windows allows quoted entries, as node-which knows
    .filter((d) => d && path.isAbsolute(d));
  let exts = [""];
  if (WINDOWS) {
    const pathext = (envVar(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const hasExt = pathext.some((e) => name.toLowerCase().endsWith(e.toLowerCase()));
    exts = hasExt ? ["", ...pathext] : pathext;
  }
  for (const dir of dirs) {
    for (const ext of exts) {
      // Windows names are case-insensitive; PATHEXT is upper case, real files usually lower.
      const file = path.join(dir, name + ext.toLowerCase());
      if (isExecutable(file)) return file;
    }
  }
  return name;
}
