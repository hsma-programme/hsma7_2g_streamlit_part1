// fragment-toggle: turn every within-slide step (fragment) in a revealjs
// presentation on or off, so the same deck works for teaching (step by step)
// and for revision (each slide shown complete).
//
// Reveal already has the switch: with `fragments: false` it marks every
// fragment as visible and navigation skips them. This script adds the ways to
// flip it (a key, a Tools menu item), remembers the reader's choice, and tells
// other extensions when it changes.
//
// ---- Contract for other extensions ----------------------------------------
//
// Reveal does NOT fire `fragmentshown` / `fragmenthidden` when fragments are
// switched off or on, so anything driven by those events needs its own signal:
//
//   - While steps are off, the `.reveal` element has the class `fragments-off`.
//   - Every change fires `fragmentstoggled` on the deck:
//
//       Reveal.on("fragmentstoggled", (event) => {
//         if (event.enabled) { /* stepping again */ }
//         else { /* show the finished state */ }
//       });
//
//   - Extensions may start before or after this one, and `?fragments=false`
//     works even without it, so also check the state when starting:
//
//       const stepsOff = Reveal.getConfig().fragments === false;

(function () {
  "use strict";

  const STORAGE_KEY = "fragment-toggle:off";
  const EVENT = "fragmentstoggled";
  const OFF_CLASS = "fragments-off";

  const defaults = { key: "a", remember: true, menu: true };
  const options = Object.assign({}, defaults, window.FragmentToggleConfig || {});

  if (!/^[a-z0-9]$/i.test(options.key)) {
    console.warn("fragment-toggle: key must be a letter or digit, using 'a'");
    options.key = "a";
  }

  const KEY_LABEL = options.key.toUpperCase();

  // ---- Remembering the choice ---------------------------------------------

  // Storage can throw (private modes, file:// in some browsers): treat that as
  // "nothing remembered" rather than breaking the deck
  function readStored() {
    if (!options.remember) return null;
    try {
      const value = window.localStorage.getItem(STORAGE_KEY);
      if (value === "true") return true;
      if (value === "false") return false;
    } catch (err) {
      /* ignore */
    }
    return null;
  }

  function writeStored(off) {
    if (!options.remember) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, off ? "true" : "false");
    } catch (err) {
      /* ignore */
    }
  }

  // ---- Notice -------------------------------------------------------------

  let toast = null;
  let toastTimer = null;

  function showToast(enabled) {
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "fragment-toggle-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.appendChild(toast);
    }

    toast.innerHTML = enabled
      ? "Stepping through · press <kbd>" + KEY_LABEL + "</kbd> to show all steps"
      : "All steps shown · press <kbd>" + KEY_LABEL + "</kbd> to step through";

    // Restart the fade if it is already showing
    clearTimeout(toastTimer);
    toast.classList.remove("is-shown");
    void toast.offsetWidth;
    toast.classList.add("is-shown");
    toastTimer = setTimeout(() => toast.classList.remove("is-shown"), 2500);
  }

  // ---- Tools menu ---------------------------------------------------------

  let menuLink = null;

  function menuLabel(enabled) {
    return enabled ? "Show all steps" : "Step through slides";
  }

  function updateMenu(enabled) {
    if (!menuLink) return;
    menuLink.innerHTML = "<kbd>" + options.key + "</kbd> " + menuLabel(enabled);
  }

  // Quarto builds the Tools panel from its menu config: a list of
  // `li.slide-tool-item[data-item]`, each holding an <a> with a click handler.
  // The menu plugin selects items by `data-item` with the arrow keys and
  // clicks the <a> on Enter, so an item made the same way works the same way.
  function addMenuItem(deck, toolsList) {
    const items = Array.from(toolsList.querySelectorAll("li[data-item]"));
    const next =
      items.reduce((max, li) => Math.max(max, parseInt(li.getAttribute("data-item"), 10) || 0), -1) + 1;

    const li = document.createElement("li");
    li.className = "slide-tool-item fragment-toggle-item";
    li.setAttribute("data-item", String(next));

    menuLink = document.createElement("a");
    menuLink.href = "#";
    menuLink.addEventListener("click", (event) => {
      event.preventDefault();
      toggle(deck);
      const menu = deck.getPlugin && deck.getPlugin("menu");
      if (menu && typeof menu.closeMenu === "function") menu.closeMenu();
    });

    li.appendChild(menuLink);
    toolsList.appendChild(li);
    updateMenu(isEnabled(deck));
  }

  function findToolsList() {
    const tool = document.querySelector(".slide-menu .slide-tool-item");
    return tool ? tool.closest("ul") : null;
  }

  // The menu plugin may build its panels after Reveal is ready (it waits for
  // its stylesheet), so wait a little for the Tools list to appear
  function whenMenuReady(deck) {
    const list = findToolsList();
    if (list) {
      addMenuItem(deck, list);
      return;
    }

    const observer = new MutationObserver(() => {
      const found = findToolsList();
      if (found) {
        observer.disconnect();
        clearTimeout(giveUp);
        addMenuItem(deck, found);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const giveUp = setTimeout(() => observer.disconnect(), 10000);
  }

  // ---- Quarto's stepped code highlighting ---------------------------------

  // `code-line-numbers="1|2-3|5"` is built by Quarto as the original <code>
  // plus one absolutely positioned clone per further step, each a fragment
  // with that step's lines highlighted. With steps off every clone shows and
  // the last one sits on top, so only the final step's lines stand out.
  //
  // Instead, mark the lines highlighted in ANY step on the original block.
  // The CSS hides the clones and shows that merged highlight, but only while
  // `.fragments-off` is set, so this can be done once, up front.
  function prepareSteppedCode() {
    document.querySelectorAll(".reveal div.sourceCode pre").forEach((pre) => {
      const codes = Array.from(pre.children).filter((el) => el.tagName === "CODE");
      const original = codes[0];
      const steps = codes.slice(1).filter((el) => el.classList.contains("fragment"));
      if (!original || steps.length === 0) return;

      const merged = new Set();
      [original].concat(steps).forEach((code) => {
        Array.from(code.children).forEach((span, i) => {
          if (span.classList.contains("highlight-line")) merged.add(i);
        });
      });

      // No step highlights anything: leave the block alone
      if (merged.size === 0) return;

      original.classList.add("fragment-toggle-merged");
      Array.from(original.children).forEach((span, i) => {
        if (merged.has(i)) span.classList.add("fragment-toggle-line");
      });
      steps.forEach((code) => code.classList.add("fragment-toggle-step"));
    });
  }

  // ---- Switching ----------------------------------------------------------

  function isEnabled(deck) {
    return deck.getConfig().fragments !== false;
  }

  function dispatch(deck, enabled) {
    const target = deck.getRevealElement();
    if (typeof deck.dispatchEvent === "function") {
      deck.dispatchEvent({ target, type: EVENT, data: { enabled } });
    } else {
      const event = new CustomEvent(EVENT, { bubbles: true, cancelable: true });
      event.enabled = enabled;
      target.dispatchEvent(event);
    }
  }

  // The last fragment index on the current slide, or -1 if it has none
  function lastFragmentIndex(deck) {
    const slide = deck.getCurrentSlide();
    if (!slide) return -1;
    return Array.from(slide.querySelectorAll(".fragment[data-fragment-index]")).reduce(
      (max, el) => Math.max(max, parseInt(el.getAttribute("data-fragment-index"), 10)),
      -1
    );
  }

  function setEnabled(deck, enabled, { save = true, notify = true } = {}) {
    const changed = isEnabled(deck) !== enabled;

    if (changed) {
      deck.configure({ fragments: enabled });

      // Turning steps back on hides every fragment. Keep the slide on screen
      // complete instead, so nothing vanishes under the reader; stepping
      // resumes from the next slide (or ← steps back through this one). This
      // goes through Reveal's own navigation, so `fragmentshown` fires as usual.
      if (enabled) {
        const last = lastFragmentIndex(deck);
        if (last >= 0) deck.navigateFragment(last);
      }
    }

    deck.getRevealElement().classList.toggle(OFF_CLASS, !enabled);
    updateMenu(enabled);
    if (save) writeStored(!enabled);
    if (changed) dispatch(deck, enabled);
    if (notify) showToast(enabled);
  }

  function toggle(deck) {
    setEnabled(deck, !isEnabled(deck));
  }

  // ---- Wiring into Reveal -------------------------------------------------

  function init(deck) {
    const search = window.location.search;

    // Print/PDF output keeps Reveal's own handling of fragments
    const printing =
      (typeof deck.isPrintView === "function" && deck.isPrintView()) ||
      /print-pdf|view=print/i.test(search);
    if (printing) return;

    prepareSteppedCode();

    // The speaker view's slide previews load the deck with `?receiver`: follow
    // the main window's setting there, but don't save, notify or add controls
    const receiver = /receiver/i.test(search);

    // A `fragments` URL parameter wins, and Reveal has already applied it.
    // Otherwise use the remembered choice, if there is one.
    const fromUrl = new URLSearchParams(search).has("fragments");
    const stored = readStored();

    if (!fromUrl && stored === true) {
      setEnabled(deck, false, { save: false, notify: !receiver });
    } else {
      // Still sync the class (and the event, if the URL turned steps off)
      const enabled = isEnabled(deck);
      deck.getRevealElement().classList.toggle(OFF_CLASS, !enabled);
      if (!enabled) dispatch(deck, false);
    }

    // Follow changes made in another window of the same deck, such as the
    // main window while the speaker view is open
    window.addEventListener("storage", (event) => {
      if (event.key !== STORAGE_KEY || event.newValue === null) return;
      setEnabled(deck, event.newValue !== "true", { save: false, notify: false });
    });

    if (receiver) return;

    deck.addKeyBinding(
      {
        keyCode: KEY_LABEL.charCodeAt(0),
        key: KEY_LABEL,
        description: "Show all steps on/off"
      },
      () => toggle(deck)
    );

    if (options.menu) whenMenuReady(deck);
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
