// deck-search: search a revealjs deck from a Search tab in the slide menu (☰).
//
// Quarto ships reveal.js's own search plugin, which is only reachable with
// Ctrl+Shift+F and has some sharp edges: it treats the query as a regular
// expression, matches only inside single text nodes (so phrases in highlighted
// code fail), and wraps matches in <em> elements that it later strips from the
// whole page. This plugin replaces it:
//
//   - a Search tab beside Slides and Tools, with results that update as you type;
//   - plain-text, case- and accent-insensitive matching of every word typed
//     ("quoted phrases" stay together), across formatting and code highlighting;
//   - matches highlighted with the CSS Custom Highlight API, which never
//     changes the page;
//   - jumping to a match reveals the fragment that holds it;
//   - Ctrl/Cmd+Shift+F opens the tab instead of the old search box.
//
// Options (document YAML):
//
//   deck-search:
//     notes: false   # also search speaker notes

(function () {
  "use strict";

  const PANEL = "Search";
  const HIGHLIGHT = "deck-search";

  // Text in these elements is never searched
  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "IFRAME", "OBJECT", "EMBED",
    "CANVAS", "VIDEO", "AUDIO", "BUTTON", "INPUT", "TEXTAREA", "SELECT"
  ]);
  const SKIP_SELECTOR = "aside.notes, .code-copy-button, .deck-search-ui";

  // Text in different blocks is kept apart by a space, so that "Title" then
  // "Body" doesn't read as "TitleBody"; text in inline elements (such as the
  // spans of highlighted code) runs together, so "st.button" still matches
  const BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIV", "DL",
    "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3",
    "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE",
    "SECTION", "SUMMARY", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR",
    "UL", "CAPTION"
  ]);

  const MAX_MATCHES = 500;

  // ---- Text ---------------------------------------------------------------

  const COMBINING = /[̀-ͯ]/g;
  const SPACE = /\s/;

  // Lower case without accents, so "cafe" finds "Café". May return more or
  // fewer characters than it is given (e.g. "ﬁ" becomes "fi").
  function fold(ch) {
    const code = ch.charCodeAt(0);
    if (ch.length === 1 && code < 128) {
      return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : ch;
    }
    return ch.normalize("NFKD").replace(COMBINING, "").toLowerCase();
  }

  // Builds two versions of a piece of text: `text`, with runs of white space
  // collapsed, for showing in results; and `folded`, the same text passed
  // through fold(), for matching. `toText[i]` is the character of `text` that
  // folded character i came from. With `track`, it also records where in the
  // page each character of `text` is, so that a match can become a Range.
  class TextMap {
    constructor(track) {
      this.chars = [];
      this.foldedChars = [];
      this.toText = [];
      this.nodes = track ? [] : null;
      this.offsets = track ? [] : null;
      this.lengths = track ? [] : null;
      this.pendingBreak = false;
      this.last = null;
    }

    push(ch, node, offset, length) {
      this.chars.push(ch);
      if (this.nodes) {
        this.nodes.push(node);
        this.offsets.push(offset);
        this.lengths.push(length);
      }
      return this.chars.length - 1;
    }

    // One space, never two in a row and never at the start
    space(node, offset, length) {
      this.pendingBreak = false;
      if (!this.chars.length || this.chars[this.chars.length - 1] === " ") return;
      this.foldedChars.push(" ");
      this.toText.push(this.push(" ", node, offset, length));
    }

    breakHere() {
      this.pendingBreak = true;
    }

    add(str, node) {
      for (let i = 0; i < str.length; ) {
        const ch = String.fromCodePoint(str.codePointAt(i));
        if (SPACE.test(ch)) {
          this.space(node, i, ch.length);
        } else {
          // A block boundary with no white space in the page: a zero-width space
          if (this.pendingBreak) this.space(node, i, 0);
          const at = this.push(ch, node, i, ch.length);
          const folded = fold(ch);
          for (let k = 0; k < folded.length; k++) {
            this.foldedChars.push(folded[k]);
            this.toText.push(at);
          }
        }
        i += ch.length;
      }
    }

    finish() {
      if (this.chars[this.chars.length - 1] === " ") {
        this.chars.pop();
        if (this.nodes) {
          this.nodes.pop();
          this.offsets.pop();
          this.lengths.pop();
        }
        this.foldedChars.pop();
        this.toText.pop();
      }
      this.text = this.chars.join("");
      this.folded = this.foldedChars.join("");
      this.chars = this.foldedChars = null;
      return this;
    }
  }

  function foldText(str) {
    const map = new TextMap(false);
    map.add(str || "", null);
    return map.finish();
  }

  function skipElement(el) {
    return SKIP_TAGS.has(el.nodeName.toUpperCase()) || el.matches(SKIP_SELECTOR);
  }

  function blockOf(node, root) {
    let el = node.parentNode;
    while (el && el !== root && !BLOCK_TAGS.has(el.nodeName.toUpperCase())) el = el.parentNode;
    return el;
  }

  // The text under `root`, in page order
  function readText(root, track) {
    const map = new TextMap(track);
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          return node.nodeType === 1 && skipElement(node)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT;
        }
      }
    );
    let lastBlock = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 1) {
        if (node.nodeName.toUpperCase() === "BR") map.breakHere();
        continue;
      }
      const block = blockOf(node, root);
      if (block !== lastBlock) {
        map.breakHere();
        lastBlock = block;
      }
      map.add(node.nodeValue, node);
    }
    return map.finish();
  }

  // ---- Index --------------------------------------------------------------

  function slideTitle(slide) {
    const attr = slide.getAttribute("data-menu-title");
    if (attr && attr.trim()) return attr.trim();
    const heading = slide.querySelector("h1, h2, h3");
    return heading ? heading.textContent.replace(/\s+/g, " ").trim() : "";
  }

  function readNotes(slide) {
    const notes = Array.from(slide.querySelectorAll("aside.notes"));
    if (!notes.length) return null;
    const map = new TextMap(false);
    notes.forEach((aside) => {
      const part = readText(aside, false);
      map.breakHere();
      map.add(part.text, null);
    });
    return map.finish();
  }

  // Read fresh each time the search opens: other extensions (such as typed
  // code) may have changed the slides since
  function buildIndex(deck, options) {
    return deck.getSlides().map((slide, i) => {
      const indices = deck.getIndices(slide);
      const title = slideTitle(slide);
      return {
        slide,
        h: indices.h,
        v: indices.v,
        number: i + 1,
        label: title || "Slide " + (i + 1),
        title: foldText(title),
        body: readText(slide, false),
        notes: options.notes ? readNotes(slide) : null
      };
    });
  }

  // ---- Matching -----------------------------------------------------------

  // Words, or "quoted phrases", folded like the slide text
  function parseQuery(raw) {
    const terms = [];
    const re = /"([^"]*)"?|(\S+)/g;
    let m;
    while ((m = re.exec(raw))) {
      const term = foldText(m[1] !== undefined ? m[1] : m[2]).folded;
      if (term && !terms.includes(term)) terms.push(term);
    }
    // Longest first, so a longer term's highlight wins where they overlap
    terms.sort((a, b) => b.length - a.length);
    const phrase = foldText(raw.replace(/"/g, " ")).folded;
    return { terms, phrase: terms.length > 1 ? phrase : "" };
  }

  function search(index, raw) {
    const query = parseQuery(raw);
    const { terms, phrase } = query;
    if (!terms.length) return { query, results: [] };

    const results = [];
    index.forEach((entry) => {
      const fields = [entry.title, entry.body];
      if (entry.notes) fields.push(entry.notes);
      if (!terms.every((t) => fields.some((f) => f.folded.includes(t)))) return;

      const inTitle = terms.filter((t) => entry.title.folded.includes(t)).length;
      let score = inTitle === terms.length ? 100 : 10 * inTitle;
      if (phrase && fields.some((f) => f.folded.includes(phrase))) score += 50;

      const onSlide = (t) => entry.title.folded.includes(t) || entry.body.folded.includes(t);
      results.push({ entry, score, inNotes: !terms.every(onSlide) });
    });

    results.sort((a, b) => b.score - a.score || a.entry.number - b.entry.number);
    return { query, results };
  }

  // Positions in `field.text` of every term, merged where they overlap
  function matchSpans(field, terms, from, to) {
    const spans = [];
    terms.forEach((term) => {
      let i = field.folded.indexOf(term);
      while (i !== -1 && spans.length < MAX_MATCHES) {
        const start = field.toText[i];
        const end = field.toText[i + term.length - 1] + 1;
        if (end > from && start < to) spans.push([Math.max(start, from), Math.min(end, to)]);
        i = field.folded.indexOf(term, i + term.length);
      }
    });
    spans.sort((a, b) => a[0] - b[0]);
    const merged = [];
    spans.forEach((span) => {
      const prev = merged[merged.length - 1];
      if (prev && span[0] <= prev[1]) prev[1] = Math.max(prev[1], span[1]);
      else merged.push(span.slice());
    });
    return merged;
  }

  // What to highlight in a field: the whole phrase where it appears, so that
  // "import streamlit as st" doesn't light up every "as" and "st"; otherwise
  // each word
  function marksFor(field, query) {
    return query.phrase && field.folded.includes(query.phrase) ? [query.phrase] : query.terms;
  }

  // Where the best match starts in `field.folded`, and its length
  function anchorIn(field, query) {
    if (query.phrase) {
      const at = field.folded.indexOf(query.phrase);
      if (at !== -1) return { at, length: query.phrase.length };
    }
    let best = null;
    query.terms.forEach((term) => {
      const at = field.folded.indexOf(term);
      if (at !== -1 && (!best || at < best.at)) best = { at, length: term.length };
    });
    return best;
  }

  // About a line of text around the best match
  function snippet(field, query) {
    const anchor = anchorIn(field, query);
    if (!anchor) return null;
    const text = field.text;
    const start = field.toText[anchor.at];
    const end = field.toText[anchor.at + anchor.length - 1] + 1;

    let from = Math.max(0, start - 30);
    let to = Math.min(text.length, Math.max(end, from + 100));
    if (from > 0) {
      const gap = text.indexOf(" ", from);
      if (gap !== -1 && gap < start) from = gap + 1;
    }
    if (to < text.length) {
      const gap = text.lastIndexOf(" ", to);
      if (gap > end) to = gap;
    }
    return { field, from, to };
  }

  // ---- Building the results -----------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Text from slides only ever goes in as text, never as HTML
  function appendMarked(parent, text, from, to, spans) {
    let pos = from;
    spans.forEach(([start, end]) => {
      if (start > pos) parent.append(text.slice(pos, start));
      parent.append(el("mark", "", text.slice(start, end)));
      pos = end;
    });
    if (pos < to) parent.append(text.slice(pos, to));
  }

  // ---- The plugin ---------------------------------------------------------

  function Plugin() {
    let deck;
    let menu = null;
    let options = { notes: false };

    let ui = null;          // { root, input, status, list }
    let floating = null;    // the fallback box, when there is no slide menu
    let index = null;
    let stale = true;
    let found = { query: null, results: [] };
    let selected = -1;
    let timer = null;
    let highlighted = null; // the slide whose matches are highlighted

    const canHighlight =
      typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";

    // ---- Searching --------------------------------------------------------

    function run() {
      clearTimeout(timer);
      timer = null;
      if (stale || !index) {
        index = buildIndex(deck, options);
        stale = false;
      }
      found = search(index, ui.input.value);
      render();
    }

    function render() {
      const { query, results } = found;
      ui.list.replaceChildren();
      selected = -1;
      ui.input.removeAttribute("aria-activedescendant");
      ui.input.setAttribute("aria-expanded", results.length ? "true" : "false");

      if (!query.terms.length) {
        ui.status.textContent = "Search all " + index.length + " slides";
        return;
      }
      if (!results.length) {
        ui.status.textContent = "No matches";
        return;
      }
      ui.status.textContent = results.length === 1 ? "1 slide" : results.length + " slides";

      results.forEach((result, i) => {
        const { entry } = result;
        const item = el("li", "deck-search-result");
        item.id = "deck-search-result-" + i;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");

        const head = el("div", "deck-search-head");
        head.append(el("span", "deck-search-number", String(entry.number)));
        const title = el("span", "deck-search-title");
        if (entry.title.text) {
          const t = entry.title;
          appendMarked(title, t.text, 0, t.text.length, matchSpans(t, marksFor(t, query), 0, t.text.length));
        } else {
          title.textContent = entry.label;
          title.classList.add("is-untitled");
        }
        head.append(title);
        if (result.inNotes) head.append(el("span", "deck-search-tag", "notes"));
        item.append(head);

        const source =
          [entry.body, entry.notes].find((f) => f && query.terms.some((t) => f.folded.includes(t))) || null;
        const snip = source && snippet(source, query);
        if (snip) {
          const line = el("div", "deck-search-snippet");
          if (snip.from > 0) line.append("… ");
          const marks = matchSpans(snip.field, marksFor(snip.field, query), snip.from, snip.to);
          appendMarked(line, snip.field.text, snip.from, snip.to, marks);
          if (snip.to < snip.field.text.length) line.append(" …");
          item.append(line);
        }

        item.addEventListener("mousemove", () => {
          if (selected !== i) select(i, false);
        });
        item.addEventListener("click", (event) => {
          event.preventDefault();
          go(result);
        });
        ui.list.append(item);
      });
      select(0, false);
      ui.list.scrollTop = 0;
    }

    function select(i, scroll) {
      const items = ui.list.children;
      if (!items.length) return;
      i = Math.max(0, Math.min(items.length - 1, i));
      if (items[selected]) {
        items[selected].classList.remove("is-selected");
        items[selected].setAttribute("aria-selected", "false");
      }
      selected = i;
      items[i].classList.add("is-selected");
      items[i].setAttribute("aria-selected", "true");
      ui.input.setAttribute("aria-activedescendant", items[i].id);
      if (scroll) items[i].scrollIntoView({ block: "nearest" });
    }

    // ---- Going to a result ------------------------------------------------

    function rangeFor(field, at, length) {
      const first = field.toText[at];
      const last = field.toText[at + length - 1];
      try {
        const range = document.createRange();
        range.setStart(field.nodes[first], field.offsets[first]);
        range.setEnd(field.nodes[last], field.offsets[last] + field.lengths[last]);
        return range;
      } catch (err) {
        return null;
      }
    }

    function isShown(node) {
      const parent = node.parentElement;
      return !parent || typeof parent.checkVisibility !== "function" || parent.checkVisibility();
    }

    // The fragment to step to so that `node` is on screen, or -1 if it already is
    function fragmentFor(node, slide) {
      let max = -1;
      let hidden = false;
      for (let el = node.parentElement; el && el !== slide; el = el.parentElement) {
        if (!el.classList.contains("fragment")) continue;
        const i = parseInt(el.getAttribute("data-fragment-index"), 10);
        if (!isNaN(i)) max = Math.max(max, i);
        if (!el.classList.contains("visible")) hidden = true;
      }
      return hidden ? max : -1;
    }

    function clearHighlight() {
      highlighted = null;
      if (canHighlight) CSS.highlights.delete(HIGHLIGHT);
    }

    function go(result) {
      const { entry } = result;
      const query = found.query;
      close();

      clearHighlight();
      highlighted = entry.slide;
      deck.slide(entry.h, entry.v);

      // Read the slide again, now that it is on screen, with page positions
      const field = readText(entry.slide, true);
      const ranges = [];
      marksFor(field, query).forEach((term) => {
        let i = field.folded.indexOf(term);
        while (i !== -1 && ranges.length < MAX_MATCHES) {
          const range = rangeFor(field, i, term.length);
          if (range) ranges.push(range);
          i = field.folded.indexOf(term, i + term.length);
        }
      });
      if (canHighlight && ranges.length) CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));

      // Step through fragments until the best visible match is shown
      if (deck.getConfig().fragments !== false) {
        const anchor = anchorIn(field, query);
        let node = null;
        if (anchor) {
          const candidates = [anchor.at];
          query.terms.forEach((term) => {
            for (let i = field.folded.indexOf(term); i !== -1 && candidates.length < 50; i = field.folded.indexOf(term, i + 1)) {
              candidates.push(i);
            }
          });
          for (const at of candidates) {
            const n = field.nodes[field.toText[at]];
            if (n && isShown(n)) {
              node = n;
              break;
            }
          }
        }
        const fragment = node ? fragmentFor(node, entry.slide) : -1;
        if (fragment >= 0) deck.navigateFragment(fragment);
      }
    }

    // ---- Opening and closing ----------------------------------------------

    function focusInput() {
      ui.input.focus({ preventScroll: true });
      ui.input.select();
    }

    function open(event) {
      if (!ui) return;
      if (menu && !floating) {
        menu.openPanel(event || null, PANEL);
      } else if (floating) {
        floating.hidden = false;
      }
      stale = true;
      focusInput();
      run();
    }

    function close() {
      if (document.activeElement === ui.input) ui.input.blur();
      if (floating) floating.hidden = true;
      else if (menu && menu.isOpen()) menu.closeMenu();
    }

    function isOpen() {
      if (floating) return !floating.hidden;
      return !!(menu && menu.isOpen() && ui.root.classList.contains("active-menu-panel"));
    }

    // ---- The search box ---------------------------------------------------

    function buildUI(root) {
      root.classList.add("deck-search-ui");

      const box = el("div", "deck-search-box");
      const input = el("input", "deck-search-input");
      input.type = "search";
      input.placeholder = "Search slides";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("aria-label", "Search slides");
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-controls", "deck-search-results");
      input.setAttribute("aria-expanded", "false");
      box.append(input);

      const status = el("div", "deck-search-status");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");

      const list = el("ul", "deck-search-results");
      list.id = "deck-search-results";
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Matching slides");

      const hint = el("div", "deck-search-hint");
      hint.innerHTML =
        "<kbd>↑</kbd> <kbd>↓</kbd> choose · <kbd>Enter</kbd> go · <kbd>Esc</kbd> close";

      root.append(box, status, list, hint);
      ui = { root, input, status, list };

      input.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(run, 80);
      });

      // The menu (and reveal.js, and other extensions) listen for keys on the
      // document; keep everything typed here to the box. The menu, for one,
      // would take j, k, h, l, space and the arrows. Esc is let through so
      // the menu closes itself.
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          if (floating) {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else {
            setTimeout(() => ui.input.blur(), 0);
          }
          return;
        }
        event.stopPropagation();
        if (event.isComposing) return;

        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          select(selected + (event.key === "ArrowDown" ? 1 : -1), true);
        } else if (event.key === "Enter") {
          event.preventDefault();
          if (timer) run();
          const result = found.results[Math.max(selected, 0)];
          if (result) go(result);
        }
      });
      // reveal.js opens its help on "?" from keypress, without checking for inputs
      input.addEventListener("keypress", (event) => event.stopPropagation());
      input.addEventListener("keyup", (event) => {
        if (event.key !== "Escape") event.stopPropagation();
      });
    }

    // ---- The slide menu ---------------------------------------------------

    function menuParts() {
      const toolbar = document.querySelector(".slide-menu .slide-menu-toolbar");
      const closeButton = toolbar && toolbar.querySelector("#close");
      const panel = document.querySelector(".slide-menu .slide-menu-panel");
      return toolbar && closeButton && panel ? { toolbar, closeButton, panel } : null;
    }

    // A toolbar button and a panel made like the menu's own, so its
    // openPanel() and styles work on them
    function addToMenu(parts) {
      const buttons = parts.toolbar.querySelectorAll("[data-button]");
      const button = el("li", "toolbar-panel-button deck-search-button");
      button.setAttribute("data-panel", PANEL);
      // The menu's ← → keys move between panels by this number. Using the
      // next free one keeps them working (they skip this tab, but never fail).
      button.setAttribute("data-button", String(buttons.length));
      button.append(el("i", "fas fa-deck-search"), el("br"));
      button.append(el("span", "slide-menu-toolbar-label", "Search"));
      button.addEventListener("click", (event) => open(event));
      parts.toolbar.insertBefore(button, parts.closeButton);

      const panel = el("div", "slide-menu-panel deck-search-panel");
      panel.setAttribute("data-panel", PANEL);
      buildUI(panel);
      parts.panel.parentNode.append(panel);

      // When the menu opens on this tab (☰ button, M key), get ready to type;
      // when it closes, give the keyboard back to the slides
      let wasOpen = false;
      new MutationObserver(() => {
        const nowOpen = menu.isOpen();
        if (nowOpen === wasOpen) return;
        wasOpen = nowOpen;
        if (nowOpen) {
          stale = true;
          if (panel.classList.contains("active-menu-panel")) {
            focusInput();
            if (ui.input.value.trim()) run();
          }
        } else if (document.activeElement === ui.input) {
          ui.input.blur();
        }
      }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    }

    // With no slide menu, a box in the corner of the screen instead
    function addFloating() {
      floating = el("div", "deck-search-floating");
      floating.hidden = true;
      buildUI(floating);
      document.body.append(floating);
      document.addEventListener("mousedown", (event) => {
        if (!floating.hidden && !floating.contains(event.target)) close();
      });
    }

    function whenMenuReady(callback) {
      const parts = menuParts();
      if (parts) return callback(parts);
      const observer = new MutationObserver(() => {
        const ready = menuParts();
        if (ready) {
          observer.disconnect();
          clearTimeout(giveUp);
          callback(ready);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const giveUp = setTimeout(() => {
        observer.disconnect();
        callback(null);
      }, 10000);
    }

    // ---- Wiring into reveal.js --------------------------------------------

    function onKeyDown(event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (!(event.code === "KeyF" || event.key === "f" || event.key === "F")) return;
      if (event.shiftKey) {
        // Before reveal.js's search plugin sees it
        event.preventDefault();
        event.stopImmediatePropagation();
        if (ui) open();
      } else if (event.key === "F") {
        // Ctrl+F with Caps Lock on: the old plugin opens on this too. Let the
        // browser's own find open instead.
        event.stopImmediatePropagation();
      }
    }

    function start() {
      const params = window.location.search;
      const printing =
        (typeof deck.isPrintView === "function" && deck.isPrintView()) ||
        /print-pdf|view=print/i.test(params);
      // The speaker view's slide previews load the deck with ?receiver
      if (printing || /receiver/i.test(params)) return;

      window.addEventListener("keydown", onKeyDown, true);

      deck.on("slidechanged", () => {
        if (highlighted && deck.getCurrentSlide() !== highlighted) clearHighlight();
      });

      menu = deck.getPlugin("menu") || null;
      if (!menu || typeof menu.openPanel !== "function") {
        menu = null;
        addFloating();
        return;
      }
      whenMenuReady((parts) => {
        if (parts) addToMenu(parts);
        else addFloating();
      });
    }

    return {
      id: "deck-search",
      init(reveal) {
        deck = reveal;
        const config = deck.getConfig().deckSearch || {};
        options = { notes: config.notes === true };
        if (deck.isReady()) start();
        else deck.on("ready", start);
      },
      open: () => open(),
      close: () => close(),
      isOpen: () => isOpen()
    };
  }

  window.RevealDeckSearch = Plugin;
})();
