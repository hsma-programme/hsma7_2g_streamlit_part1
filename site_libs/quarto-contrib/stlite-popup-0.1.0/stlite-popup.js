// stlite-popup: a Streamlit app in a window over a revealjs presentation.
//
// The app runs in the browser with stlite (Streamlit on Pyodide), inside an
// iframe so that Streamlit's styles can't reach the slides. One app is shared by
// every "Try it" button: the first opens it, which takes a while as Python and
// the packages download, and the others replace its code, which is quick.
//
// Changed code is written over app.py and Streamlit asked to run it again, as it
// does when a file is saved with runOnSave, so the widgets keep their values.
// Opening another button's app, or Restart app, also clears the session state.
//
// The scratchpad is one more app, opened with a key or from the Tools menu,
// whose code is kept in the browser between visits.
//
// A warm-up button starts the app in the background, shows how that is going,
// and opens the scratchpad once it is ready.

(function () {
  "use strict";

  const defaults = {
    stliteVersion: "1.12.2",
    requirements: [],
    files: [],
    preload: false,
    key: "t",
    menu: true,
    fontSize: 18,
    appZoom: 1
  };
  const config = Object.assign({}, defaults, window.StlitePopupConfig || {});

  if (!/^[a-z0-9]$/i.test(config.key)) {
    console.warn("stlite-popup: key must be a letter or digit, using 't'");
    config.key = "t";
  }
  const KEY_LABEL = config.key.toUpperCase();

  const CHANNEL = "stlite-popup";
  const STORAGE_KEY = "stlite-popup:" + window.location.pathname;
  const FONT_KEY = STORAGE_KEY + ":font-size";
  const ZOOM_KEY = STORAGE_KEY + ":zoom";
  const DRAWER_KEY = STORAGE_KEY + ":drawer-width";
  // The code's share of the width, in percent, that dragging can give it
  const DRAWER_MIN = 15;
  const DRAWER_MAX = 85;
  const SCRATCH_KEY = STORAGE_KEY + ":scratchpad";
  const SCRATCH_ID = "scratch";
  const SCRATCH_TITLE = "Streamlit scratchpad";
  // What a new scratchpad holds
  const SCRATCH_START = [
    "import streamlit as st",
    "",
    'st.title("Scratchpad")',
    "",
    'name = st.text_input("Your name", "world")',
    'st.write(f"Hello, {name}!")',
    ""
  ].join("\n");
  // An app with no code of its own, for starting stlite before any button is used
  const BLANK_APP = "import streamlit as st\n";
  // Asking Streamlit to rerun returns at once. One that hasn't is stuck behind
  // app code that never finishes
  const RESPONSE_TIMEOUT = 10000;
  // Code importing a module no earlier run imported may first download its
  // package, and the rerun request only returns once that is done
  const NEW_IMPORTS_TIMEOUT = 90000;
  // Streamlit puts columns one under another in an app narrower than this
  const NARROW_APP = 640;

  // ---- The page inside the iframe -----------------------------------------

  // Stringified into the iframe, so it must not refer to anything outside itself
  function hostMain(base, zoom) {
    const CHANNEL = "stlite-popup";
    const ENTRYPOINT = "app.py";

    // What Streamlit does when a file is saved and runOnSave is on. `fresh`
    // also forgets the session state, as if the page had been reloaded.
    //
    // Code that doesn't compile is checked for first: Streamlit would report it
    // in a dialog which takes the keyboard from the code editor, and keeps it
    const RERUN = `
def _stlite_popup_syntax_error(code):
    import traceback
    try:
        compile(code, "app.py", "exec")
    except SyntaxError as error:
        return "".join(traceback.format_exception_only(type(error), error))
    return None

def _stlite_popup_rerun(fresh):
    from streamlit import runtime
    for info in runtime.get_instance()._session_mgr.list_active_sessions():
        session = info.session
        session._script_cache.clear()
        if fresh:
            session._session_state.clear()
            session.request_rerun(None)
        else:
            session.request_rerun(session._client_state)
`;

    let mount = null;
    let controller = null;
    let rerunReady = false;

    const send = (type, data) => window.parent.postMessage(Object.assign({ channel: CHANNEL, type }, data), "*");
    const message = (err) => String((err && err.message) || err);

    function decode(content) {
      const binary = atob(content);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }

    function start({ code, files, requirements }) {
      if (controller) controller.unmount();
      rerunReady = false;
      const appFiles = { [ENTRYPOINT]: code };
      for (const file of files) appFiles[file.path] = decode(file.content);

      controller = mount(
        {
          entrypoint: ENTRYPOINT,
          files: appFiles,
          requirements,
          // The extension reruns the app itself when its code changes, so
          // Streamlit's own "File change: Rerun?" prompt is turned off
          streamlitConfig: { "client.toolbarMode": "viewer", "server.fileWatcherType": "none" }
        },
        document.getElementById("root")
      );

      const kernel = controller._kernel;
      if (kernel && kernel.addEventListener) {
        kernel.addEventListener("loadProgress", (event) => send("status", { text: String(event.detail || "Loading…") }));
        // Python answers once the app's first run has loaded the packages its
        // imports need, which is after stlite says it has finished loading
        kernel.addEventListener("loadFinished", () => {
          const starting = controller;
          defineRerun()
            .then(() => {
              if (controller === starting) send("ready");
            })
            .catch((err) => send("failed", { text: message(err) }));
        });
        kernel.addEventListener("loadError", (event) => send("failed", { text: message(event.detail) }));
      }
    }

    // An app that shows why the code can't run. A JSON string is also a
    // Python string
    function syntaxErrorApp(report) {
      return (
        "import streamlit as st\n" +
        "st.error(\"This code has a syntax error, so the app can't run. Fix it and press Run app.\")\n" +
        "st.code(" + JSON.stringify(report) + ", language=None)\n"
      );
    }

    async function defineRerun() {
      if (!rerunReady) {
        await controller.runPython(RERUN);
        rerunReady = true;
      }
    }

    async function run({ id, code, fresh }) {
      try {
        await defineRerun();
        const report = await controller.runPython("_stlite_popup_syntax_error(" + JSON.stringify(code) + ")");
        await controller.writeFile(ENTRYPOINT, typeof report === "string" ? syntaxErrorApp(report) : code);
        await controller.runPython("_stlite_popup_rerun(" + (fresh ? "True" : "False") + ")");
        send("done", { id });
      } catch (err) {
        send("done", { id, error: message(err) });
      }
    }

    window.addEventListener("message", (event) => {
      const data = event.data;
      if (event.source !== window.parent || !data || data.channel !== CHANNEL) return;
      try {
        if (data.type === "start") start(data);
        else if (data.type === "run") run(data);
        else if (data.type === "zoom") document.documentElement.style.zoom = String(data.value);
      } catch (err) {
        send("failed", { text: message(err) });
      }
    });

    // Keys pressed in the app don't reach the slides' page
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented) send("escape");
    });

    document.documentElement.style.zoom = String(zoom);

    import(base + "stlite.js")
      .then((module) => {
        mount = module.mount;
        send("loaded");
      })
      .catch((err) => send("failed", { text: "stlite could not be downloaded: " + message(err) }));
  }

  function hostDocument() {
    const base = "https://cdn.jsdelivr.net/npm/@stlite/browser@" + config.stliteVersion + "/build/";
    const script = "(" + hostMain.toString() + ")(" + JSON.stringify(base) + ", " + JSON.stringify(zoom) + ");";
    return (
      "<!doctype html><html><head><meta charset=\"utf-8\">" +
      "<link rel=\"stylesheet\" href=\"" + base + "stlite.css\">" +
      "<style>html,body{margin:0;min-height:100%;}</style></head>" +
      "<body><div id=\"root\"></div>" +
      // Escaped so that no "</script>" in the code can end the element early
      "<script type=\"module\">" + script.replace(/<\//g, "<\\/") + "</scr" + "ipt>" +
      "</body></html>"
    );
  }

  // ---- State --------------------------------------------------------------

  const snippets = new Map();
  let active = null; // the snippet in the window

  // The app: "none" until first needed, then "starting" (stlite downloading),
  // "loading" (Python and packages), "ready", "busy" (asked to rerun) or "failed"
  let appState = "none";
  let appStatusText = "";
  let frame = null;
  let hostLoaded = false;
  let started = false;
  let appSnippet = null; // the button whose code was last asked for
  let appCode = null; // the code last asked for
  let kernelCode = null; // the code last given to the app, which may still be starting
  let stuck = false;
  let imported = new Set(); // modules the app's code has imported since Python started
  let request = null; // { id, code, timer }
  let late = null; // a request that took too long, which may yet be answered
  let nextRequest = 1;

  let deck = null;
  let ui = null;
  let editor = null;
  let isOpen = false;
  let editing = false;
  let previousKeyboard = true;
  let previousFocus = null;
  let zoom = config.appZoom;

  function snippet(number) {
    const id = String(number);
    let found = snippets.get(id);
    if (!found) {
      const source = document.getElementById("stlite-popup-snippet-" + id);
      if (!source) return null;
      const data = JSON.parse(source.textContent);
      found = {
        id,
        original: data.code,
        code: data.code,
        title: data.title || null,
        // true or false: open with the code showing or hidden; null: as last time
        openCode: typeof data.openCode === "boolean" ? data.openCode : null
      };
      snippets.set(id, found);
    }
    return found;
  }

  function scratchPad() {
    let found = snippets.get(SCRATCH_ID);
    if (!found) {
      let saved = null;
      try {
        saved = window.localStorage.getItem(SCRATCH_KEY);
      } catch (err) {
        /* storage unavailable: start afresh */
      }
      found = { id: SCRATCH_ID, original: SCRATCH_START, code: saved === null ? SCRATCH_START : saved, title: SCRATCH_TITLE };
      snippets.set(SCRATCH_ID, found);
    }
    return found;
  }

  // ---- Remembering the scratchpad -----------------------------------------

  let saveTimer = null;

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveScratchpad, 400);
  }

  function saveScratchpad() {
    clearTimeout(saveTimer);
    const pad = snippets.get(SCRATCH_ID);
    if (!pad) return;
    try {
      if (pad.code === SCRATCH_START) window.localStorage.removeItem(SCRATCH_KEY);
      else window.localStorage.setItem(SCRATCH_KEY, pad.code);
    } catch (err) {
      /* storage unavailable or full */
    }
  }

  // ---- Helpers ------------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, title, onClick, className) {
    const node = el("button", className || "sp-button", label);
    node.type = "button";
    node.title = title;
    node.addEventListener("click", onClick);
    return node;
  }

  function remember(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function recall(key) {
    try {
      return parseFloat(window.localStorage.getItem(key));
    } catch (err) {
      return NaN;
    }
  }

  // ---- The app ------------------------------------------------------------

  function post(type, data) {
    if (frame && frame.contentWindow) {
      frame.contentWindow.postMessage(Object.assign({ channel: CHANNEL, type }, data), "*");
    }
  }

  function startHost() {
    if (frame) return;
    build();
    frame = el("iframe", "sp-frame");
    frame.title = "Streamlit app";
    // Clipboard for st.code's copy button, downloads for st.download_button
    frame.setAttribute("allow", "clipboard-write");
    frame.srcdoc = hostDocument();
    ui.app.prepend(frame);
    setAppState("starting", "Downloading stlite…");
  }

  // Run `code` as the app. `fresh` clears the session state first
  function showApp(code, fresh) {
    appCode = code;
    startHost();

    if (!started) {
      if (hostLoaded) startApp();
      return;
    }
    // Still starting: it runs the latest code once it is ready
    if (appState === "loading" || appState === "starting") return;

    if (stuck || appState === "failed") restartApp();
    else sendRun(code, fresh);
  }

  function startApp() {
    started = true;
    stuck = false;
    kernelCode = appCode === null ? BLANK_APP : appCode;
    imported = importsOf(kernelCode);
    post("start", { code: kernelCode, files: config.files || [], requirements: config.requirements || [] });
    setAppState("loading", "Starting Python…");
  }

  // A new Python, for when the app is stuck or failed to start
  function restartApp() {
    clearRequest();
    if (hostLoaded) startApp();
    else started = false;
  }

  function sendRun(code, fresh) {
    clearRequest();
    const id = nextRequest++;
    const loading = [...importsOf(code)].some((name) => !imported.has(name));
    request = {
      id,
      code,
      timer: setTimeout(() => {
        if (!request || request.id !== id) return;
        late = request;
        request = null;
        stuck = true;
        setAppState("failed", "Not responding: Restart app");
      }, loading ? NEW_IMPORTS_TIMEOUT : RESPONSE_TIMEOUT)
    };
    kernelCode = code;
    setAppState("busy", "Updating…");
    post("run", { id, code, fresh });
  }

  // The top-level modules that code imports, as far as a quick look can tell
  function importsOf(code) {
    const names = new Set();
    for (const line of code.split(/\r?\n/)) {
      const from = /^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line);
      const plain = from ? null : /^\s*import\s+([^#;]+)/.exec(line);
      const modules = from ? [from[1]] : plain ? plain[1].split(",") : [];
      for (const module of modules) {
        const name = module.trim().split(/[\s.]/)[0];
        if (name) names.add(name);
      }
    }
    return names;
  }

  function clearRequest() {
    if (request) clearTimeout(request.timer);
    request = null;
    late = null;
  }

  function onHostMessage(event) {
    const data = event.data;
    if (!frame || event.source !== frame.contentWindow || !data || data.channel !== CHANNEL) return;

    if (data.type === "loaded") {
      hostLoaded = true;
      if (appCode !== null && !started) startApp();
    } else if (data.type === "status") {
      if (appState === "loading") setAppState("loading", data.text);
    } else if (data.type === "ready") {
      setAppState("ready", "Ready");
      // A button pressed, or code run, while it was starting
      if (appCode !== null && appCode !== kernelCode) sendRun(appCode, true);
    } else if (data.type === "failed") {
      clearRequest();
      setAppState("failed", "Failed: " + data.text);
      console.warn("stlite-popup: " + data.text);
    } else if (data.type === "done") {
      if (late && late.id === data.id && !request && appState === "failed") {
        // It was only slow: the app is fine after all
        late = null;
        if (data.error) return;
        stuck = false;
        for (const name of importsOf(kernelCode)) imported.add(name);
        setAppState("ready", "Ready");
        return;
      }
      if (!request || request.id !== data.id) return;
      const code = request.code;
      clearRequest();
      if (data.error) {
        // The rerun request itself failed, so start a new Python instead
        console.warn("stlite-popup: could not rerun the app, restarting it: " + data.error);
        restartApp();
      } else {
        for (const name of importsOf(code)) imported.add(name);
        setAppState("ready", "Ready");
      }
    } else if (data.type === "escape") {
      close();
    }
  }

  function setAppState(state, text) {
    appState = state;
    appStatusText = text;
    updateWarmups();
    if (!ui) return;
    const shown = state === "busy" ? "loading" : state;
    ui.status.className = "sp-status is-" + shown;
    ui.status.textContent = text;
    ui.loading.hidden = !(state === "starting" || state === "loading");
    ui.loadingText.textContent = text;
  }

  // ---- Editor -------------------------------------------------------------

  function textareaEditor(parent) {
    const area = el("textarea", "sp-textarea");
    area.spellcheck = false;
    area.setAttribute("aria-label", "App code");
    parent.appendChild(area);

    area.addEventListener("input", () => onEdit(area.value));
    area.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        event.preventDefault();
        runFromEditor();
      } else if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        area.setRangeText("    ", area.selectionStart, area.selectionEnd, "end");
        onEdit(area.value);
      }
    });

    return {
      getValue: () => area.value,
      setValue: (text) => {
        area.value = text;
      },
      focus: () => area.focus()
    };
  }

  // The look comes from the --sp-* variables in stlite-popup.css
  function editorTheme(cm) {
    const v = (name) => "var(--sp-" + name + ")";
    const theme = cm.EditorView.theme({
      "&": { color: v("editor-text"), backgroundColor: v("editor-bg") },
      "&.cm-focused": { outline: "none" },
      ".cm-content": { caretColor: v("caret") },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: v("caret") },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        { backgroundColor: v("selection") },
      ".cm-activeLine": { backgroundColor: "#6699ff0b" },
      ".cm-selectionMatch": { backgroundColor: "#aafe661a" },
      ".cm-searchMatch": { backgroundColor: "#72a1ff59", outline: "1px solid #457dff" },
      ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "#6199ff2f" },
      "&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket": { backgroundColor: "#bad0f847" },
      ".cm-gutters": { backgroundColor: v("editor-bg"), color: v("gutter-text"), border: "none" },
      ".cm-activeLineGutter": { backgroundColor: v("highlight") },
      ".cm-foldPlaceholder": { backgroundColor: "transparent", border: "none", color: v("gutter-text") },
      ".cm-tooltip": { border: "none", backgroundColor: v("tooltip-bg"), color: v("text") },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: v("highlight"), color: v("editor-text") },
      ".cm-panels": { backgroundColor: v("editor-panel"), color: v("editor-text") },
      ".cm-panels.cm-panels-top": { borderBottom: "1px solid " + v("border") },
      ".cm-panels.cm-panels-bottom": { borderTop: "1px solid " + v("border") },
      ".cm-textfield": { backgroundColor: v("bg"), color: v("text"), border: "1px solid " + v("border") },
      ".cm-button, .cm-button:active": {
        backgroundImage: "none",
        backgroundColor: v("button-bg"),
        color: v("button-text"),
        border: "1px solid " + v("button-border")
      },
      ".cm-panel button[name=close]": { color: v("editor-text") }
    });

    const t = cm.tags;
    const highlighting = cm.HighlightStyle.define([
      { tag: t.keyword, color: v("syntax-keyword") },
      { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], color: v("syntax-name") },
      { tag: [t.function(t.variableName), t.labelName], color: v("syntax-function") },
      { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: v("syntax-constant") },
      { tag: [t.definition(t.name), t.separator], color: v("editor-text") },
      { tag: t.number, color: v("syntax-number") },
      { tag: [t.typeName, t.className, t.changed, t.annotation, t.modifier, t.self, t.namespace], color: v("syntax-type") },
      { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)], color: v("syntax-operator") },
      { tag: [t.meta, t.comment], color: v("syntax-comment") },
      { tag: [t.atom, t.bool, t.special(t.variableName)], color: v("syntax-constant") },
      { tag: [t.processingInstruction, t.string, t.inserted], color: v("syntax-string") },
      { tag: t.invalid, color: v("syntax-invalid") }
    ]);

    return [theme, cm.syntaxHighlighting(highlighting)];
  }

  function codeMirrorEditor(parent, cm) {
    const extensions = [
      cm.Prec.highest(
        cm.keymap.of([
          { key: "Mod-Enter", run: () => (runFromEditor(), true) },
          { key: "Shift-Enter", run: () => (runFromEditor(), true) }
        ])
      ),
      cm.basicSetup,
      cm.keymap.of([cm.indentWithTab]),
      cm.indentUnit.of("    "),
      cm.python(),
      editorTheme(cm),
      // The code has less than half the window, so long lines wrap
      cm.EditorView.lineWrapping,
      cm.EditorView.contentAttributes.of({ "aria-label": "App code" }),
      cm.EditorView.updateListener.of((update) => {
        if (update.docChanged) onEdit(update.state.doc.toString());
      })
    ];

    const newState = (doc) => cm.EditorState.create({ doc, extensions });
    const instance = new cm.EditorView({ state: newState(""), parent });

    return {
      getValue: () => instance.state.doc.toString(),
      // A new state, so that undo can't bring back another button's code
      setValue: (text) => instance.setState(newState(text)),
      focus: () => instance.focus()
    };
  }

  function makeEditor(parent) {
    const cm = window.StlitePopupCodeMirror;
    if (cm) {
      try {
        return codeMirrorEditor(parent, cm);
      } catch (err) {
        console.warn("stlite-popup: using a plain editor, CodeMirror did not start", err);
      }
    }
    return textareaEditor(parent);
  }

  function onEdit(value) {
    if (!active) return;
    active.code = value;
    if (active.id === SCRATCH_ID) saveSoon();
  }

  function runFromEditor() {
    if (!active || !editor) return;
    active.code = editor.getValue();
    appSnippet = active.id;
    showApp(active.code, false);
  }

  function focusEditor() {
    if (editor && isOpen && editing) editor.focus();
  }

  // ---- The window ---------------------------------------------------------

  function setFontSize(size) {
    config.fontSize = Math.min(40, Math.max(10, size));
    ui.root.style.setProperty("--sp-font-size", config.fontSize + "px");
  }

  function changeFontSize(step) {
    setFontSize(config.fontSize + step);
    remember(FONT_KEY, config.fontSize);
  }

  function setZoom(value) {
    zoom = Math.round(Math.min(3, Math.max(0.5, value)) * 100) / 100;
    ui.zoom.textContent = Math.round(zoom * 100) + "%";
    post("zoom", { value: zoom });
    updateNarrowHint();
  }

  function changeZoom(step) {
    setZoom(zoom + step);
    remember(ZOOM_KEY, zoom);
  }

  function setEditing(value) {
    editing = value;
    ui.root.classList.toggle("is-editing", editing);
    ui.edit.setAttribute("aria-pressed", String(editing));
    ui.edit.textContent = editing ? "Hide code" : "Edit code";
    if (editing) ui.divider.setAttribute("aria-valuenow", String(Math.round(drawerShare())));
    updateNarrowHint();
    if (editing) setTimeout(focusEditor, 0);
  }

  // The code's share of the width, in percent. Set on the window itself, so it
  // wins over a --sp-drawer-width from the deck's stylesheet
  function setDrawerWidth(percent) {
    const value = Math.round(Math.min(DRAWER_MAX, Math.max(DRAWER_MIN, percent)) * 10) / 10;
    ui.root.style.setProperty("--sp-drawer-width", value + "%");
    ui.divider.setAttribute("aria-valuenow", String(Math.round(value)));
    return value;
  }

  // Back to the stylesheet's share
  function resetDrawerWidth() {
    ui.root.style.removeProperty("--sp-drawer-width");
    try {
      window.localStorage.removeItem(DRAWER_KEY);
    } catch (err) {
      /* storage unavailable */
    }
    ui.divider.setAttribute("aria-valuenow", String(Math.round(drawerShare())));
  }

  // The code's share of the width as laid out, in percent: 0 while it is hidden
  function drawerShare() {
    const whole = ui.body.getBoundingClientRect().width;
    return whole > 0 ? (ui.drawer.getBoundingClientRect().width / whole) * 100 : 0;
  }

  // The line between the code and the app: drag it, use the arrow keys on it,
  // or double-click it to go back to the stylesheet's share
  function makeDivider(divider, body) {
    let dragging = null; // the pointer's id
    let grab = 0; // where on the line it was grabbed, so that it doesn't jump

    function shareAt(clientX) {
      const box = body.getBoundingClientRect();
      return ((clientX - grab - box.left) / box.width) * 100;
    }

    let moved = false;

    function stop() {
      if (dragging === null) return;
      dragging = null;
      ui.root.classList.remove("is-resizing");
      if (moved) remember(DRAWER_KEY, setDrawerWidth(drawerShare()));
    }

    divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = event.pointerId;
      moved = false;
      grab =event.clientX - divider.getBoundingClientRect().left;
      divider.setPointerCapture(event.pointerId);
      ui.root.classList.add("is-resizing");
    });
    divider.addEventListener("pointermove", (event) => {
      if (event.pointerId !== dragging) return;
      moved = true;
      setDrawerWidth(shareAt(event.clientX));
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      divider.addEventListener(type, (event) => {
        if (event.pointerId === dragging) stop();
      });
    }
    divider.addEventListener("dblclick", resetDrawerWidth);

    divider.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 10 : 2;
      const now = drawerShare();
      let next = null;
      if (event.key === "ArrowLeft") next = now - step;
      else if (event.key === "ArrowRight") next = now + step;
      else if (event.key === "Home") next = DRAWER_MIN;
      else if (event.key === "End") next = DRAWER_MAX;
      if (next === null) return;
      event.preventDefault();
      remember(DRAWER_KEY, setDrawerWidth(next));
    });
  }

  // The app's own width, as Streamlit sees it
  function updateNarrowHint() {
    if (!ui) return;
    const width = ui.app.clientWidth / zoom;
    ui.narrow.hidden = !(editing && width > 0 && width < NARROW_APP);
  }

  function build() {
    if (ui) return;

    const root = el("div", "stlite-popup is-closed");
    root.inert = true;
    const panel = el("div", "sp-panel");
    panel.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Streamlit app");

    const header = el("div", "sp-header");
    const title = el("span", "sp-title");
    const status = el("span", "sp-status");
    status.setAttribute("role", "status");
    const edit = button("Edit code", "Show the app's code, to change it and run it again", () => setEditing(!editing), "sp-button sp-edit");
    const zoomLabel = el("span", "sp-zoom");
    const reset = button("Reset to original", "", () => resetSnippet());
    header.append(
      title,
      status,
      el("span", "sp-spacer"),
      edit,
      button("Restart app", "Run the app again from the start, with every widget back to its default", () => {
        if (appCode !== null) restartFresh();
      }),
      reset,
      button("−", "Zoom the app out", () => changeZoom(-0.1), "sp-button sp-small"),
      zoomLabel,
      button("+", "Zoom the app in", () => changeZoom(0.1), "sp-button sp-small"),
      button("✕", "Close (Esc)", close, "sp-button sp-close")
    );

    const body = el("div", "sp-body");

    const drawer = el("div", "sp-drawer");
    const toolbar = el("div", "sp-toolbar");
    toolbar.append(
      button("▶ Run app", "Run the changed code (Ctrl+Enter or Shift+Enter)", () => {
        runFromEditor();
        focusEditor();
      }, "sp-button sp-run-button"),
      el("span", "sp-hint", "Ctrl+Enter"),
      el("span", "sp-spacer"),
      button("A−", "Smaller code", () => changeFontSize(-2), "sp-button sp-small"),
      button("A+", "Larger code", () => changeFontSize(2), "sp-button sp-small")
    );
    const editorHost = el("div", "sp-editor");
    const narrow = el("div", "sp-narrow", "The app is narrow, so Streamlit puts columns one under another. Hide the code to see the full layout.");
    narrow.hidden = true;
    drawer.append(toolbar, editorHost, narrow);

    const app = el("div", "sp-app");
    const loading = el("div", "sp-loading");
    const loadingText = el("div", "sp-loading-text");
    loading.append(el("div", "sp-spinner"), loadingText, el("div", "sp-loading-note", "The first app takes a little while to start: Python and its packages are downloading."));
    app.append(loading);

    const divider = el("div", "sp-divider");
    divider.tabIndex = 0;
    divider.title = "Drag to resize the code and the app (double-click to reset)";
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-orientation", "vertical");
    divider.setAttribute("aria-label", "Resize the code and the app");
    divider.setAttribute("aria-valuemin", String(DRAWER_MIN));
    divider.setAttribute("aria-valuemax", String(DRAWER_MAX));

    body.append(drawer, divider, app);
    panel.append(header, body);
    root.appendChild(panel);
    document.body.appendChild(root);

    ui = { root, panel, title, status, edit, reset, zoom: zoomLabel, body, drawer, divider, app, loading, loadingText, narrow, editorHost };
    makeDivider(divider, body);

    // Caught on the way down, ahead of CodeMirror, which may keep Esc for a
    // completion or search on screen
    root.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || root.querySelector(".cm-tooltip-autocomplete, .cm-search")) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      },
      true
    );

    // Keys, wheel and swipes inside the window must not reach the deck
    for (const type of ["keydown", "keyup", "keypress", "wheel", "touchstart", "touchmove", "touchend", "pointerdown", "pointerup"]) {
      root.addEventListener(type, (event) => event.stopPropagation(), { passive: type !== "keydown" });
    }
    root.addEventListener("click", (event) => {
      if (event.target === root) close();
    });

    new ResizeObserver(updateNarrowHint).observe(app);

    const size = recall(FONT_KEY);
    setFontSize(isNaN(size) ? config.fontSize : size);
    const savedZoom = recall(ZOOM_KEY);
    setZoom(isNaN(savedZoom) ? zoom : savedZoom);
    const savedDrawer = recall(DRAWER_KEY);
    if (!isNaN(savedDrawer)) setDrawerWidth(savedDrawer);
    setAppState(appState, appStatusText || "Not started");

    editor = makeEditor(editorHost);
  }

  function restartFresh() {
    if (stuck || appState === "failed") restartApp();
    else if (appState === "ready" || appState === "busy") sendRun(appCode, true);
  }

  function resetSnippet() {
    if (!active) return;
    active.code = active.original;
    editor.setValue(active.code);
    if (active.id === SCRATCH_ID) saveScratchpad();
    appSnippet = active.id;
    showApp(active.code, true);
    focusEditor();
  }

  // Keys pressed while focus has strayed outside the window
  function strayKeys(event) {
    if (ui.root.contains(event.target)) return;
    event.stopImmediatePropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  function open(item, title) {
    build();
    active = item;
    ui.title.textContent = title;
    editor.setValue(item.code);
    const scratch = item.id === SCRATCH_ID;
    ui.root.classList.toggle("is-scratchpad", scratch);
    ui.reset.textContent = scratch ? "Start again" : "Reset to original";
    ui.reset.title = scratch
      ? "Replace the scratchpad's code with the starting example, and restart the app"
      : "Put back this slide's code, and restart the app";

    if (!isOpen) {
      isOpen = true;
      previousFocus = document.activeElement;
      previousKeyboard = deck.getConfig().keyboard;
      deck.configure({ keyboard: false });
      window.addEventListener("keydown", strayKeys, true);
      ui.root.inert = false;
      ui.root.classList.remove("is-closed");
    }

    // The app keeps running between opens, so only change it for another button
    if (appSnippet !== item.id || !started) {
      appSnippet = item.id;
      showApp(item.code, true);
    }

    updateNarrowHint();
    setTimeout(() => (editing ? focusEditor() : ui.panel.focus()), 0);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    ui.root.classList.add("is-closed");
    ui.root.inert = true;
    window.removeEventListener("keydown", strayKeys, true);
    deck.configure({ keyboard: previousKeyboard });
    if (document.activeElement && ui.root.contains(document.activeElement)) document.activeElement.blur();
    if (previousFocus && previousFocus !== document.body && previousFocus.isConnected) {
      // Not back onto a button: Space would press it instead of advancing
      if (previousFocus.tagName !== "BUTTON") previousFocus.focus();
      else previousFocus.blur();
    }
    window.focus();
    if (snippets.has(SCRATCH_ID)) saveScratchpad();
  }

  // The scratchpad is for writing code, so it opens with the code showing
  function openScratchpad() {
    build();
    if (!editing) setEditing(true);
    open(scratchPad(), SCRATCH_TITLE);
  }

  function openSnippet(trigger) {
    const item = snippet(trigger.getAttribute("data-snippet"));
    if (!item) return;
    const slide = trigger.closest("section");
    const heading = slide && slide.querySelector("h1, h2, h3");
    const name = heading ? heading.textContent.trim() : "";
    trigger.blur();
    build();
    if (item.openCode !== null && editing !== item.openCode) setEditing(item.openCode);
    open(item, item.title || (name ? "Try it: " + name : "Try it"));
  }

  // ---- Warming up ---------------------------------------------------------

  // Starts the app without opening the window. With the page's first app, so
  // that the packages its imports need are loaded while starting rather than
  // on the first rerun
  function warmUp() {
    if (frame) return;
    const first = document.querySelector(".stlite-popup-try[data-snippet]");
    const found = first && snippet(first.dataset.snippet);
    showApp(found ? found.code : BLANK_APP, true);
  }

  function warmupText(label) {
    if (!frame) return label;
    switch (appState) {
      case "starting":
      case "loading":
        return "Starting Streamlit…";
      case "ready":
      case "busy":
        return "Streamlit ready: open scratchpad";
      case "failed":
        return "Streamlit failed: try again";
      default:
        return label;
    }
  }

  function updateWarmups() {
    for (const node of document.querySelectorAll(".stlite-popup-warmup")) {
      const state = frame ? appState : "none";
      node.textContent = warmupText(node.getAttribute("data-label") || "Warm up Streamlit");
      node.setAttribute("data-state", state);
      node.title = state === "starting" || state === "loading" ? appStatusText : "";
    }
  }

  function onWarmup(trigger) {
    trigger.blur();
    if (!frame) warmUp();
    else if (appState === "ready" || appState === "busy") openScratchpad();
    else if (appState === "failed") {
      if (hostLoaded) {
        restartApp();
      } else {
        // stlite itself didn't download: try that again
        started = false;
        frame.srcdoc = hostDocument();
        setAppState("starting", "Downloading stlite…");
      }
    }
  }

  // ---- Ways in to the scratchpad ------------------------------------------

  // Quarto builds the Tools panel from its menu config: a list of
  // `li.slide-tool-item[data-item]`, each holding an <a> with a click handler
  function addMenuItem(toolsList) {
    const items = Array.from(toolsList.querySelectorAll("li[data-item]"));
    const next = items.reduce((max, li) => Math.max(max, parseInt(li.getAttribute("data-item"), 10) || 0), -1) + 1;

    const li = el("li", "slide-tool-item stlite-popup-item");
    li.setAttribute("data-item", String(next));

    const link = el("a");
    link.href = "#";
    link.append(el("kbd", null, config.key), " " + SCRATCH_TITLE);
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const menu = deck.getPlugin && deck.getPlugin("menu");
      if (menu && typeof menu.closeMenu === "function") menu.closeMenu();
      // After the menu has restored the keyboard setting
      setTimeout(openScratchpad, 0);
    });

    li.appendChild(link);
    toolsList.appendChild(li);
  }

  function findToolsList() {
    const tool = document.querySelector(".slide-menu .slide-tool-item");
    return tool ? tool.closest("ul") : null;
  }

  // The menu plugin may build its panels after Reveal is ready
  function whenMenuReady() {
    const list = findToolsList();
    if (list) {
      addMenuItem(list);
      return;
    }
    const observer = new MutationObserver(() => {
      const found = findToolsList();
      if (found) {
        observer.disconnect();
        clearTimeout(giveUp);
        addMenuItem(found);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const giveUp = setTimeout(() => observer.disconnect(), 10000);
  }

  // ---- Wiring into Reveal -------------------------------------------------

  function init() {
    const search = window.location.search;
    const printing =
      (typeof deck.isPrintView === "function" && deck.isPrintView()) || /print-pdf|view=print/i.test(search);
    // The speaker view's slide previews load the deck with `?receiver`
    if (printing || /receiver/i.test(search)) return;

    window.addEventListener("message", onHostMessage);
    document.addEventListener("click", (event) => {
      if (!event.target.closest) return;
      const trigger = event.target.closest(".stlite-popup-try");
      if (trigger) openSnippet(trigger);
      const warmup = event.target.closest(".stlite-popup-warmup");
      if (warmup) onWarmup(warmup);
    });
    updateWarmups();

    deck.addKeyBinding({ keyCode: KEY_LABEL.charCodeAt(0), key: KEY_LABEL, description: SCRATCH_TITLE }, openScratchpad);
    if (config.menu) whenMenuReady();
    window.addEventListener("pagehide", () => {
      if (snippets.has(SCRATCH_ID)) saveScratchpad();
    });

    if (config.preload) {
      if (window.requestIdleCallback) window.requestIdleCallback(warmUp, { timeout: 3000 });
      else setTimeout(warmUp, 1000);
    }
  }

  function start() {
    deck = window.Reveal;
    if (!deck) return;
    if (deck.isReady && deck.isReady()) init();
    else deck.on("ready", init);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
