// The Studio page. Every piece of text from the models, files or the server is shown with
// textContent (through el() below), never as HTML.

const STATUS_WORDS = {
  running: "Working",
  needs_you: "Needs you",
  paused: "Paused",
  done: "Done",
  done_with_issues: "Done, with open issues",
  stopped: "Stopped",
  failed: "Failed",
};
const STEP_LABELS = {
  prompt: "Request",
  answer: "Answer",
  question: "Question",
  plan: "Plan",
  build: "Build",
  check: "Check",
  review: "Review",
  fix: "Fix",
  note: "Note",
};
const WHO = { you: "You", claude: "Claude", chatgpt: "ChatGPT", studio: "Studio" };
// The step under way in each phase, for the live row.
const PHASE_STEP = {
  plan_draft: ["plan", "chatgpt"],
  plan_decide: ["plan", "claude"],
  build: ["build", "claude"],
  check: ["check", "studio"],
  review: ["review", "chatgpt"],
  fix: ["fix", "claude"],
};
const RESUMABLE = ["paused", "failed", "stopped", "needs_you"];
const SETUP_TOOLS = [
  {
    key: "claude",
    name: "Claude Code",
    install: "npm install -g @anthropic-ai/claude-code",
    signIn: ["Sign in: run ", "claude", " and follow the prompts."],
  },
  {
    key: "codex",
    name: "Codex",
    install: "npm install -g @openai/codex",
    signIn: ["Sign in: run ", "codex login", " and choose \u201cSign in with ChatGPT\u201d."],
  },
];

const $ = (id) => document.getElementById(id);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

// A new element. Strings among the children become text nodes; `text` sets textContent.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function showText(node, text) {
  node.textContent = text || "";
  node.hidden = !text;
}

// Calls the Studio API. Actions are JSON POSTs ({} when there's nothing to send).
// Throws an Error carrying the server's own wording.
async function api(path, { method = "GET", body } = {}) {
  const init = { method, headers: {} };
  if (method !== "GET") {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(`/api/studio${path}`, init);
  } catch {
    throw new Error("Studio isn't answering. Check that it is still running, then try again.");
  }
  const json = (res.headers.get("content-type") || "").includes("application/json");
  const data = json ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) throw new Error(data?.error || `Studio answered with an error (${res.status}).`);
  return data;
}

// Runs an action with its button disabled, showing any error in `errorNode`.
async function act(button, errorNode, fn) {
  if (button.disabled) return false;
  button.disabled = true;
  showText(errorNode, "");
  try {
    await fn();
    return true;
  } catch (err) {
    showText(errorNode, err.message);
    return false;
  } finally {
    button.disabled = false;
  }
}

function submitOnModEnter(textarea, form) {
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
}

// ---------- Views ----------

const VIEWS = ["loading", "setup", "new", "project"];
function showView(name) {
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== name;
  $("main").scrollTop = 0;
}

// ---------- Sidebar ----------

let projects = [];

async function loadProjects() {
  try {
    projects = await api("/projects");
  } catch {
    return; // the list keeps what it had; the main view reports problems
  }
  renderProjects();
}

function renderProjects() {
  const list = $("project-list");
  list.replaceChildren(
    ...projects.map((p) =>
      el(
        "li",
        {},
        el(
          "a",
          { class: "project", href: `#${encodeURIComponent(p.id)}`, "aria-current": current?.id === p.id ? "page" : null },
          el("span", { class: "title", text: p.title }),
          el(
            "span",
            { class: "meta" },
            el("span", { class: `dot s-${p.status}`, "aria-hidden": "true" }),
            el("span", { text: STATUS_WORDS[p.status] ?? p.status }),
          ),
        ),
      ),
    ),
  );
  $("no-projects").hidden = projects.length > 0;
}

function setSidebarOpen(open) {
  $("sidebar").classList.toggle("open", open);
  $("toggle-projects").setAttribute("aria-expanded", String(open));
}

// ---------- Setup and new project ----------

let setup = null;

const ready = (s) => Boolean(s?.claude?.installed && s.claude.signedIn && s?.codex?.installed && s.codex.signedIn);

async function checkSetup() {
  showText($("setup-error"), "");
  try {
    setup = await api("/setup");
  } catch (err) {
    setup = null;
    renderSetup();
    showText($("setup-error"), err.message);
    return;
  }
  renderSetup();
}

function renderSetup() {
  const blocks = SETUP_TOOLS.map((tool) => {
    const s = setup?.[tool.key];
    const done = Boolean(s?.installed && s.signedIn);
    const steps = [];
    if (!s?.installed) steps.push(el("li", {}, "Install it: ", el("code", { text: tool.install })));
    if (!done) {
      const [before, cmd, after] = tool.signIn;
      steps.push(el("li", {}, before, el("code", { text: cmd }), after));
    }
    return el(
      "div",
      { class: "tool" },
      el(
        "h2",
        {},
        tool.name,
        done ? el("span", { class: "tool-ok" }, el("span", { "aria-hidden": "true", text: "\u2713" }), " Ready") : null,
      ),
      steps.length ? el("ol", { class: "steps" }, ...steps) : null,
    );
  });
  $("setup-tools").replaceChildren(...blocks);
}

