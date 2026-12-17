const $ = (id) => document.getElementById(id);
const LABELS = { claude: "Claude", openai: "ChatGPT" };
const STATUS = {
  approved: ["Approved by the reviewer", "ok"],
  max_rounds: ["Round limit reached", ""],
  spend_cap: ["Spend cap reached", "bad"],
  stopped: ["Stopped", ""],
  error: ["Stopped by an error", "bad"],
};

let config = null;
let source = null;
let currentId = null;
let live = false;
let turnEls = [];
let lastRound = 0;

const money = (n) => `$${(n ?? 0).toFixed(n < 0.1 ? 4 : 2)}`;

function verdictOf(text) {
  const first = (text || "").trim().split("\n")[0] || "";
  if (/^\s*verdict:\s*approved\s*$/i.test(first)) return ["Approved", "ok"];
  return ["Asked for changes", "revise"];
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

// ---------- rendering ----------

function resetView() {
  $("turns").replaceChildren();
  turnEls = [];
  lastRound = 0;
  $("final").hidden = true;
  $("final-text").textContent = "";
  $("status").textContent = "";
  $("status").className = "status";
  $("cost").textContent = "";
}

function addRoundMarker(round) {
  if (round === lastRound) return;
  lastRound = round;
  const li = document.createElement("li");
  li.className = "round-marker";
  const span = document.createElement("span");
  span.textContent = `Round ${round}`;
  li.append(span);
  $("turns").append(li);
}

function addTurn({ index, round, role, model }) {
  addRoundMarker(round);
  const li = document.createElement("li");
  li.className = `turn ${model} ${role} writing`;
  const h = document.createElement("h3");
  const who = document.createElement("span");
  who.className = "who";
  who.textContent = LABELS[model];
  const what = document.createElement("span");
  what.textContent = role === "draft" ? `Draft ${round}` : `Review ${round}`;
  const verdict = document.createElement("span");
  verdict.className = "verdict";
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = role === "draft" ? "writing…" : "reviewing…";
  h.append(who, what, verdict, meta);
  const body = document.createElement("div");
  body.className = "body";
  li.append(h, body);
  $("turns").append(li);
  turnEls[index] = { li, body, verdict, meta, role };
  return turnEls[index];
}

function finishTurn(el, { text, costUsd, usage }) {
  el.li.classList.remove("writing");
  el.body.textContent = text;
  const tokens = usage ? `${usage.inputTokens + usage.outputTokens} tokens, ` : "";
  el.meta.textContent = `${tokens}${money(costUsd)}`;
  if (el.role === "review") {
    const [label, cls] = verdictOf(text);
    el.verdict.textContent = label;
    el.verdict.className = `verdict ${cls}`;
    // The verdict line is shown as a tag; show the reviewer's comments below it.
    const lines = (text || "").trim().split("\n");
    if (/^\s*verdict:\s*(approved|revise)\s*$/i.test(lines[0] || "")) {
      el.body.textContent = lines.slice(1).join("\n").trim() || "No further comments.";
    }
  }
}

function addNote(text) {
  const li = document.createElement("li");
  li.className = "user-note";
  li.textContent = `Your note: ${text}`;
  $("turns").append(li);
}

function showFinal(text) {
  if (!text) return;
  $("final").hidden = false;
  $("final-text").textContent = text;
}

function showCost(total) {
  $("cost").textContent = `Cost so far ${money(total)} of the ${money(config?.spendCapUsd ?? 0)} cap (estimate).`;
}

function setLive(on) {
  live = on;
  $("start").disabled = on;
  $("stop").hidden = !on;
  $("note-form").hidden = !on;
  if (!on) $("note-status").textContent = "";
}

// Turns still streaming when a run ends (Stop, error) didn't finish; say so.
function markInterrupted() {
  for (const el of turnEls) {
    if (el && el.li.classList.contains("writing")) {
      el.li.classList.remove("writing");
      el.li.classList.add("interrupted");
      el.meta.textContent = "interrupted";
    }
  }
}

function renderDone(event) {
  markInterrupted();
  // A finished run opened from history arrives as one `done` event with all turns.
  if (turnEls.length === 0 && event.turns?.length) {
    let noteIdx = 0;
    const notes = event.notes || [];
    event.turns.forEach((t, index) => {
      while (noteIdx < notes.length && notes[noteIdx].afterTurn <= index) addNote(notes[noteIdx++].text);
      finishTurn(addTurn({ index, ...t }), t);
    });
    while (noteIdx < notes.length) addNote(notes[noteIdx++].text);
  }
  const [label, cls] = STATUS[event.status] || [event.status, ""];
  let statusText = event.status === "error" && event.error ? `${label}: ${event.error}` : label;
  if (event.status !== "approved" && event.final) statusText += ". Showing the latest draft.";
  $("status").textContent = statusText;
  $("status").className = `status ${cls}`;
  $("final").hidden = false;
  if (event.final) $("final-text").textContent = event.final;
  else if (!$("final-text").textContent) $("final-text").textContent = "No draft was finished.";
  $("cost").textContent = `Total cost ${money(event.totalUsd)} (estimate).`;
  setLive(false);
  loadHistory();
}

// ---------- live events ----------

function watch(id) {
  if (source) source.close();
  currentId = id;
  history.replaceState(null, "", `#run=${id}`);
  resetView();
  source = new EventSource(`/api/runs/${id}/events`);
  // The server replays every event on (re)connect, so start from a clean view each time.
  source.onopen = () => resetView();
  source.onmessage = (msg) => {
    const event = JSON.parse(msg.data);
    if (event.type !== "done" && !live) setLive(true);
    switch (event.type) {
      case "turn_start":
        addTurn(event);
        break;
      case "delta":
        turnEls[event.index]?.body.append(event.text);
        break;
      case "reset":
        // Another model took over mid-reply; clear the declined partial text.
        if (turnEls[event.index]) turnEls[event.index].body.textContent = "";
        break;
      case "turn_end": {
        const el = turnEls[event.index];
        if (el) finishTurn(el, event);
        if (el?.role === "draft") showFinal(event.text);
        $("status").textContent = "Working…";
        showCost(event.totalUsd);
        break;
      }
      case "note":
        addNote(event.text);
        break;
      case "done":
        source.close();
        source = null;
        renderDone(event);
        break;
    }
  };
  source.onerror = async () => {
    if (!source || source.readyState !== EventSource.CLOSED) return; // the browser is retrying
    source = null;
    setLive(false);
    markInterrupted();
    const res = await fetch(`/api/runs/${id}`).catch(() => null);
    $("form-error").hidden = false;
    $("form-error").textContent =
      res && res.status === 404
        ? "That run no longer exists. It may have been lost when Duet restarted. Start a new one above."
        : "Lost the connection to Duet. Check that the server is still running, then reload the page.";
    if (res && res.status === 404) history.replaceState(null, "", location.pathname);
  };
}

// ---------- history ----------

async function loadHistory() {
  const runs = await api("/api/runs").catch(() => []);
  const list = $("history-list");
  list.replaceChildren();
  $("history-empty").hidden = runs.length > 0;
  for (const run of runs) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    const task = document.createElement("span");
    task.className = "h-task";
    task.textContent = run.task;
    const meta = document.createElement("span");
    meta.className = "h-meta";
    const when = new Date(run.createdAt).toLocaleString();
    meta.textContent = `${when}, ${(STATUS[run.status] || [run.status])[0].toLowerCase()}, ${money(run.totalUsd)}`;
    btn.append(task, meta);
    btn.addEventListener("click", async () => {
      toggleHistory(false);
      const saved = await api(`/api/runs/${run.id}`).catch(() => null);
      if (saved) $("task").value = saved.task;
      watch(run.id);
    });
    li.append(btn);
    list.append(li);
  }
}

