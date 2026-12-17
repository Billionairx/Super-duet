import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { runProcess } from "../spawn.js";
import { STOPPED, clip, failure, parseLine } from "./result.js";

// Codex's JSON events change between versions, so activity is best effort:
// any event whose item carries a command or a text gives its first line.
function activityOf(event) {
  const item = event.item ?? event.msg ?? event;
  let text = item.command ?? item.text;
  if (Array.isArray(text)) text = text.join(" ");
  if (typeof text !== "string") return "";
  return clip(text.split(/\r?\n/).find((l) => l.trim()) ?? "", 80);
}

function errorOf(event) {
  if (event.type === "error") return event.message;
  if (event.type === "turn.failed") return event.error?.message;
  if (event.msg?.type === "error") return event.msg.message;
  return undefined;
}

export function createCodexEngine({ bin, run = runProcess }) {
  return {
    // Codex runs read-only and starts fresh each time; `sessionId` is not used to resume.
    async run({ prompt, cwd, signal, onActivity }) {
      const outFile = path.join(os.tmpdir(), `studio-codex-${randomUUID()}.txt`);
      let threadId = null;
      let lastMessage = "";
      const errors = [];

      const onLine = (line) => {
        const event = parseLine(line);
        if (!event) return;
        threadId = event.thread_id ?? event.msg?.session_id ?? threadId;
        const error = errorOf(event);
        if (error) errors.push(String(error));
        if (event.item?.type === "agent_message" && typeof event.item.text === "string") lastMessage = event.item.text;
        const activity = activityOf(event);
        if (activity) onActivity?.(activity);
      };

      try {
        const args = ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "-C", cwd, "-o", outFile, "-"];
        const r = await run({ cmd: bin, args, cwd, input: prompt, signal, onLine });

        if (r.killed) return STOPPED;
        if (r.code === null) return { ok: false, kind: "error", message: "Codex isn't installed or can't be found." };
        if (r.code !== 0) return failure([r.stderr, ...errors], `Codex stopped with exit code ${r.code}.`);

        let text = "";
        try {
          text = fs.readFileSync(outFile, "utf8");
        } catch {
          text = "";
        }
        if (!text.trim()) text = lastMessage;
        if (!text.trim()) {
          return errors.length ? failure(errors, "") : { ok: false, kind: "error", message: "Codex finished without a reply." };
        }
        return { ok: true, text, sessionId: threadId };
      } finally {
        fs.rmSync(outFile, { force: true });
      }
    },
  };
}