async function showStart() {
  if (!ready(setup)) {
    showView("loading");
    await checkSetup();
    if (location.hash.length > 1) return; // the owner moved on while Studio was checking
  }
  if (ready(setup)) {
    showView("new");
    $("new-prompt").focus();
  } else {
    showView("setup");
  }
}

// ---------- Project ----------

// { id, data, source, activity, expanded, loading, dirty, retry }
let current = null;

function leaveProject() {
  if (!current) return;
  current.source?.close();
  clearTimeout(current.retry);
  current = null;
  closeFiles();
}

async function showProject(id) {
  if (current?.id === id) return;
  leaveProject();
  current = { id, data: null, source: null, activity: "", expanded: new Set(), loading: false, dirty: false };
  $("project-missing").hidden = true;
  $("project-body").hidden = true;
  $("change").hidden = true;
  $("change-text").value = "";
  $("answer-text").value = "";
  for (const node of ["head-error", "answer-error", "change-error", "action-message"]) showText($(node), "");
  showView("project");
  renderProjects();
  const c = current;
  await reload();
  // The event stream is live-only: subscribe once the project is loaded, and reload when it (re)opens.
  if (c === current && c.data) subscribe(c);
}

// Loads the project again, coalescing overlapping requests.
async function reload() {
  const c = current;
  if (!c) return;
  if (c.loading) {
    c.dirty = true;
    return;
  }
  c.loading = true;
  try {
    const data = await api(`/projects/${encodeURIComponent(c.id)}`);
    if (c !== current) return;
    c.data = data;
    if (data.project.status !== "running") c.activity = "";
    renderProject();
  } catch (err) {
    if (c !== current) return;
    if (!c.data) {
      showText($("project-missing"), err.message);
      document.title = "Super-duet Studio";
    } else {
      showText($("head-error"), err.message);
    }
  } finally {
    c.loading = false;
  }
  loadProjects();
  if (c.dirty && c === current) {
    c.dirty = false;
    reload();
  }
}

function subscribe(c) {
  const source = new EventSource(`/api/studio/projects/${encodeURIComponent(c.id)}/events`);
  c.source = source;
  source.onopen = () => {
    if (c === current) reload();
  };
  source.onmessage = (m) => {
    if (c !== current) return;
    let message;
    try {
      message = JSON.parse(m.data);
    } catch {
      return;
    }
    if (message.type === "activity") setActivity(message.text);
    else reload();
  };
  source.onerror = () => {
    // The browser retries a dropped connection itself; after an error answer it gives up, so retry here.
    if (source.readyState !== EventSource.CLOSED || c !== current) return;
    c.retry = setTimeout(() => {
      if (c === current) subscribe(c);
    }, 3000);
  };
}

function setActivity(text) {
  current.activity = typeof text === "string" ? text : "";
  const live = document.querySelector("#timeline .is-live .summary");
  if (live) live.textContent = current.activity || "Working";
}

