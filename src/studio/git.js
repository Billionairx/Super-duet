import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const IDENTITY = ["-c", "user.name=Studio", "-c", "user.email=studio@localhost"];

// Every call runs git directly (no shell) inside the project's app folder.
function git(appDir, args) {
  return execFileSync("git", args, { cwd: appDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function head(appDir) {
  return git(appDir, ["rev-parse", "HEAD"]).trim();
}

export function commitAll(appDir, message) {
  git(appDir, ["add", "-A"]);
  if (git(appDir, ["status", "--porcelain"]).trim() === "") return null;
  git(appDir, [...IDENTITY, "commit", "-m", message]);
  return head(appDir);
}

export function initRepo(appDir) {
  git(appDir, ["init"]);
  fs.writeFileSync(path.join(appDir, ".gitignore"), "node_modules/\n");
  return commitAll(appDir, "Initial commit");
}

export function changedFiles(appDir, fromSha) {
  const split = (out) => out.split("\0").filter(Boolean);
  const tracked = split(git(appDir, ["diff", "--name-only", "-z", fromSha]));
  const untracked = split(git(appDir, ["ls-files", "--others", "--exclude-standard", "-z"]));
  return [...new Set([...tracked, ...untracked])];
}
