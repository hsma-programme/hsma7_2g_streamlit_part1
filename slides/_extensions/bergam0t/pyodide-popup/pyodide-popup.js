// pyodide-popup: a Python window over a revealjs presentation.
//
// Python (Pyodide) runs in a Web Worker so that a long or stuck run never
// freezes the slides. Nothing is downloaded until the window is first opened
// (or, with `preload: idle`, until the deck is ready and the browser is idle).

(function () {
  "use strict";

  const defaults = {
    key: "y",
    menu: true,
    button: true,
    preload: false,
    packages: [],
    files: [],
    fontSize: 20,
    pyodideVersion: "314.0.8",
    tryAll: false
  };
  const config = Object.assign({}, defaults, window.PyodidePopupConfig || {});

  if (!/^[a-z0-9]$/i.test(config.key)) {
    console.warn("pyodide-popup: key must be a letter or digit, using 'y'");
    config.key = "y";
  }

  const KEY_LABEL = config.key.toUpperCase();
  const STORAGE_KEY = "pyodide-popup:" + window.location.pathname;
  const FONT_KEY = STORAGE_KEY + ":font-size";
  const SPLIT_KEY = STORAGE_KEY + ":editor-size";
  // The least height, in pixels, that dragging the splitter leaves the output and the editor
  const MIN_PANE = 80;
  const MAX_SAVED_RUNS = 50;
  // The group shared by the buttons which `try-all` adds
  const TRY_ALL_GROUP = "try-all";

  // ---- The worker ---------------------------------------------------------

  // Python side of the worker. Runs in its own globals, apart from the user's
  const PYTHON_HELPERS = `
import base64, builtins, importlib.util, io, json, linecache, os, sys, traceback, warnings
from pyodide.code import eval_code_async

os.environ["MPLBACKEND"] = "Agg"
warnings.filterwarnings("ignore", message=".*non-interactive.*")

_namespaces = {}
_figures = []  # [type, content] pairs, in the order they were shown
_count = 0

def _no_input(*args, **kwargs):
    raise RuntimeError("input() isn't available here: assign the value to a variable instead")

builtins.input = _no_input

# So that each printed line shows as it happens, not when the run ends
for _stream in (sys.stdout, sys.stderr):
    _stream.reconfigure(line_buffering=True)

def _capture_figures(*args, **kwargs):
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    for number in plt.get_fignums():
        buffer = io.BytesIO()
        plt.figure(number).savefig(buffer, format="png", bbox_inches="tight", dpi=130)
        url = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
        _figures.append(["figure", url])
    plt.close("all")

def prepare_plots():
    import matplotlib.pyplot as plt
    plt.show = _capture_figures

# Plotly draws with JavaScript, so its figures go to the page as data. The page
# is told which plotly.js this version of Plotly was written for
def _show_plotly(fig, renderer=None, validate=True, **kwargs):
    import plotly.io
    from plotly.offline import get_plotlyjs_version
    _figures.append(["plotly", json.dumps({
        "version": get_plotlyjs_version(),
        "figure": json.loads(plotly.io.to_json(fig, validate=validate)),
        "config": kwargs.get("config") or {},
    })])

# Replaces plotly.io.show, which fig.show() calls, as soon as plotly.io has been
# imported: that can be at any time, as the user may install Plotly mid-run
class _PlotlyImport:
    def find_spec(self, name, path=None, target=None):
        if name != "plotly.io":
            return None
        sys.meta_path.remove(self)
        spec = importlib.util.find_spec(name)
        if spec is None or spec.loader is None:
            sys.meta_path.insert(0, self)
            return spec
        execute = spec.loader.exec_module
        def exec_module(module):
            execute(module)
            module.show = _show_plotly
        spec.loader.exec_module = exec_module
        return spec

sys.meta_path.insert(0, _PlotlyImport())

def _is_plotly(value):
    module = sys.modules.get("plotly.basedatatypes")
    return module is not None and isinstance(value, module.BaseFigure)

# One of the deck's \`files\`. Returns the source of a Python module, so that
# the packages it imports can be loaded
def add_file(path, content):
    data = base64.b64decode(content)
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    with open(path, "wb") as file:
        file.write(data)
    importlib.invalidate_caches()
    if path.endswith(".py"):
        return data.decode("utf-8", "replace")

def reset(name):
    _namespaces.pop(name, None)

def _format_error(error):
    tb = error.__traceback__
    while tb is not None and not tb.tb_frame.f_code.co_filename.startswith("<run "):
        tb = tb.tb_next
    if tb is None:
        return "".join(traceback.format_exception_only(type(error), error))
    report = traceback.TracebackException(type(error), error, tb)
    # Leave out this helper's own frames, such as the stand-in for input()
    report.stack = traceback.StackSummary.from_list([f for f in report.stack if f.filename != "<exec>"])
    return "".join(report.format())

# Lets tracebacks show the offending line
def _remember(filename, code):
    linecache.cache[filename] = (len(code), None, code.splitlines(True), filename)
    return filename

# Fresh variables get the deck's setup code first. If that fails they are thrown
# away, so that the next run tries again
async def _set_up(name, blocks):
    namespace = _namespaces[name] = {"__name__": "__main__"}
    try:
        for index, block in enumerate(blocks):
            filename = _remember(f"<run {_count} setup {index}>", block)
            await eval_code_async(block, globals=namespace, filename=filename)
    except BaseException:
        del _namespaces[name]
        raise

async def run(code, name, setup):
    global _count
    _count += 1
    filename = _remember(f"<run {_count}>", code)
    out = {"kind": None, "value": None, "error": None, "figures": []}
    _figures.clear()
    in_setup = False
    try:
        if name not in _namespaces:
            in_setup = True
            await _set_up(name, json.loads(setup))
            in_setup = False
        namespace = _namespaces[name]
        value = await eval_code_async(
            code, globals=namespace, filename=filename, return_mode="last_expr"
        )
        if value is not None:
            namespace["_"] = value
            rich = None
            plotly_figure = _is_plotly(value)
            if not plotly_figure and not isinstance(value, type):
                method = getattr(value, "_repr_html_", None)
                if callable(method):
                    rich = method()
            if plotly_figure:
                _show_plotly(value)
            elif rich:
                out["kind"], out["value"] = "html", rich
            else:
                text = repr(value)
                if len(text) > 100000:
                    text = text[:100000] + " ... (truncated)"
                out["kind"], out["value"] = "result", text
    except BaseException as error:
        out["error"] = _format_error(error)
        if in_setup:
            out["error"] = "The setup code failed, so this was not run.\\n" + out["error"]
    try:
        _capture_figures()
    except Exception as error:
        out["error"] = (out["error"] or "") + _format_error(error)
    out["figures"] = list(_figures)
    for stream in (sys.stdout, sys.stderr):
        stream.flush()
    return json.dumps(out)
`;

  // Stringified into the worker's URL, so it must not refer to anything outside itself
  function workerMain() {
    let pyodide = null;
    let helpers = null;
    let plotsReady = false;
    let runId = null;

    const LIMIT = 200000;
    let sent = 0;
    let pending = [];
    let windowStart = 0;
    let windowCount = 0;

    function flush() {
      for (const item of pending) {
        self.postMessage({ type: "output", id: runId, stream: item.stream, text: item.text });
      }
      pending = [];
    }

    // Send output as it arrives, but group it when it comes very fast
    function emit(stream, text) {
      if (sent > LIMIT) return;
      sent += text.length;
      if (sent > LIMIT) text += "\n... output truncated\n";

      const last = pending[pending.length - 1];
      if (last && last.stream === stream) last.text += text;
      else pending.push({ stream, text });

      const now = performance.now();
      if (now - windowStart > 100) {
        windowStart = now;
        windowCount = 0;
      }
      windowCount += 1;
      if (windowCount < 50) flush();
    }

    function writer(stream) {
      const decoder = new TextDecoder();
      return {
        isatty: true,
        write: (buffer) => {
          emit(stream, decoder.decode(buffer, { stream: true }));
          return buffer.length;
        }
      };
    }

    const status = (text) => self.postMessage({ type: "status", text });

    async function init({ indexURL, packages, files, helperCode }) {
      status("Loading Python…");
      const { loadPyodide } = await import(indexURL + "pyodide.mjs");
      pyodide = await loadPyodide({ indexURL });
      pyodide.setStdout(writer("stdout"));
      pyodide.setStderr(writer("stderr"));

      helpers = pyodide.toPy({});
      await pyodide.runPythonAsync(helperCode, { globals: helpers });

      const warnings = [];
      if (packages.length) {
        status("Installing " + packages.join(", ") + "…");
        warnings.push(await install(packages));
      }
      for (const file of files) {
        try {
          const source = helpers.get("add_file")(file.path, file.content);
          if (source) await pyodide.loadPackagesFromImports(source, { messageCallback: () => {} });
        } catch (err) {
          warnings.push("Could not add " + file.path + ": " + lastLine(err));
        }
      }
      self.postMessage({ type: "ready", warning: warnings.filter(Boolean).join("\n") || null });
    }

    // Only the last line of a Python traceback says anything useful here
    function lastLine(err) {
      return String((err && err.message) || err).trim().split("\n").pop();
    }

    // Returns what to warn about, or null
    async function install(packages) {
      let micropip;
      try {
        await pyodide.loadPackage("micropip");
        micropip = pyodide.pyimport("micropip");
        await micropip.install(packages);
        return null;
      } catch (err) {
        if (!micropip) return "Could not install packages: " + lastLine(err);
      }
      // One at a time, so that one bad name doesn't stop the others
      const failed = [];
      for (const name of packages) {
        try {
          await micropip.install(name);
        } catch (err) {
          failed.push("Could not install " + name + ": " + lastLine(err));
        }
      }
      return failed.length ? failed.join("\n") : null;
    }

    async function run({ id, code, ns, setup }) {
      runId = id;
      sent = 0;
      let result;
      try {
        // One at a time: a syntax error in one would hide the others' imports
        for (const source of [...setup, code]) {
          await pyodide.loadPackagesFromImports(source, {
            messageCallback: () => {},
            errorCallback: (text) => emit("stderr", text + "\n")
          });
        }
        if (!plotsReady && pyodide.loadedPackages.matplotlib) {
          helpers.get("prepare_plots")();
          plotsReady = true;
        }
        result = JSON.parse(await helpers.get("run")(code, ns, JSON.stringify(setup)));
      } catch (err) {
        result = { error: String((err && err.message) || err), figures: [] };
      }
      flush();
      self.postMessage({ type: "done", id, result });
    }

    self.onmessage = async (event) => {
      const message = event.data;
      try {
        if (message.type === "init") await init(message);
        else if (message.type === "run") await run(message);
        else if (message.type === "reset" && helpers) helpers.get("reset")(message.ns);
      } catch (err) {
        self.postMessage({ type: "fatal", text: String((err && err.message) || err) });
      }
    };
  }

  // ---- State --------------------------------------------------------------

  // A "pad" is what the window shows: the scratchpad, or one slide's snippet.
  // Each has its own code and transcript. Its variables are in the namespace
  // `ns`, which only the snippets of one group share
  const setupBlocks = window.PyodidePopupSetup || [];
  const pads = new Map();
  let activePad = null;

  let worker = null;
  let workerReady = false;
  let restarted = false;
  let startupWarning = null;
  let current = null; // the run in progress
  let queue = [];
  let nextRunId = 1;

  let deck = null;
  let ui = null;
  let editor = null;
  let isOpen = false;
  let previousKeyboard = true;
  let previousFocus = null;

  function makePad(id, original) {
    const log = el("div", "pp-log");
    return { id, ns: id, setup: [], original, code: original, runs: [], stale: false, log };
  }

  function scratchPad() {
    let pad = pads.get("scratch");
    if (!pad) {
      pad = makePad("scratch", "");
      pads.set("scratch", pad);
      restore(pad);
    }
    return pad;
  }

  function snippetPad(number) {
    const id = "snippet-" + number;
    let pad = pads.get(id);
    if (!pad) {
      const source = document.getElementById("pyodide-popup-snippet-" + number);
      if (!source) return null;
      const snippet = JSON.parse(source.textContent);
      pad = makePad(id, snippet.code);
      pad.autorun = !!snippet.autorun;
      pad.grouped = !!snippet.group;
      if (snippet.group) pad.ns = "group-" + snippet.group;
      pad.setup = setupBlocks
        .filter((block) => !block.group || block.group === snippet.group)
        .map((block) => block.code);
      pads.set(id, pad);
    }
    return pad;
  }

  // ---- Remembering the scratchpad -----------------------------------------

  let saveTimer = null;

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  }

  function save() {
    clearTimeout(saveTimer);
    const pad = pads.get("scratch");
    if (!pad) return;

    const runs = pad.runs.slice(-MAX_SAVED_RUNS).map((run) => ({
      code: run.code,
      stopped: run.stopped || !run.finished,
      // Plots are too big for localStorage
      parts: run.parts.map((part) =>
        part.type === "figure" || part.type === "plotly" ? { type: "note", text: "(figure: re-run to show it)" } : part
      )
    }));

    // Drop the oldest runs until it fits
    for (;;) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ code: pad.code, runs }));
        return;
      } catch (err) {
        if (!runs.length) return;
        runs.shift();
      }
    }
  }

  function restore(pad) {
    let stored = null;
    try {
      stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
    } catch (err) {
      /* storage unavailable or unreadable: start blank */
    }
    if (!stored) return;

    pad.code = stored.code || "";
    for (const saved of stored.runs || []) {
      const run = addRun(pad, saved.code);
      run.finished = true;
      run.stopped = !!saved.stopped;
      saved.parts.forEach((part) => addPart(run, part.type, part.text));
    }
    pad.stale = pad.runs.length > 0;
  }

  // ---- Transcript ---------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, title, onClick, className) {
    const node = el("button", className || "pp-button", label);
    node.type = "button";
    node.title = title;
    node.addEventListener("click", onClick);
    return node;
  }

  function addRun(pad, code) {
    // Numbered in the order they were asked for, across all pads
    const run = { id: nextRunId++, pad, code, parts: [], nodes: [], finished: false, stopped: false };
    run.el = el("div", "pp-run");
    run.el.appendChild(el("pre", "pp-code", code));
    pad.log.appendChild(run.el);
    pad.runs.push(run);
    return run;
  }

  // Rich output comes from the user's own Python objects, but strip anything
  // that would run script all the same
  function safeHtml(html) {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    parsed.querySelectorAll("script, iframe, object, embed, link, meta, base, form").forEach((node) => node.remove());
    parsed.querySelectorAll("*").forEach((node) => {
      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        if (name.startsWith("on") || /^\s*javascript:/i.test(attribute.value)) {
          node.removeAttribute(attribute.name);
        }
      }
    });
    const holder = el("div", "pp-html");
    parsed.querySelectorAll("style").forEach((style) => holder.appendChild(style));
    holder.append(...parsed.body.childNodes);
    return holder;
  }

  let plotlyLoading = null;

  // Fetched the first time there is a Plotly figure to draw
  function loadPlotly(version) {
    if (!plotlyLoading) {
      plotlyLoading = new Promise((resolve, reject) => {
        if (!/^[\w.-]+$/.test(version)) throw new Error("unexpected plotly.js version");
        const script = el("script");
        script.src = "https://cdn.jsdelivr.net/npm/plotly.js-dist-min@" + version + "/plotly.min.js";
        // If the deck has RequireJS, plotly.js would register with that instead
        // of setting window.Plotly, so hide it until the script has run
        const define = window.define;
        window.define = undefined;
        const finish = (settle, value) => {
          window.define = define;
          settle(value);
        };
        script.onload = () =>
          window.Plotly ? finish(resolve, window.Plotly) : finish(reject, new Error("plotly.js did not start"));
        script.onerror = () => finish(reject, new Error("plotly.js could not be downloaded"));
        document.head.appendChild(script);
      });
      // Try again for the next figure
      plotlyLoading.catch(() => {
        plotlyLoading = null;
      });
    }
    return plotlyLoading;
  }

  function plotlyFigure(text) {
    const { version, figure, config: options } = JSON.parse(text);
    const layout = figure.layout || {};
    // Leave out "Share chart", which uploads the plot's data to Plotly's servers
    options.modeBarButtonsToRemove = [...(options.modeBarButtonsToRemove || []), "sendChartToCloud"];
    const node = el("div", "pp-plotly", "Loading the plot…");
    if (layout.height) node.style.height = layout.height + "px";

    loadPlotly(version)
      .then((Plotly) => {
        node.textContent = "";
        const plot = node.appendChild(el("div", "pp-plotly-plot"));
        let drawn = null;
        // Plotly measures its container, which has no size while the window is
        // closed or showing another snippet. This also follows window resizes
        new ResizeObserver(() => {
          if (!node.clientWidth) return;
          if (drawn) {
            drawn.then(() => node.clientWidth && Plotly.Plots.resize(plot)).catch(() => {});
          } else {
            drawn = Plotly.newPlot(plot, { data: figure.data, layout, frames: figure.frames, config: options });
            drawn.catch((err) => showPlotlyError(node, err));
          }
        }).observe(node);
      })
      .catch((err) => showPlotlyError(node, err));
    return node;
  }

  function showPlotlyError(node, err) {
    node.className = "";
    node.style.height = "";
    node.replaceChildren(el("pre", "pp-error", "Could not draw the plot: " + ((err && err.message) || err)));
  }

  function addPart(run, type, text) {
    const last = run.parts[run.parts.length - 1];

    // Consecutive chunks of the same stream share one block
    if (last && last.type === type && (type === "stdout" || type === "stderr")) {
      last.text += text;
      run.nodes[run.nodes.length - 1].appendChild(document.createTextNode(text));
    } else {
      let node;
      if (type === "html") {
        node = safeHtml(text);
      } else if (type === "plotly") {
        node = plotlyFigure(text);
      } else if (type === "figure") {
        node = el("img", "pp-figure");
        node.alt = "Plot";
        node.addEventListener("load", scrollToEnd);
        node.src = text;
      } else {
        node = el("pre", "pp-" + type, text);
      }
      run.parts.push({ type, text });
      run.nodes.push(node);
      run.el.appendChild(node);
    }
    scrollToEnd();
  }

  let scrollQueued = false;

  function scrollToEnd() {
    if (!ui || scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      ui.transcript.scrollTop = ui.transcript.scrollHeight;
    });
  }

  function clearLog(pad) {
    queue = queue.filter((run) => run.pad !== pad);
    pad.runs = [];
    pad.log.textContent = "";
    pad.stale = false;
  }

  // ---- Running ------------------------------------------------------------

  function startWorker() {
    if (worker) return;
    workerReady = false;

    // A module worker, as Pyodide needs, from a data: URL: browsers refuse the
    // blob: kind to a page opened from a file
    const source = "(" + workerMain.toString() + ")();";
    try {
      worker = new Worker("data:text/javascript;charset=utf-8," + encodeURIComponent(source), { type: "module" });
    } catch (err) {
      fail(String((err && err.message) || err));
      return;
    }
    worker.onmessage = (event) => onMessage(event.data);
    worker.onerror = (event) => fail(event.message || "The Python worker stopped unexpectedly");
    worker.postMessage({
      type: "init",
      indexURL: "https://cdn.jsdelivr.net/pyodide/v" + config.pyodideVersion + "/full/",
      packages: config.packages || [],
      files: config.files || [],
      helperCode: PYTHON_HELPERS
    });
    setStatus("loading", "Loading Python…");
  }

  function stopWorker() {
    if (worker) worker.terminate();
    worker = null;
    workerReady = false;
    // Every namespace went with the worker
    pads.forEach((pad) => {
      pad.stale = pad.runs.length > 0;
    });
  }

  // Python could not start or has died: report it, and try afresh next time
  function fail(text) {
    const waiting = current ? [current, ...queue] : queue;
    waiting.forEach((run) => {
      run.finished = true;
      run.stopped = true;
      addPart(run, "error", "Python failed: " + text);
    });
    current = null;
    queue = [];
    stopWorker();
    setStatus("failed", "Python failed to load");
    console.warn("pyodide-popup: " + text);
    refresh();
    saveSoon();
  }

  // With `preload`, Python may start before there is a window to report in
  function showWarning() {
    if (!startupWarning || !activePad) return;
    activePad.log.prepend(el("pre", "pp-error", startupWarning));
    startupWarning = null;
  }

  function onMessage(message) {
    if (message.type === "status") {
      setStatus("loading", message.text);
    } else if (message.type === "ready") {
      workerReady = true;
      setStatus("ready", restarted ? "Restarted · ready" : "Ready");
      restarted = false;
      startupWarning = message.warning;
      showWarning();
      pump();
    } else if (message.type === "output") {
      if (current && message.id === current.id) addPart(current, message.stream, message.text);
    } else if (message.type === "done") {
      if (!current || message.id !== current.id) return;
      const run = current;
      const result = message.result;
      (result.figures || []).forEach(([type, content]) => addPart(run, type, content));
      if (result.kind) addPart(run, result.kind, result.value);
      if (result.error) addPart(run, "error", result.error);
      run.finished = true;
      run.el.classList.remove("is-pending");
      current = null;
      setStatus("ready", "Ready");
      saveSoon();
      pump();
    } else if (message.type === "fatal") {
      fail(message.text);
    }
  }

  function pump() {
    if (!current && workerReady && queue.length) {
      current = queue.shift();
      const { id, code, pad } = current;
      worker.postMessage({ type: "run", id, code, ns: pad.ns, setup: pad.setup });
      setStatus("running", "Running…");
    }
    refresh();
  }

  function runCode(pad, code) {
    if (!code.trim()) return;
    const run = addRun(pad, code);
    run.el.classList.add("is-pending");
    queue.push(run);
    startWorker();
    saveSoon();
    scrollToEnd();
    pump();
  }

  // Terminating the worker is the only way to interrupt a stuck run without
  // special server headers, so Python starts again afterwards
  function stop() {
    const dropped = queue;
    queue = [];
    dropped.forEach((run) => {
      run.finished = true;
      run.stopped = true;
      run.el.classList.remove("is-pending");
      addPart(run, "note", "(not run)");
    });

    if (current) {
      const run = current;
      current = null;
      run.finished = true;
      run.stopped = true;
      run.el.classList.remove("is-pending");
      addPart(run, "note", "Stopped. Python was restarted, so variables are gone.");
      restarted = true;
      stopWorker();
      startWorker();
    }
    saveSoon();
    refresh();
  }

  // The pads which share this one's variables, itself included
  function sharing(pad) {
    return Array.from(pads.values()).filter((other) => other.ns === pad.ns);
  }

  function rerunAll(pad) {
    const group = sharing(pad);
    // Skip the runs that were stopped: one of them is probably why
    const runs = group
      .flatMap((member) => member.runs)
      .filter((run) => !run.stopped)
      .sort((a, b) => a.id - b.id);
    group.forEach(clearLog);
    if (worker) worker.postMessage({ type: "reset", ns: pad.ns });
    runs.forEach((run) => runCode(run.pad, run.code));
    refresh();
  }

  // Start this pad again from nothing: code, output and variables
  function resetPad(pad) {
    if (current && current.pad === pad) stop();
    clearLog(pad);
    pad.code = pad.original;
    if (worker) worker.postMessage({ type: "reset", ns: pad.ns });
    // The rest of a group have lost their variables too
    sharing(pad).forEach((other) => {
      other.stale = other.runs.length > 0;
    });
    if (editor) editor.setValue(pad.code);
    if (pad.id === "scratch") save();
    refresh();
    focusEditor();
  }

  // ---- Editor -------------------------------------------------------------

  // CodeMirror comes from codemirror.js, built from tools/. The plain textarea
  // is for when that can't run
  function textareaEditor(parent) {
    const area = el("textarea", "pp-textarea");
    area.spellcheck = false;
    area.setAttribute("aria-label", "Python code");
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
      getSelection: () => area.value.slice(area.selectionStart, area.selectionEnd),
      setValue: (text) => {
        area.value = text;
      },
      focus: () => area.focus(),
      hasFocus: () => document.activeElement === area,
      destroy: () => area.remove()
    };
  }

  // The colours of One Dark, read from the --pp-… variables in the CSS so that a
  // deck can restyle the editor with the rest of the window. Everything is set
  // here, light or dark, so none of CodeMirror's own light base theme shows
  function editorTheme(cm) {
    const v = (name) => "var(--pp-" + name + ")";
    const theme = cm.EditorView.theme({
      "&": { color: v("editor-text"), backgroundColor: v("editor-bg") },
      // CodeMirror's dotted focus outline, which only shows on a light window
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
      ".cm-tooltip .cm-tooltip-arrow:before": { borderTopColor: "transparent", borderBottomColor: "transparent" },
      ".cm-tooltip .cm-tooltip-arrow:after": { borderTopColor: v("tooltip-bg"), borderBottomColor: v("tooltip-bg") },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: v("highlight"), color: v("editor-text") },
      // The search panel (Ctrl+F)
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
      { tag: t.strong, fontWeight: "bold" },
      { tag: t.emphasis, fontStyle: "italic" },
      { tag: t.strikethrough, textDecoration: "line-through" },
      { tag: t.link, color: v("syntax-comment"), textDecoration: "underline" },
      { tag: t.heading, fontWeight: "bold", color: v("syntax-name") },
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
      cm.EditorView.contentAttributes.of({ "aria-label": "Python code" }),
      cm.EditorView.updateListener.of((update) => {
        if (update.docChanged) onEdit(update.state.doc.toString());
      })
    ];

    const newState = (doc) => cm.EditorState.create({ doc, extensions, selection: { anchor: doc.length } });
    const instance = new cm.EditorView({ state: newState(""), parent });

    return {
      getValue: () => instance.state.doc.toString(),
      getSelection: () => {
        const range = instance.state.selection.main;
        return instance.state.sliceDoc(range.from, range.to);
      },
      // A new state, so that undo can't bring back another pad's code
      setValue: (text) => instance.setState(newState(text)),
      focus: () => instance.focus(),
      hasFocus: () => instance.hasFocus,
      destroy: () => instance.destroy()
    };
  }

  function makeEditor(parent) {
    const cm = window.PyodidePopupCodeMirror;
    if (cm) {
      try {
        return codeMirrorEditor(parent, cm);
      } catch (err) {
        console.warn("pyodide-popup: using a plain editor, CodeMirror did not start", err);
      }
    }
    return textareaEditor(parent);
  }

  function onEdit(value) {
    if (!activePad) return;
    activePad.code = value;
    if (activePad.id === "scratch") saveSoon();
  }

  function runFromEditor() {
    if (!activePad || !editor) return;
    const selection = editor.getSelection();
    runCode(activePad, selection.trim() ? selection : editor.getValue());
  }

  function focusEditor() {
    if (editor && isOpen) editor.focus();
  }

  // ---- The window ---------------------------------------------------------

  let statusState = "idle";
  let statusText = "Not started";

  function setStatus(state, text) {
    statusState = state;
    statusText = text;
    if (!ui) return;
    ui.status.className = "pp-status is-" + state;
    ui.status.textContent = text;
  }

  function setFontSize(size) {
    config.fontSize = Math.min(48, Math.max(10, size));
    ui.root.style.setProperty("--pp-font-size", config.fontSize + "px");
  }

  // Only a size picked with A− or A+ is remembered: until then the deck's
  // `font-size` option applies
  function changeFontSize(step) {
    setFontSize(config.fontSize + step);
    try {
      window.localStorage.setItem(FONT_KEY, String(config.fontSize));
    } catch (err) {
      /* ignore */
    }
  }

  // ---- Splitter between output and editor ---------------------------------

  // The editor's share of the window's height, in percent. Until the splitter
  // is moved it comes from --pp-editor-size in the CSS, which a deck can set
  function setEditorSize(percent) {
    if (percent == null) ui.root.style.removeProperty("--pp-editor-size");
    else ui.root.style.setProperty("--pp-editor-size", percent.toFixed(1) + "%");
    showEditorSize();
  }

  function showEditorSize() {
    const percent = parseFloat(getComputedStyle(ui.root).getPropertyValue("--pp-editor-size"));
    if (!isNaN(percent)) ui.splitter.setAttribute("aria-valuenow", String(Math.round(percent)));
  }

  // Give the editor this height in pixels, leaving each side at least MIN_PANE
  function resizeEditor(height) {
    const room = ui.editorHost.offsetHeight + ui.transcript.offsetHeight;
    const clamped = Math.min(Math.max(height, MIN_PANE), Math.max(room - MIN_PANE, MIN_PANE));
    if (ui.panel.clientHeight) setEditorSize((clamped / ui.panel.clientHeight) * 100);
  }

  // Only a size picked by moving the splitter is remembered, like the font size
  function saveEditorSize(forget) {
    try {
      if (forget) window.localStorage.removeItem(SPLIT_KEY);
      else window.localStorage.setItem(SPLIT_KEY, ui.root.style.getPropertyValue("--pp-editor-size"));
    } catch (err) {
      /* ignore */
    }
  }

  function makeSplitter() {
    const splitter = el("div", "pp-splitter");
    splitter.tabIndex = 0;
    splitter.title = "Drag to resize, double-click to reset";
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "horizontal");
    splitter.setAttribute("aria-label", "Resize the output and the code");
    splitter.setAttribute("aria-valuemin", "0");
    splitter.setAttribute("aria-valuemax", "100");

    let drag = null;
    splitter.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      splitter.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, y: event.clientY, height: ui.editorHost.offsetHeight };
      ui.root.classList.add("is-resizing");
    });
    splitter.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id || event.clientY === drag.y) return;
      drag.moved = true;
      resizeEditor(drag.height + drag.y - event.clientY);
    });
    const finish = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      ui.root.classList.remove("is-resizing");
      if (moved) saveEditorSize();
    };
    splitter.addEventListener("pointerup", finish);
    splitter.addEventListener("pointercancel", finish);
    // The pointer stays captured, so letting go over the backdrop is not a
    // click there, which would close the window
    splitter.addEventListener("lostpointercapture", finish);

    splitter.addEventListener("dblclick", () => {
      setEditorSize(null);
      saveEditorSize(true);
    });

    // Up gives the code more room, down the output
    splitter.addEventListener("keydown", (event) => {
      const step = ui.panel.clientHeight * 0.05;
      const height = ui.editorHost.offsetHeight;
      const target = {
        ArrowUp: height + step,
        ArrowDown: height - step,
        Home: Infinity,
        End: 0
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      resizeEditor(target);
      saveEditorSize();
    });
    return splitter;
  }

  function build() {
    if (ui) return;

    const root = el("div", "pyodide-popup");
    root.hidden = true;
    const panel = el("div", "pp-panel");
    panel.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Python");

    const header = el("div", "pp-header");
    const title = el("span", "pp-title");
    const status = el("span", "pp-status");
    status.setAttribute("role", "status");
    const clear = button("Clear", "Wipe the code, output and variables (Ctrl+L)", () => resetPad(activePad), "pp-button pp-clear");
    clear.append(" ", el("kbd", "pp-key", "Ctrl+L"));
    clear.setAttribute("aria-keyshortcuts", "Control+L");
    const reset = button("Reset to original", "Restore this slide's code, and wipe its output and variables", () => resetPad(activePad));
    header.append(
      title,
      status,
      el("span", "pp-spacer"),
      button("A−", "Smaller text", () => changeFontSize(-2)),
      button("A+", "Larger text", () => changeFontSize(2)),
      clear,
      reset,
      button("✕", "Close (Esc)", close, "pp-button pp-close")
    );

    const transcript = el("div", "pp-transcript");
    const banner = el("div", "pp-banner");
    banner.append(
      el("span", null, "Variables from earlier runs are gone."),
      button("Re-run all", "Run the earlier code again, in order", () => {
        rerunAll(activePad);
        focusEditor();
      })
    );

    const toolbar = el("div", "pp-toolbar");
    const run = button("▶ Run", "Run (Ctrl+Enter or Shift+Enter)", () => {
      runFromEditor();
      focusEditor();
    }, "pp-button pp-run-button");
    const stopButton = button("■ Stop", "Stop the code and restart Python", () => {
      stop();
      focusEditor();
    }, "pp-button pp-stop");
    toolbar.append(run, stopButton, el("span", "pp-hint", "Ctrl+Enter runs all, or just the selected code"));

    const editorHost = el("div", "pp-editor");
    // Above the toolbar, which goes with the code
    const splitter = makeSplitter();

    panel.append(header, banner, transcript, splitter, toolbar, editorHost);
    root.appendChild(panel);
    document.body.appendChild(root);

    ui = { root, panel, title, status, clear, reset, transcript, banner, stop: stopButton, editorHost, splitter, addedClasses: [] };

    // Caught on the way down, ahead of CodeMirror, which has its own use for
    // Ctrl+L on a Mac. It can also keep hold of Esc when nothing is showing (a
    // completion still being worked out), so only leave it the key if there is
    // something on screen for it to dismiss
    root.addEventListener(
      "keydown",
      (event) => {
        if (handleClearKey(event)) return;
        if (event.key !== "Escape" || root.querySelector(".cm-tooltip-autocomplete, .cm-search")) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      },
      true
    );

    // Keys, wheel and swipes inside the window must not reach the deck
    root.addEventListener("keydown", (event) => {
      event.stopPropagation();
      handleCloseKeys(event);
    });
    for (const type of ["keyup", "keypress", "wheel", "touchstart", "touchmove", "touchend", "pointerdown", "pointerup"]) {
      root.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
    // Click on the dimmed area closes
    root.addEventListener("click", (event) => {
      if (event.target === root) close();
    });

    let size = config.fontSize;
    try {
      size = parseInt(window.localStorage.getItem(FONT_KEY), 10) || size;
    } catch (err) {
      /* ignore */
    }
    setFontSize(size);
    let editorSize = null;
    try {
      editorSize = parseFloat(window.localStorage.getItem(SPLIT_KEY));
    } catch (err) {
      /* ignore */
    }
    // The window is hidden, so this can't be measured yet: just keep it sane
    setEditorSize(editorSize > 0 && editorSize < 100 ? Math.min(Math.max(editorSize, 10), 85) : null);
    setStatus(statusState, statusText);

    editor = makeEditor(editorHost);
  }

  function refresh() {
    if (!ui || !activePad) return;
    ui.banner.hidden = !(activePad.stale && activePad.runs.length) || !!current;
    ui.stop.disabled = !current && !queue.length;
  }

  // Ctrl on a Mac too, where Cmd+L is the address bar
  function handleClearKey(event) {
    if (activePad.id !== "scratch" || event.key.toLowerCase() !== "l") return false;
    if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) resetPad(activePad);
    return true;
  }

  function handleCloseKeys(event) {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      close();
      return;
    }
    const typing = event.target.closest && event.target.closest("textarea, input, [contenteditable='true']");
    if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === config.key.toLowerCase()) {
      event.preventDefault();
      close();
    }
  }

  // Keys pressed while focus has strayed outside the window
  function strayKeys(event) {
    if (ui.root.contains(event.target)) return;
    event.stopImmediatePropagation();
    if (!handleClearKey(event)) handleCloseKeys(event);
  }

  // The classes a deck styles one window by: the scratchpad's own, or those
  // given by `popup-class` on the button or around it
  function setWindowClasses(names) {
    ui.root.classList.remove(...ui.addedClasses);
    ui.addedClasses = names;
    ui.root.classList.add(...names);
  }

  function open(pad, title, styleClass) {
    build();
    activePad = pad;

    // Not its own class, which removing would break every window after
    const classes = (styleClass || "").split(/\s+/).filter((name) => name && name !== "pyodide-popup");
    if (pad.id === "scratch") classes.push("is-scratchpad");
    setWindowClasses(classes);
    // A deck may give this window's classes their own --pp-editor-size
    showEditorSize();
    ui.title.textContent = title;
    ui.clear.hidden = pad.id !== "scratch";
    ui.reset.hidden = pad.id === "scratch";
    ui.reset.title = pad.grouped
      ? "Restore this slide's code, and wipe its output and the variables its group shares"
      : "Restore this slide's code, and wipe its output and variables";
    ui.transcript.replaceChildren(pad.log);
    showWarning();
    editor.setValue(pad.code);

    if (!isOpen) {
      isOpen = true;
      previousFocus = document.activeElement;
      previousKeyboard = deck.getConfig().keyboard;
      deck.configure({ keyboard: false });
      window.addEventListener("keydown", strayKeys, true);
      ui.root.hidden = false;
    }

    startWorker();
    refresh();
    scrollToEnd();
    // After the opening keypress or click has finished
    setTimeout(focusEditor, 0);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    ui.root.hidden = true;
    window.removeEventListener("keydown", strayKeys, true);
    deck.configure({ keyboard: previousKeyboard });
    if (document.activeElement && ui.root.contains(document.activeElement)) document.activeElement.blur();
    if (previousFocus && previousFocus !== document.body && previousFocus.isConnected) {
      // Not back onto a button: Space would press it instead of advancing
      if (previousFocus.tagName !== "BUTTON") previousFocus.focus();
      else previousFocus.blur();
    }
    if (pads.has("scratch")) save();
  }

  function openScratchpad() {
    open(scratchPad(), "Python scratchpad");
  }

  function openSnippet(trigger) {
    const pad = snippetPad(trigger.getAttribute("data-snippet"));
    if (!pad) return;
    const slide = trigger.closest("section");
    const heading = slide && slide.querySelector("h1, h2, h3");
    const name = heading ? heading.textContent.trim() : "";
    const styled = trigger.closest("[data-popup-class]");
    trigger.blur();
    open(pad, name ? "Try it: " + name : "Try it", styled && styled.getAttribute("data-popup-class"));
    if (pad.autorun && !pad.runs.length) runCode(pad, pad.code);
  }

  // ---- Ways in ------------------------------------------------------------

  // Quarto builds the Tools panel from its menu config: a list of
  // `li.slide-tool-item[data-item]`, each holding an <a> with a click handler
  function addMenuItem(toolsList) {
    const items = Array.from(toolsList.querySelectorAll("li[data-item]"));
    const next =
      items.reduce((max, li) => Math.max(max, parseInt(li.getAttribute("data-item"), 10) || 0), -1) + 1;

    const li = el("li", "slide-tool-item pyodide-popup-item");
    li.setAttribute("data-item", String(next));

    const link = el("a");
    link.href = "#";
    link.append(el("kbd", null, config.key), " Python scratchpad");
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

  function addCornerButton() {
    const corner = button("Py", "Python scratchpad (" + KEY_LABEL + ")", () => {
      corner.blur();
      openScratchpad();
    }, "pyodide-popup-corner");
    document.body.appendChild(corner);
  }

  // With `try-all`, a button under every Python code block on the slides. Added
  // here rather than by the Lua filter, which runs before Quarto has placed code
  // among its annotations, columns and output
  function addTryButtons() {
    let count = 0;
    for (const pre of document.querySelectorAll(".reveal .slides pre:is(.python, .py)")) {
      if (pre.closest(".no-pyodide-try, .hidden, aside.notes")) continue;
      // The first only: highlighting lines in steps adds copies of the code
      const source = pre.querySelector("code");
      if (!source) continue;
      const copy = source.cloneNode(true);
      copy.querySelectorAll(".code-annotation-anchor").forEach((node) => node.remove());
      if (!copy.textContent.trim()) continue;

      // The same markup as the Lua filter writes for a `.pyodide-try` block
      const number = "auto-" + ++count;
      const wrap = el("div", "pyodide-popup-try-wrap");
      const trigger = el("button", "pyodide-popup-try", "Try it");
      trigger.type = "button";
      trigger.setAttribute("data-snippet", number);
      // From the code block, or a div round it: the button sits outside both
      const styled = pre.closest("[data-popup-class]");
      if (styled) trigger.setAttribute("data-popup-class", styled.getAttribute("data-popup-class"));
      const data = el("script", null, JSON.stringify({ code: copy.textContent, group: TRY_ALL_GROUP }));
      data.type = "application/json";
      data.id = "pyodide-popup-snippet-" + number;
      wrap.append(trigger, data);

      // Below the code and whatever is wrapped round it
      let block = pre.closest("div.sourceCode") || pre;
      for (const selector of [".code-copy-outer-scaffold", ".code-with-filename"]) {
        if (block.parentElement.matches(selector)) block = block.parentElement;
      }
      block.after(wrap);
    }
    // The slides are taller now
    if (count) deck.layout();
  }

  // ---- Wiring into Reveal -------------------------------------------------

  function init() {
    const search = window.location.search;

    const printing =
      (typeof deck.isPrintView === "function" && deck.isPrintView()) ||
      /print-pdf|view=print/i.test(search);
    if (printing) return;
    // Ahead of the next line, so that the speaker view lays the slides out alike
    if (config.tryAll) addTryButtons();
    // The speaker view's slide previews load the deck with `?receiver`
    if (/receiver/i.test(search)) return;

    document.addEventListener("click", (event) => {
      const trigger = event.target.closest && event.target.closest(".pyodide-popup-try");
      if (trigger) openSnippet(trigger);
    });

    deck.addKeyBinding(
      { keyCode: KEY_LABEL.charCodeAt(0), key: KEY_LABEL, description: "Python scratchpad" },
      openScratchpad
    );

    if (config.menu) whenMenuReady();
    if (config.button) addCornerButton();

    window.addEventListener("pagehide", () => {
      if (pads.has("scratch")) save();
    });

    if (config.preload) {
      const warm = () => startWorker();
      if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 3000 });
      else setTimeout(warm, 1000);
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