function clock(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function stepLabel(event) {
  const label = STEP_LABELS[event.step] ?? event.step;
  return event.step === "review" && event.round ? `${label} ${event.round}` : label;
}

function timelineRow(event, index) {
  const failed = event.status === "failed";
  const detail = typeof event.detail === "string" && event.detail.trim() ? event.detail : null;
  const open = Boolean(detail) && current.expanded.has(index);
  const cells = [
    el("span", { class: "mark", "aria-hidden": "true", text: failed ? "\u25cf" : "\u2713" }),
    el("span", { class: "visually-hidden", text: failed ? "Failed: " : "" }),
    el("span", { class: "step", text: stepLabel(event) }),
    el("span", { class: "who", text: WHO[event.who] ?? event.who ?? "" }),
    el("span", { class: "summary", text: event.summary ?? "" }),
    el("time", { class: "time", datetime: event.at, text: clock(event.at) }),
  ];
  const line = detail
    ? el("button", {
        class: "line",
        type: "button",
        "aria-expanded": String(open),
        onclick: () => {
          if (current.expanded.has(index)) current.expanded.delete(index);
          else current.expanded.add(index);
          renderTimeline();
        },
      }, ...cells)
    : el("div", { class: "line" }, ...cells);
  return el(
    "li",
    { class: `row${failed ? " is-failed" : ""}${open ? " is-open" : ""}` },
    line,
    open ? el("div", { class: "detail", text: detail }) : null,
  );
}

function renderTimeline() {
  const { project, timeline, state } = current.data;
  const rows = timeline.map(timelineRow);
  if (project.status === "running") {
    const [step, who] = PHASE_STEP[state.phase] ?? ["", "studio"];
    rows.push(
      el(
        "li",
        { class: "row is-live" },
        el(
          "div",
          { class: "line" },
          el("span", { class: "mark", "aria-hidden": "true", text: "\u25cf" }),
          el("span", { class: "step", text: STEP_LABELS[step] ?? "Working" }),
          el("span", { class: "who", text: WHO[who] ?? "" }),
          el("span", { class: "summary", "aria-live": "polite", text: current.activity || "Working" }),
          el("span", { class: "time" }),
        ),
      ),
    );
  }
  $("timeline").replaceChildren(...rows);
}

// Plain words for a run that stopped short, or finished with issues still open.
function renderNotice() {
  const { project, state, timeline } = current.data;
  const box = $("notice");
  const parts = [];
  switch (project.status) {
    case "paused": {
      const name = WHO[state.paused?.who] ?? "One of the AIs";
      parts.push(el("p", { text: `${name} has reached its usage limit. ${state.paused?.message ?? ""}`.trim() }));
      parts.push(el("p", { text: "Your work is saved. Press Resume once the limit resets." }));
      break;
    }
    case "stopped":
      parts.push(el("p", { text: "Stopped. Work up to the last finished step is saved. Press Resume to carry on from there." }));
      break;
    case "failed": {
      const last = [...timeline].reverse().find((e) => e.status === "failed");
      if (last?.summary) parts.push(el("p", { text: last.summary }));
      parts.push(el("p", { text: "Work up to the last finished step is saved. Press Try again to run the step again, or ask for a change below." }));
      break;
    }
    case "needs_you":
      if (!state.pendingQuestion) {
        parts.push(el("p", { text: "Studio couldn't get the app to start, even after a fix. The last check above says why." }));
        parts.push(el("p", { text: "Press Try again, or ask for a change below." }));
      }
      break;
    case "done_with_issues":
      if (state.openIssues) {
        parts.push(el("p", { text: "The last review still had open issues:" }));
        parts.push(el("div", { class: "issues", text: state.openIssues }));
        parts.push(el("p", { text: "Press Another round to have Claude fix them, or ask for a change below." }));
      }
      break;
  }
  box.replaceChildren(...parts);
  box.hidden = parts.length === 0;
}

function renderProject() {
  const { project, state } = current.data;
  const status = project.status;
  $("project-body").hidden = false;
  $("change").hidden = false;
  $("project-title").textContent = project.title;
  $("project-status").textContent = STATUS_WORDS[status] ?? status;
  $("project-dot").className = `dot s-${status}`;
  document.title = `${project.title} - Super-duet Studio`;

  const resumable = RESUMABLE.includes(status) && !state.pendingQuestion && Boolean(state.phase) && state.phase !== "done";
  $("btn-stop").hidden = status !== "running";
  $("btn-resume").hidden = !(resumable && (status === "paused" || status === "stopped"));
  $("btn-retry").hidden = !(resumable && (status === "failed" || status === "needs_you"));
  $("btn-another").hidden = !(status === "done_with_issues" && state.openIssues);

  renderTimeline();
  renderNotice();
  const asking = status === "needs_you" && Boolean(state.pendingQuestion);
  $("question").hidden = !asking;
  if (asking) $("question-text").textContent = state.pendingQuestion;
  $("btn-download").href = `/api/studio/projects/${encodeURIComponent(project.id)}/download`;
}

function projectAction(button, path) {
  const c = current;
  return act(button, $("head-error"), async () => {
    await api(`/projects/${encodeURIComponent(c.id)}/${path}`, { method: "POST" });
    if (c === current) reload();
  });
}

async function sendMessage(textarea, button, errorNode) {
  const c = current;
  const text = textarea.value;
  const sent = await act(button, errorNode, () =>
    api(`/projects/${encodeURIComponent(c.id)}/messages`, { method: "POST", body: { text } }),
  );
  if (sent && c === current) {
    textarea.value = "";
    reload();
  }
}

// Only an address on this computer is opened or linked.
function localUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") ? u.href : null;
  } catch {
    return null;
  }
}

async function openApp() {
  const c = current;
  const message = $("action-message");
  const button = $("btn-open");
  if (button.disabled) return;
  button.disabled = true;
  message.classList.remove("error");
  showText(message, "Starting the app…");
  try {
    const { url } = await api(`/projects/${encodeURIComponent(c.id)}/open`, { method: "POST" });
    const href = localUrl(url);
    if (!href) throw new Error("Studio gave an address that isn't on this computer.");
    if (c !== current) return;
    window.open(href, "_blank", "noopener");
    // A link too, in case the browser blocked the new tab.
    message.replaceChildren("The app is running at ", el("a", { href, target: "_blank", rel: "noopener", text: href }), ".");
    message.hidden = false;
  } catch (err) {
    if (c !== current) return;
    message.classList.add("error");
    showText(message, err.message);
  } finally {
    button.disabled = false;
  }
}

