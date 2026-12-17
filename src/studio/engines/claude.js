import path from "node:path";
import { runProcess } from "../spawn.js";
import { STOPPED, clip, failure, parseLine } from "./result.js";

const ARGS = [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--permission-mode",
  "acceptEdits",
  "--allowedTools",
  "Read Edit Write Glob Grep Bash(npm:*) Bash(npx:*) Bash(node:*) Bash(git status:*) Bash(git diff:*) Bash(git log:*)",
];

// "<tool> <file or command>", with file paths inside the app shown relative to it.
function describeTool(block, cwd) {
  const input = block.input ?? {};
  let detail = input.file_path ?? input.command ?? "";
  if (input.file_path && cwd && path.isAbsolute(detail)) {
    const rel = path.relative(cwd, detail);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) detail = rel;
  }
  const short = clip(detail, 80);
  return short ? `${block.name} ${short}` : String(block.name);
}

export function createClaudeEngine({ bin, run = runProcess }) {
  return {
    async run({ prompt, cwd, signal, onActivity, sessionId }) {
      let newSessionId = null;
      let result = null;

      const onLine = (line) => {
        const event = parseLine(line);
        if (!event) return;
        if (typeof event.session_id === "string") newSessionId = event.session_id;
        if (event.type === "assistant" && Array.isArray(event.message?.content)) {
          for (const block of event.message.content) {
            if (block?.type === "tool_use" && block.name) onActivity?.(describeTool(block, cwd));
          }
        }
        if (event.type === "result") result = { text: String(event.result ?? ""), isError: event.is_error === true };
      };

      const args = sessionId ? [...ARGS, "--resume", sessionId] : ARGS;
      const r = await run({ cmd: bin, args: [...args], cwd, input: prompt, signal, onLine });

      if (r.killed) return STOPPED;
      if (r.code === null) return { ok: false, kind: "error", message: "Claude Code isn't installed or can't be found." };
      if (r.code !== 0 || result?.isError) {
        return failure([r.stderr, result?.text], `Claude Code stopped with exit code ${r.code}.`);
      }
      if (!result) return { ok: false, kind: "error", message: "Claude Code finished without a reply." };
      return { ok: true, text: result.text, sessionId: newSessionId ?? sessionId ?? null };
    },
  };
}