function toggleHistory(open) {
  $("history").hidden = !open;
  $("history-toggle").setAttribute("aria-expanded", String(open));
}

// ---------- wiring ----------

$("task-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("form-error").hidden = true;
  try {
    const { id } = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({
        task: $("task").value,
        lead: document.querySelector('input[name="lead"]:checked').value,
        maxRounds: Number($("rounds").value),
      }),
    });
    sessionStorage.setItem(`task:${id}`, $("task").value);
    setLive(true);
    watch(id);
  } catch (err) {
    $("form-error").hidden = false;
    $("form-error").textContent = err.message;
  }
});

$("stop").addEventListener("click", async () => {
  if (!currentId) return;
  $("stop").disabled = true;
  await api(`/api/runs/${currentId}/stop`, { method: "POST" }).catch(() => {});
  $("stop").disabled = false;
});

$("note-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("note").value.trim();
  if (!text || !currentId) return;
  try {
    await api(`/api/runs/${currentId}/notes`, { method: "POST", body: JSON.stringify({ text }) });
    $("note").value = "";
    $("note-status").textContent = "Note sent. It goes into the next turn.";
  } catch (err) {
    $("note-status").textContent = err.message;
  }
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("final-text").textContent);
    $("copy").textContent = "Copied";
  } catch {
    $("copy").textContent = "Copy failed";
  }
  setTimeout(() => ($("copy").textContent = "Copy"), 1500);
});

$("history-toggle").addEventListener("click", () => toggleHistory($("history").hidden));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") toggleHistory(false);
});

async function init() {
  config = await api("/api/config");
  $("models").replaceChildren(
    ...[`Claude: ${config.claudeModel}`, `ChatGPT: ${config.openaiModel}`, `Spend cap ${money(config.spendCapUsd)} per run`].map((t) => {
      const span = document.createElement("span");
      span.textContent = t;
      return span;
    })
  );
  $("mock-banner").hidden = !config.mock;
  $("rounds").value = config.defaultRounds;
  if (!config.mock) {
    const warnings = [];
    if (!config.keysPresent.openai) warnings.push("OPENAI_API_KEY isn't set, so runs can't start. Add it to .env and restart.");
    if (!config.keysPresent.claude) warnings.push("ANTHROPIC_API_KEY isn't set. Claude will use your `ant auth login` sign-in if you have one.");
    $("key-warning").hidden = warnings.length === 0;
    $("key-warning").textContent = warnings.join(" ");
  }
  loadHistory();
  const match = location.hash.match(/^#run=([a-z0-9-]+)$/);
  if (match) {
    const saved = await api(`/api/runs/${match[1]}`).catch(() => null);
    $("task").value = saved?.task ?? sessionStorage.getItem(`task:${match[1]}`) ?? "";
    watch(match[1]);
  }
}

init().catch((err) => {
  $("form-error").hidden = false;
  $("form-error").textContent = `Couldn't reach the Duet server: ${err.message}`;
});