// ---------- Files ----------

function closeFiles() {
  $("files").hidden = true;
  $("btn-files").setAttribute("aria-expanded", "false");
}

async function openFiles() {
  const c = current;
  const panel = $("files");
  panel.hidden = false;
  $("btn-files").setAttribute("aria-expanded", "true");
  $("files-list").replaceChildren();
  showText($("file-name"), "");
  $("file-text").textContent = "";
  showText($("files-error"), "");
  $("files-close").focus();
  let files;
  try {
    files = await api(`/projects/${encodeURIComponent(c.id)}/files`);
  } catch (err) {
    if (c === current) showText($("files-error"), err.message);
    return;
  }
  if (c !== current) return;
  if (!files.length) showText($("files-error"), "This project has no files yet.");
  $("files-list").replaceChildren(
    ...files.map((f) =>
      el(
        "li",
        {},
        el(
          "button",
          { type: "button", class: "file", onclick: (e) => showFile(c, f.path, e.currentTarget) },
          el("span", { class: "file-path", text: f.path }),
          el("span", { class: "file-size", text: size(f.size) }),
        ),
      ),
    ),
  );
}

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function showFile(c, filePath, button) {
  for (const b of $("files-list").querySelectorAll("button")) b.removeAttribute("aria-current");
  button.setAttribute("aria-current", "true");
  showText($("file-name"), filePath);
  showText($("files-error"), "");
  const view = $("file-text");
  view.textContent = "";
  try {
    const text = await api(`/projects/${encodeURIComponent(c.id)}/file?path=${encodeURIComponent(filePath)}`);
    if (c === current && button.hasAttribute("aria-current")) view.textContent = text;
  } catch (err) {
    if (c === current) showText($("files-error"), err.message);
  }
}

// ---------- Routing and wiring ----------

async function route() {
  setSidebarOpen(false);
  const id = decodeURIComponent(location.hash.slice(1));
  if (id) return showProject(id);
  leaveProject();
  renderProjects();
  document.title = "Super-duet Studio";
  await showStart();
}

function wire() {
  $("new-hint").textContent = isMac ? "\u2318 Enter to build" : "Ctrl+Enter to build";
  $("new-project").addEventListener("click", () => {
    if (location.hash) location.hash = "";
    else route();
  });
  $("toggle-projects").addEventListener("click", () => setSidebarOpen(!$("sidebar").classList.contains("open")));
  $("project-list").addEventListener("click", () => setSidebarOpen(false));
  $("setup-check").addEventListener("click", async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    await checkSetup();
    button.disabled = false;
    if (ready(setup) && !location.hash.slice(1)) showStart();
  });

  const newForm = $("new-form");
  submitOnModEnter($("new-prompt"), newForm);
  newForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = newForm.querySelector("button[type=submit]");
    const prompt = $("new-prompt").value;
    let id;
    const ok = await act(button, $("new-error"), async () => {
      ({ id } = await api("/projects", { method: "POST", body: { prompt } }));
    });
    if (ok) {
      $("new-prompt").value = "";
      location.hash = encodeURIComponent(id);
    }
  });

  $("btn-stop").addEventListener("click", (e) => projectAction(e.currentTarget, "stop"));
  $("btn-resume").addEventListener("click", (e) => projectAction(e.currentTarget, "resume"));
  $("btn-retry").addEventListener("click", (e) => projectAction(e.currentTarget, "resume"));
  $("btn-another").addEventListener("click", (e) => projectAction(e.currentTarget, "another-round"));
  $("btn-open").addEventListener("click", openApp);
  $("btn-files").addEventListener("click", () => ($("files").hidden ? openFiles() : closeFiles()));
  $("files-close").addEventListener("click", () => {
    closeFiles();
    $("btn-files").focus();
  });

  for (const [formId, textId, errorId] of [
    ["answer-form", "answer-text", "answer-error"],
    ["change-form", "change-text", "change-error"],
  ]) {
    const form = $(formId);
    submitOnModEnter($(textId), form);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      sendMessage($(textId), form.querySelector("button[type=submit]"), $(errorId));
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("files").hidden) {
      closeFiles();
      $("btn-files").focus();
    } else if ($("sidebar").classList.contains("open")) {
      setSidebarOpen(false);
      $("toggle-projects").focus();
    }
  });

  window.addEventListener("hashchange", route);
  // Other projects' statuses change too; the open one also follows its event stream.
  setInterval(() => {
    if (projects.some((p) => p.status === "running")) loadProjects();
  }, 4000);
}

wire();
loadProjects();
route();
