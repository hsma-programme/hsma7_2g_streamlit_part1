// code-typewriter: types (or deletes) the differences between successive
// versions of a code block in a revealjs presentation.
//
// The Lua filter leaves a container like this:
//
//   <div class="code-typewriter" data-ct-autoplay data-ct-emphasis ...>
//     <div class="ct-version">            ...highlighted v1 (the live block)
//     <div class="ct-version ct-hidden">  ...highlighted v2, v3, ...
//     <div class="fragment ct-step" data-ct-step="1"></div>  (one per step)
//   </div>
//
// Each version's <code> holds one <span id="cbN-M"> per line, which is what
// the animation works on. The live block is the first version's, so Quarto's
// copy button always copies the version currently shown.

(function () {
  "use strict";

  const CANCELLED = Symbol("cancelled");

  // ---- Reading versions ---------------------------------------------------

  function lineSpans(code) {
    return Array.from(code.children).filter(
      (el) => el.tagName === "SPAN" && el.id
    );
  }

  // A line's text and its highlighted HTML, without Pandoc's leading anchor
  function readLine(span) {
    const copy = span.cloneNode(true);
    const anchor = copy.querySelector(":scope > a:first-child");
    if (anchor) anchor.remove();
    return { text: copy.textContent, html: copy.innerHTML };
  }

  // ---- Diffing ------------------------------------------------------------

  function normalise(text) {
    return text.replace(/\s+$/, "");
  }

  // Longest common subsequence over lines, as a list of keep/del/ins ops
  function diffLines(a, b) {
    const n = a.length;
    const m = b.length;
    const A = a.map((l) => normalise(l.text));
    const B = b.map((l) => normalise(l.text));

    const lcs = [];
    for (let i = 0; i <= n; i++) lcs.push(new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] =
          A[i] === B[j]
            ? lcs[i + 1][j + 1] + 1
            : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }

    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) {
        ops.push({ type: "keep", a: i++, b: j++ });
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        ops.push({ type: "del", a: i++ });
      } else {
        ops.push({ type: "ins", b: j++ });
      }
    }
    while (i < n) ops.push({ type: "del", a: i++ });
    while (j < m) ops.push({ type: "ins", b: j++ });

    return ops;
  }

  function commonPrefix(a, b) {
    let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    return k;
  }

  function commonSuffix(a, b, prefix) {
    let k = 0;
    while (
      k < a.length - prefix &&
      k < b.length - prefix &&
      a[a.length - 1 - k] === b[b.length - 1 - k]
    ) {
      k++;
    }
    return k;
  }

  // Is it worth editing line a into line b, rather than deleting a and
  // typing b from scratch?
  function similar(a, b) {
    const shorter = Math.min(a.trim().length, b.trim().length);
    if (shorter === 0) return false;
    const p = commonPrefix(a, b);
    const s = commonSuffix(a, b, p);
    const lead = Math.min(a.length - a.trimStart().length, b.length - b.trimStart().length);
    return (p + s - Math.min(p, lead)) / shorter >= 0.6;
  }

  // Turn the diff into the edits to make, top to bottom. Each edit names the
  // target line it produces (if any), so the changed lines can be emphasised
  function planEdits(from, to) {
    const ops = diffLines(from, to);
    const edits = [];
    let k = 0;

    while (k < ops.length) {
      if (ops[k].type === "keep") {
        edits.push({ type: "keep", b: ops[k].b });
        k++;
        continue;
      }

      // A hunk: a run of deletions and insertions between kept lines
      const dels = [];
      const ins = [];
      while (k < ops.length && ops[k].type !== "keep") {
        if (ops[k].type === "del") dels.push(ops[k].a);
        else ins.push(ops[k].b);
        k++;
      }

      // Pair deleted lines with similar inserted lines, keeping their order
      let di = 0;
      let ii = 0;
      for (let d = 0; d < dels.length; d++) {
        for (let i = ii; i < ins.length; i++) {
          if (similar(from[dels[d]].text, to[ins[i]].text)) {
            while (di < d) edits.push({ type: "del", a: dels[di++] });
            while (ii < i) edits.push({ type: "ins", b: ins[ii++] });
            edits.push({ type: "mod", a: dels[di++], b: ins[ii++] });
            break;
          }
        }
      }
      while (di < dels.length) edits.push({ type: "del", a: dels[di++] });
      while (ii < ins.length) edits.push({ type: "ins", b: ins[ii++] });
    }

    return edits;
  }

  // ---- One animated block -------------------------------------------------

  class Typewriter {
    constructor(container) {
      this.el = container;
      this.autoplay = container.dataset.ctAutoplay === "true";
      this.emphasis = container.dataset.ctEmphasis !== "false";
      this.speed = Number(container.dataset.ctSpeed) || 35;
      this.pause = Number(container.dataset.ctPause) || 0;

      const versionEls = Array.from(container.querySelectorAll(".ct-version"));
      this.versions = versionEls.map((v) =>
        lineSpans(v.querySelector("pre code")).map(readLine)
      );

      const live = versionEls[0];
      this.code = live.querySelector("pre code");
      const first = lineSpans(this.code)[0];
      this.idPrefix = first ? first.id.replace(/-\d+$/, "") : "ct";
      this.anchors = !!(first && first.querySelector(":scope > a:first-child"));

      this.steps = Array.from(container.querySelectorAll(".ct-step"));
      this.edits = [];
      this.changed = [new Set()];
      for (let i = 1; i < this.versions.length; i++) {
        const edits = planEdits(this.versions[i - 1], this.versions[i]);
        this.edits.push(edits);
        this.changed.push(
          new Set(edits.filter((e) => e.type === "mod" || e.type === "ins").map((e) => e.b))
        );
      }

      this.slide = container.closest("section");
      this.current = 0;
      this.token = 0;
      this.measured = false;
    }

    get last() {
      return this.versions.length - 1;
    }

    // ---- Rendering a whole version instantly

    makeLine() {
      const span = document.createElement("span");
      span.id = this.idPrefix + "-ct-" + Math.random().toString(36).slice(2, 8);
      if (this.anchors) {
        const a = document.createElement("a");
        a.setAttribute("href", "");
        a.setAttribute("aria-hidden", "true");
        a.setAttribute("tabindex", "-1");
        span.appendChild(a);
      }
      return span;
    }

    render(version, withEmphasis = true) {
      const lines = this.versions[version];
      const changed = this.changed[version];
      const emphasise = this.emphasis && withEmphasis && changed.size > 0;

      const parts = lines.map((line, i) => {
        const n = i + 1;
        const anchor = this.anchors
          ? '<a href="" aria-label="' + n + '"></a>'
          : "";
        const cls = emphasise && changed.has(i) ? ' class="highlight-line"' : "";
        return '<span id="' + this.idPrefix + "-" + n + '"' + cls + ">" + anchor + line.html + "</span>";
      });

      this.code.innerHTML = parts.join("\n");
      this.code.classList.toggle("has-line-highlights", emphasise);
      this.el.classList.remove("ct-busy");
      this.current = version;
    }

    // Reserve the height of the tallest version, so the slide doesn't jump
    // about as lines come and go. Only possible once the slide is laid out
    measure() {
      if (this.measured || this.el.classList.contains("ct-busy")) return;
      if (!this.code.offsetHeight) return;
      const current = this.current;
      let tallest = 0;
      for (let v = 0; v < this.versions.length; v++) {
        this.render(v, false);
        tallest = Math.max(tallest, this.code.offsetHeight);
      }
      this.code.style.boxSizing = "border-box";
      this.code.style.minHeight = tallest + "px";
      this.render(current);
      this.measured = true;
    }

    // ---- Animating

    cancel() {
      this.token++;
      this.el.classList.remove("ct-busy");
    }

    sleep(ms, token) {
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (token !== this.token) reject(CANCELLED);
          else resolve();
        }, ms);
      });
    }

    charDelay(factor = 1) {
      return this.speed * factor * (0.6 + Math.random() * 0.8);
    }

    // Keep the line being edited in view if the block scrolls
    reveal(line) {
      for (const box of [this.code, this.code.parentElement]) {
        if (box.scrollHeight <= box.clientHeight + 1) continue;
        const scale = box.getBoundingClientRect().height / box.offsetHeight || 1;
        const top =
          (line.getBoundingClientRect().top - box.getBoundingClientRect().top) / scale +
          box.scrollTop;
        const bottom = top + line.offsetHeight;
        if (top < box.scrollTop) box.scrollTop = top;
        else if (bottom > box.scrollTop + box.clientHeight) {
          box.scrollTop = bottom - box.clientHeight;
        }
      }
    }

    // Put a line into editing mode: plain text either side of a caret
    edit(span, before, after) {
      const anchor = span.querySelector(":scope > a:first-child");
      span.textContent = "";
      if (anchor) span.appendChild(anchor);
      const head = document.createTextNode(before);
      const caret = document.createElement("span");
      caret.className = "ct-caret";
      const tail = document.createTextNode(after);
      span.append(head, caret, tail);
      if (this.emphasis) span.classList.add("highlight-line");
      this.reveal(span);
      return head;
    }

    finish(span, line, emphasise) {
      const anchor = span.querySelector(":scope > a:first-child");
      span.innerHTML = line.html;
      if (anchor) span.prepend(anchor);
      span.classList.toggle("highlight-line", this.emphasis && emphasise);
    }

    async type(head, text, token) {
      // Indentation appears at once; only the code itself is typed
      const indent = head.data.length === 0 ? text.length - text.trimStart().length : 0;
      if (indent) head.data += text.slice(0, indent);
      for (const ch of text.slice(indent)) {
        await this.sleep(this.charDelay(), token);
        head.data += ch;
      }
    }

    async backspace(head, count, token) {
      for (let k = 0; k < count; k++) {
        if (/^\s*$/.test(head.data)) {
          head.data = head.data.slice(0, head.data.length - (count - k));
          return;
        }
        await this.sleep(this.charDelay(0.5), token);
        head.data = head.data.slice(0, -1);
      }
    }

    async animate(from, to) {
      this.cancel();
      const token = this.token;
      this.render(from, false);
      this.el.classList.add("ct-busy");
      this.busyTarget = to;

      const source = this.versions[from];
      const target = this.versions[to];
      const lineGap = this.speed * 4;
      let lines = lineSpans(this.code);
      let pos = 0;

      if (this.emphasis) this.code.classList.add("has-line-highlights");

      try {
        for (const e of this.edits[to - 1]) {
          if (e.type === "keep") {
            pos++;
            continue;
          }

          await this.sleep(lineGap, token);

          if (e.type === "mod") {
            const span = lines[pos];
            const a = source[e.a].text;
            const b = target[e.b].text;
            const p = commonPrefix(a, b);
            const s = commonSuffix(a, b, p);
            const head = this.edit(span, a.slice(0, a.length - s), a.slice(a.length - s));
            await this.backspace(head, a.length - s - p, token);
            await this.type(head, b.slice(p, b.length - s), token);
            await this.sleep(lineGap, token);
            this.finish(span, target[e.b], true);
            pos++;
          } else if (e.type === "ins") {
            const span = this.makeLine();
            if (pos < lines.length) {
              this.code.insertBefore(span, lines[pos]);
              this.code.insertBefore(document.createTextNode("\n"), lines[pos]);
            } else {
              if (lines.length) this.code.appendChild(document.createTextNode("\n"));
              this.code.appendChild(span);
            }
            lines.splice(pos, 0, span);
            const head = this.edit(span, "", "");
            await this.type(head, target[e.b].text, token);
            await this.sleep(lineGap, token);
            this.finish(span, target[e.b], true);
            pos++;
          } else if (e.type === "del") {
            const span = lines[pos];
            const text = source[e.a].text;
            const head = this.edit(span, text, "");
            await this.backspace(head, text.length, token);
            await this.sleep(lineGap, token);
            const sep = span.nextSibling || span.previousSibling;
            if (sep && sep.nodeType === Node.TEXT_NODE) sep.remove();
            span.remove();
            lines.splice(pos, 1);
          }
        }
      } catch (err) {
        if (err === CANCELLED) return false;
        throw err;
      }

      this.render(to);
      return true;
    }

    // ---- Driving

    visibleSteps() {
      return this.steps.filter((s) => s.classList.contains("visible")).length;
    }

    // Show the state the fragments imply, without animating
    sync() {
      this.cancel();
      this.render(this.autoplay ? 0 : this.visibleSteps());
    }

    onStepChange() {
      const target = this.visibleSteps();
      const busy = this.el.classList.contains("ct-busy");
      // Where the block is, or where its running animation is heading
      const at = busy ? this.busyTarget : this.current;
      if (target === at) return;
      // One step on plays it; a press mid-animation finishes that one at once
      if (target === at + 1) this.animate(at, target);
      else this.sync();
    }

    async play() {
      this.cancel();
      const token = this.token;
      this.render(0);
      try {
        await this.sleep(Math.min(this.pause, 800), token);
        for (let v = 1; v <= this.last; v++) {
          if (!(await this.animate(v - 1, v))) return;
          if (v < this.last) await this.sleep(this.pause, this.token);
        }
      } catch (err) {
        if (err !== CANCELLED) throw err;
      }
    }
  }

  // ---- Wiring into Reveal -------------------------------------------------

  function init(deck) {
    const containers = Array.from(document.querySelectorAll(".reveal .code-typewriter"));
    const instances = containers
      .map((el) => {
        try {
          return new Typewriter(el);
        } catch (err) {
          console.error("code-typewriter: could not set up block", el, err);
          return null;
        }
      })
      .filter((t) => t && t.versions.length > 0);

    const printing =
      (deck.isPrintingPDF && deck.isPrintingPDF()) ||
      /print-pdf|view=print/i.test(window.location.search);

    if (printing) {
      instances.forEach((t) => t.render(t.last));
      return;
    }

    const byStep = new Map();
    instances.forEach((t) => {
      t.steps.forEach((s) => byStep.set(s, t));
      t.sync();
    });

    const onSlide = (slide) => {
      instances.forEach((t) => {
        if (t.slide === slide || (t.slide && t.slide.contains(slide))) {
          t.measure();
          if (t.autoplay) t.play();
          else t.sync();
        } else if (t.el.classList.contains("ct-busy") || t.autoplay) {
          t.sync();
        }
      });
    };

    deck.on("slidechanged", (event) => onSlide(event.currentSlide));
    onSlide(deck.getCurrentSlide());

    const onFragments = (event) => {
      const touched = new Set();
      (event.fragments || [event.fragment]).forEach((f) => {
        const t = byStep.get(f);
        if (t) touched.add(t);
      });
      touched.forEach((t) => t.onStepChange());
    };

    deck.on("fragmentshown", onFragments);
    deck.on("fragmenthidden", onFragments);

    // Fonts or layout settling can change the line height
    deck.on("resize", () => {
      const slide = deck.getCurrentSlide();
      instances.forEach((t) => {
        if (t.el.classList.contains("ct-busy")) return;
        t.measured = false;
        t.code.style.minHeight = "";
        if (t.slide === slide) t.measure();
      });
    });
  }

  function start() {
    const deck = window.Reveal;
    if (!deck) return;
    if (deck.isReady && deck.isReady()) init(deck);
    else deck.on("ready", () => init(deck));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
