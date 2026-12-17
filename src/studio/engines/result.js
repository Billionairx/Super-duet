// Shared by the Claude and Codex engines: turning a finished CLI run into an engine Result.

const LIMIT_RE = /usage limit|rate limit|limit reached|quota|try again (at|in)/i;

export const STOPPED = Object.freeze({ ok: false, kind: "stopped", message: "Stopped." });

// One line, at most `max` characters.
export function clip(text, max) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

// Parses one stdout line as JSON, or returns null.
export function parseLine(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// `texts` are the failed run's outputs, most useful first (stderr, then the tool's own error text).
export function failure(texts, fallback) {
  const lines = texts.flatMap((t) => String(t ?? "").split(/\r?\n/));
  const limitLine = lines.find((l) => LIMIT_RE.test(l));
  if (limitLine) return { ok: false, kind: "limit", message: clip(limitLine, 200) };
  const first = texts.find((t) => String(t ?? "").trim());
  return { ok: false, kind: "error", message: clip(first ?? fallback, 300) };
}
