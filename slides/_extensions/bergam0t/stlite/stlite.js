// Load stlite iframes on demand.
//
// Each stlite iframe runs its own Pyodide runtime (roughly 150-300 MB), so
// loading every app on page load can use a lot of memory. stlite.lua writes
// the app URL to `data-stlite-src`; this script sets `src` when the app is
// needed and resets it to about:blank when it isn't.
//
// - reveal.js: an app is loaded while the current slide is between
//   `preload-ahead` slides before its own slide and `keep-behind` slides
//   after it (from data attributes set by stlite.lua).
// - reveal.js speaker view previews: apps are never loaded.
// - reveal.js print/PDF or scroll view, and non-reveal documents: all apps load.
//
// `data-stlite-src` is ignored by reveal.js, so its own lazy-loading and
// fragment handling (which would delay loading until a fragment is shown)
// doesn't interfere.

(function () {
  var DEFAULT_PRELOAD_AHEAD = 1;
  var DEFAULT_KEEP_BEHIND = 0;

  function frames() {
    return document.querySelectorAll("iframe.stlite[data-stlite-src]");
  }

  function lazyFrames() {
    return Array.prototype.filter.call(frames(), function (f) {
      return f.getAttribute("data-stlite-lazy") !== "false";
    });
  }

  function countAttr(f, name, fallback) {
    var v = parseInt(f.getAttribute(name), 10);
    return isNaN(v) || v < 0 ? fallback : v;
  }

  function loadFrame(f) {
    if (!f.getAttribute("src")) f.setAttribute("src", f.getAttribute("data-stlite-src"));
  }

  function unloadFrame(f) {
    if (f.getAttribute("src")) {
      // Removing src alone doesn't unload the frame in all browsers (Firefox).
      f.setAttribute("src", "about:blank");
      f.removeAttribute("src");
    }
  }

  function loadAll() {
    lazyFrames().forEach(loadFrame);
  }

  function sync() {
    var slides = Reveal.getSlides();
    var current = slides.indexOf(Reveal.getCurrentSlide());
    lazyFrames().forEach(function (f) {
      var own = slides.indexOf(f.closest("section"));
      if (own === -1) {
        loadFrame(f);
        return;
      }
      var ahead = countAttr(f, "data-stlite-preload-ahead", DEFAULT_PRELOAD_AHEAD);
      var behind = countAttr(f, "data-stlite-keep-behind", DEFAULT_KEEP_BEHIND);
      if (current >= own - ahead && current <= own + behind) loadFrame(f);
      else unloadFrame(f);
    });
  }

  function setup() {
    if (typeof window.Reveal === "undefined") {
      loadAll();
      return;
    }
    if (Reveal.isSpeakerNotes && Reveal.isSpeakerNotes()) {
      return;
    }
    if ((Reveal.isPrintView && Reveal.isPrintView()) ||
        (Reveal.isScrollView && Reveal.isScrollView())) {
      loadAll();
      return;
    }
    Reveal.on("slidechanged", sync);
    if (Reveal.isReady()) sync();
    else Reveal.on("ready", sync);
  }

  window.addEventListener("load", function () {
    // iframe-resizer normally takes the allowed origin from each iframe's src
    // when it is set up, but lazy iframes have no src yet, so list it here.
    var origins = [];
    frames().forEach(function (f) {
      var o = new URL(f.getAttribute("data-stlite-src"), location.href).origin;
      if (origins.indexOf(o) === -1) origins.push(o);
    });
    iFrameResize({ minHeight: 140, checkOrigin: origins }, ".stlite");
    setup();
  });
})();
