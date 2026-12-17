// code-typewriter: types (or deletes) the differences between successive
// versions of a code block in a revealjs presentation.
//
// The Lua filter leaves a container like this:
//
//   <div class="code-typewriter" data-ct-autoplay data-ct-emphasis ...>
//     <div class="ct-version">            ...highlighted v1 (the live block)
//     <div class="ct-version ct-hidden">  ...highlighted v2, v3, ...
//     <div class="fragment ct-step" data-ct-step="1"></div>  (one per step)
//     <div class="ct-captions">           only if there are captions
//       <div class="ct-caption" data-ct-version="0">  (one per version)
//     </div>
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

  function indentOf(text) {
    return text.length - text.trimStart().length;
  }

  // The [start, end) characters of a line in the target version that count as
  // typed, for the typed-code style. "chars" is only what was typed; "line"
  // is the whole line. Indentation is never included
  function typedRange(edit, from, to, scope) {
    const b = to[edit.b].text;
    if (scope === "line" || edit.type === "ins") return [indentOf(b), b.length];
    const a = from[edit.a].text;
    const p = commonPrefix(a, b);
    const s = commonSuffix(a, b, p);
    return [Math.max(p, Math.min(indentOf(b), b.length - s)), b.length - s];
  }

  // Sort ranges and join any that overlap or touch, so wrappers never nest
  function mergeRanges(ranges) {
    const merged = [];
    ranges
      .filter(([start, end]) => end > start)
      .sort((x, y) => x[0] - y[0])
      .forEach(([start, end]) => {
        const last = merged[merged.length - 1];
        if (last && start <= last[1]) last[1] = Math.max(last[1], end);
        else merged.push([start, end]);
      });
    return merged;
  }

  // Where the marks on line a end up once it has been edited into line b:
  // those in the matching start stay put, those in the matching end move with
  // it, and those in the replaced middle are dropped
  function carryRanges(ranges, a, b) {
    const p = commonPrefix(a, b);
    const s = commonSuffix(a, b, p);
    const shift = b.length - a.length;
    const indent = indentOf(b);
    const carried = [];
    ranges.forEach(([start, end]) => {
      carried.push([Math.max(start, indent), Math.min(end, p)]);
      carried.push([Math.max(start + shift, b.length - s, indent), end + shift]);
    });
    return carried;
  }

  // The typed ranges of each line of the target version, as a map of line to
  // ranges. `earlier` is that map for the version before, if its marks are
  // being kept
  function typedLines(edits, from, to, scope, earlier) {
    const lines = new Map();
    edits.forEach((e) => {
      if (e.type === "del") return;
      let ranges = [];
      if (earlier && e.type !== "ins") {
        ranges = carryRanges(earlier.get(e.a) || [], from[e.a].text, to[e.b].text);
      }
      if (e.type !== "keep") ranges.push(typedRange(e, from, to, scope));
      ranges = mergeRanges(ranges);
      if (ranges.length) lines.set(e.b, ranges);
    });
    return lines;
  }

  // Wrap characters [start, end) of a highlighted line. Each text node is
  // wrapped on its own, so the wrapper is always innermost: inside Pandoc's
  // token spans, where its colour wins over the token's
  function markRange(span, start, end, makeWrapper) {
    if (end <= start) return;
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    let offset = 0;
    for (let node of nodes) {
      const length = node.data.length;
      const from = Math.max(start - offset, 0);
      const to = Math.min(end - offset, length);
      offset += length;
      if (to <= from) continue;
      if (to < length) node.splitText(to);
      if (from > 0) node = node.splitText(from);
      const wrapper = makeWrapper();
      node.parentNode.insertBefore(wrapper, node);
      wrapper.appendChild(node);
    }
  }

  // Turn the diff into the edits to make, top to bottom. Each edit names the
  // target line it produces (if any), so the changed lines can be emphasised
  function planEdits(from, to) {
    const ops = diffLines(from, to);
    const edits = [];
    let k = 0;

    while (k < ops.length) {
      if (ops[k].type === "keep") {
        edits.push({ type: "keep", a: ops[k].a, b: ops[k].b });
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

  // The lines of the target version that stay emphasised once it's finished:
  // those it changed, and, if `earlier` is the set for the version before,
  // those still bright from then
  function litLines(edits, changed, earlier) {
    const lit = new Set(changed);
    if (earlier) {
      edits.forEach((e) => {
        if (e.type !== "ins" && e.type !== "del" && earlier.has(e.a)) lit.add(e.b);
      });
    }
    return lit;
  }

  // typed-lasts and emphasis-lasts: "step", "typing", "always", or
  // milliseconds until it fades
  function parseLasts(value) {
    const ms = Number(value);
    if (value === "typing" || value === "always") return value;
    return value && Number.isFinite(ms) ? ms : "step";
  }

  // ---- One animated block -------------------------------------------------

  class Typewriter {
    constructor(container) {
      this.el = container;
      this.autoplay = container.dataset.ctAutoplay === "true";
      this.emphasis = container.dataset.ctEmphasis !== "false";
      this.emphasisLasts = parseLasts(container.dataset.ctEmphasisLasts);
      this.speed = Number(container.dataset.ctSpeed) || 35;
      this.pause = Number(container.dataset.ctPause) || 0;
      this.typedStyle = container.dataset.ctTypedStyle || "";
      this.typedScope = container.dataset.ctTypedScope === "line" ? "line" : "chars";
      this.typedLasts = parseLasts(container.dataset.ctTypedLasts);

      const versionEls = Array.from(container.querySelectorAll(".ct-version"));
      this.versions = versionEls.map((v) =>
        lineSpans(v.querySelector("pre code")).map(readLine)
      );

      const live = versionEls[0];
      this.box = live;
      this.fit = container.dataset.ctFit === "true";
      this.code = live.querySelector("pre code");
      const first = lineSpans(this.code)[0];
      this.idPrefix = first ? first.id.replace(/-\d+$/, "") : "ct";
      this.anchors = !!(first && first.querySelector(":scope > a:first-child"));

      this.steps = Array.from(container.querySelectorAll(".ct-step"));
      this.edits = [];
      // The lines each version emphasises once it's finished
      this.lit = [new Set()];
      this.typed = [new Map()];
      for (let i = 1; i < this.versions.length; i++) {
        const from = this.versions[i - 1];
        const to = this.versions[i];
        const edits = planEdits(from, to);
        const made = edits.filter((e) => e.type === "mod" || e.type === "ins");
        const changed = new Set(made.map((e) => e.b));
        this.edits.push(edits);
        const wasLit = this.emphasisLasts === "always" ? this.lit[i - 1] : null;
        this.lit.push(litLines(edits, changed, wasLit));
        const earlier = this.typedLasts === "always" ? this.typed[i - 1] : null;
        this.typed.push(typedLines(edits, from, to, this.typedScope, earlier));
      }

      this.captionBox = container.querySelector(":scope > .ct-captions");
      this.captions = [];
      if (this.captionBox) {
        this.captionBox.setAttribute("aria-live", "polite");
        this.captionBox.querySelectorAll(":scope > .ct-caption").forEach((c) => {
          this.captions[Number(c.dataset.ctVersion)] = c;
        });
      }

      this.slide = container.closest("section");
      this.current = 0;
      this.token = 0;
      this.fadeToken = 0;
      this.measured = false;
    }

    get last() {
      return this.versions.length - 1;
    }

    // ---- Captions

    showCaption(version) {
      this.captions.forEach((c, v) => c.classList.toggle("ct-current", v === version));
    }

    // Complete (steps switched off, or printing) lists every caption. It isn't
    // part of render(): stepping to the last version still shows only its own
    setComplete(on) {
      this.el.classList.toggle("ct-complete", on);
      if (this.captionBox) this.captionBox.setAttribute("aria-live", on ? "off" : "polite");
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

    // A wrapper for typed code, carrying the typed-code style
    makeTyped() {
      const span = document.createElement("span");
      span.className = "ct-mark ct-typed";
      if (this.typedStyle) span.style.cssText = this.typedStyle;
      return span;
    }

    // Style the typed parts of a finished line, unless the style only lasts
    // while typing
    markLine(span, ranges) {
      if (!ranges || this.typedLasts === "typing") return;
      ranges.forEach(([start, end]) => {
        markRange(span, start, end, () => this.makeTyped());
      });
    }

    // Plain text that keeps its marks as it changes. It stands in for a text
    // node: typing and deleting only use `data`
    markedText(text, ranges) {
      const node = document.createElement("span");
      const self = this;
      const paint = (value) => {
        node.textContent = value;
        self.markLine(node, ranges);
      };
      paint(text);
      return {
        node,
        get data() {
          return node.textContent;
        },
        set data(value) {
          paint(value);
        },
      };
    }

    // With typed-lasts set to a time, fade the style out after it. Any later
    // render stops a pending fade
    scheduleFade() {
      if (typeof this.typedLasts !== "number") return;
      const token = this.fadeToken;
      setTimeout(() => {
        if (token !== this.fadeToken) return;
        this.code.querySelectorAll(".ct-typed").forEach((mark) => {
          mark.classList.remove("ct-typed");
          mark.style.cssText = "";
        });
      }, this.typedLasts);
    }

    // With emphasis-lasts set to a time, bring every line back to full
    // strength after it. Any later render stops a pending fade
    scheduleUndim() {
      if (typeof this.emphasisLasts !== "number") return;
      const token = this.fadeToken;
      setTimeout(() => {
        if (token !== this.fadeToken) return;
        this.code.classList.remove("has-line-highlights");
      }, this.emphasisLasts);
    }

    // `marked` shows what the version changed (emphasis and the typed-code
    // style); `fade` lets the style and emphasis fade, if they're set to. A
    // style or emphasis that's set to last always shows either way
    render(version, marked = true, fade = true) {
      const lines = this.versions[version];
      const keepLit = marked || this.emphasisLasts === "always";
      const lit = keepLit ? this.lit[version] : new Set();
      const emphasise =
        this.emphasis && this.emphasisLasts !== "typing" && lit.size > 0;

      const parts = lines.map((line, i) => {
        const n = i + 1;
        const anchor = this.anchors
          ? '<a href="" aria-label="' + n + '"></a>'
          : "";
        const cls = emphasise && lit.has(i) ? ' class="highlight-line"' : "";
        return '<span id="' + this.idPrefix + "-" + n + '"' + cls + ">" + anchor + line.html + "</span>";
      });

      this.code.innerHTML = parts.join("\n");
      this.code.classList.toggle("has-line-highlights", emphasise);
      this.el.classList.remove("ct-busy");
      this.current = version;
      this.showCaption(version);

      this.fadeToken++;
      if (emphasise && marked && fade) this.scheduleUndim();
      if (marked || this.typedLasts === "always") {
        const spans = lineSpans(this.code);
        this.typed[version].forEach((ranges, i) => this.markLine(spans[i], ranges));
        if (fade) this.scheduleFade();
      }
    }

    // Reserve the height of the tallest version and caption, so the slide doesn't jump
    // about as lines come and go. With fit-width, also fix the width at the
    // widest version's. Only possible once the slide is laid out
    measure() {
      if (this.measured || this.el.classList.contains("ct-busy")) return;
      if (!this.code.offsetHeight) return;
      const current = this.current;
      let tallest = 0;
      let tallestCaption = 0;
      let widest = 0;
      // Unset, the version box shrinks to fit the version in it
      this.el.style.removeProperty("--ct-code-width");
      // Captions are measured one at a time, as they show when stepping
      const complete = this.el.classList.contains("ct-complete");
      this.el.classList.remove("ct-complete");
      // Marked, in case the typed-code style changes the size of the text
      for (let v = 0; v < this.versions.length; v++) {
        this.render(v, true, false);
        tallest = Math.max(tallest, this.code.offsetHeight);
        if (this.fit) widest = Math.max(widest, this.box.offsetWidth);
        if (this.captionBox) {
          tallestCaption = Math.max(tallestCaption, this.captionBox.offsetHeight);
        }
      }
      this.el.classList.toggle("ct-complete", complete);
      if (this.captionBox) {
        this.captionBox.style.setProperty("--ct-caption-height", tallestCaption + "px");
      }
      this.code.style.boxSizing = "border-box";
      this.code.style.minHeight = tallest + "px";
      // A pixel spare, as offsetWidth rounds: a fraction short would scroll
      if (this.fit) this.el.style.setProperty("--ct-code-width", widest + 1 + "px");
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

    // Put a line into editing mode: plain text either side of a caret. Typing
    // goes into `typed`, a styled wrapper just before the caret. With `lead`
    // (typed-scope "line"), the wrapper takes in the whole line from that
    // many characters on, so all of it is styled while it's edited. `kept` is
    // the line's marks from earlier versions, which stay while it's edited
    edit(span, before, after, { typed = true, lead = -1, kept = [] } = {}) {
      const anchor = span.querySelector(":scope > a:first-child");
      span.textContent = "";
      if (anchor) span.appendChild(anchor);
      const caret = document.createElement("span");
      caret.className = "ct-caret";
      // The marks within `after`, counted from its start
      const tailKept = kept.map(([s, e]) => [s - before.length, e - before.length]);
      let tail = this.markedText(after, tailKept).node;
      const typedText = document.createTextNode("");
      const wrapper = this.makeTyped();
      wrapper.appendChild(typedText);
      let head;

      if (!typed) {
        head = this.markedText(before, kept);
        span.append(head.node, caret, tail);
      } else if (lead >= 0) {
        // The whole line is in the wrapper, so it needs no marks of its own
        head = document.createTextNode(before.slice(lead));
        tail = document.createTextNode(after);
        wrapper.prepend(head);
        wrapper.append(caret, tail);
        span.append(document.createTextNode(before.slice(0, lead)), wrapper);
      } else {
        head = this.markedText(before, kept);
        span.append(head.node, wrapper, caret, tail);
      }

      if (this.emphasis) span.classList.add("highlight-line");
      this.reveal(span);
      return { head, typed: typedText };
    }

    finish(span, line, ranges) {
      const anchor = span.querySelector(":scope > a:first-child");
      span.innerHTML = line.html;
      if (anchor) span.prepend(anchor);
      span.classList.toggle("highlight-line", this.emphasis);
      this.markLine(span, ranges);
    }

    // Type `text` into `typed`. If the line is empty up to here, its
    // indentation appears at once, in `head`: only the code itself is typed
    async type(head, typed, text, token) {
      const indent = head.data.length === 0 && typed.data.length === 0 ? indentOf(text) : 0;
      if (indent) head.data += text.slice(0, indent);
      for (const ch of text.slice(indent)) {
        await this.sleep(this.charDelay(), token);
        typed.data += ch;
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
      this.setComplete(false);
      this.render(from, false);
      // The caption changes as typing starts, not once it's finished
      this.showCaption(to);
      this.el.classList.add("ct-busy");
      this.busyTarget = to;

      const source = this.versions[from];
      const target = this.versions[to];
      const lineGap = this.speed * 4;
      const ranges = this.typed[to];
      // Marks already on screen that stay on a line while it's edited
      const keep = this.typedLasts === "always";
      const earlier = (a) => (keep && this.typed[from].get(a)) || [];
      const lineScope = this.typedScope === "line";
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
            const lead = lineScope ? Math.min(indentOf(a), p) : -1;
            const { head, typed } = this.edit(span, a.slice(0, a.length - s), a.slice(a.length - s), { lead, kept: earlier(e.a) });
            await this.backspace(head, a.length - s - p, token);
            await this.type(head, typed, b.slice(p, b.length - s), token);
            await this.sleep(lineGap, token);
            this.finish(span, target[e.b], ranges.get(e.b));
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
            // Indentation appears at once; only the code itself is typed
            const text = target[e.b].text;
            const indent = indentOf(text);
            const lead = lineScope ? indent : -1;
            const { head, typed } = this.edit(span, text.slice(0, indent), "", { lead });
            await this.type(head, typed, text.slice(indent), token);
            await this.sleep(lineGap, token);
            this.finish(span, target[e.b], ranges.get(e.b));
            pos++;
          } else if (e.type === "del") {
            const span = lines[pos];
            const text = source[e.a].text;
            const { head } = this.edit(span, text, "", { typed: false, kept: earlier(e.a) });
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

    // Show the state the fragments imply, without animating. With `final`
    // (steps switched off by fragment-toggle), show the last version instead
    sync(final = false) {
      this.cancel();
      this.setComplete(final);
      this.render(final ? this.last : this.autoplay ? 0 : this.visibleSteps());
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
      this.setComplete(false);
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
      // Keep the typed-code style for printing, rather than fade it
      instances.forEach((t) => {
        t.setComplete(true);
        t.render(t.last, true, false);
      });
      return;
    }

    // Steps switched off (by fragment-toggle, or `?fragments=false`): every
    // fragment is visible and none of their events fire, so show each block's
    // final version and don't animate. Checked live, since it can change
    const stepsOff = () => deck.getConfig().fragments === false;

    const onSlideOf = (t, slide) => t.slide === slide || (t.slide && t.slide.contains(slide));

    const byStep = new Map();
    instances.forEach((t) => {
      t.steps.forEach((s) => byStep.set(s, t));
      t.sync(stepsOff());
    });

    const onSlide = (slide) => {
      instances.forEach((t) => {
        if (onSlideOf(t, slide)) {
          t.measure();
          if (t.autoplay && !stepsOff()) t.play();
          else t.sync(stepsOff());
        } else if (t.el.classList.contains("ct-busy") || t.autoplay) {
          t.sync(stepsOff());
        }
      });
    };

    deck.on("slidechanged", (event) => onSlide(event.currentSlide));
    onSlide(deck.getCurrentSlide());

    const onFragments = (event) => {
      // None should arrive while steps are off, but don't act on any that do
      if (stepsOff()) return;
      const touched = new Set();
      (event.fragments || [event.fragment]).forEach((f) => {
        const t = byStep.get(f);
        if (t) touched.add(t);
      });
      touched.forEach((t) => t.onStepChange());
    };

    deck.on("fragmentshown", onFragments);
    deck.on("fragmenthidden", onFragments);

    // fragment-toggle switched steps off or on. Off: every block jumps to its
    // final version, stopping any animation. On: fragment-toggle keeps the
    // current slide complete (its `fragmentshown` has already arrived), so
    // autoplay blocks there stay final rather than replay; everything else
    // follows its fragments again, and autoplay blocks play on the next visit
    deck.on("fragmentstoggled", (event) => {
      const current = deck.getCurrentSlide();
      instances.forEach((t) => {
        if (!event.enabled) t.sync(true);
        else if (t.autoplay && onSlideOf(t, current)) return;
        else t.sync();
      });
    });

    // Fonts or layout settling can change the line height
    deck.on("resize", () => {
      const slide = deck.getCurrentSlide();
      instances.forEach((t) => {
        if (t.el.classList.contains("ct-busy")) return;
        t.measured = false;
        t.code.style.minHeight = "";
        t.el.style.removeProperty("--ct-code-width");
        if (t.captionBox) t.captionBox.style.removeProperty("--ct-caption-height");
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
