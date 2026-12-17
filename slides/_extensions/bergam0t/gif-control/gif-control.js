// gif-control: play animated GIFs in a revealjs deck a set number of times,
// then hold the last frame, without changing the GIF files.
//
// A GIF loops because of one small block in the file (the NETSCAPE2.0
// application extension). Without it, browsers play the animation once and
// stop on the last frame. For each GIF that should stop, this plugin fetches
// the file, copies its bytes without that block (or with a loop count, for
// more than one play) and shows the copy from a blob: URL. Giving the image a
// new blob: URL restarts the animation, which happens:
//
//   - when its slide is shown;
//   - when the fragment that holds it is shown;
//   - when it is clicked (unless replay-on-click is false).
//
// Choose per image, or for everything inside an element (a slide, a div):
//
//   ![](cat.gif){.play-once}       play once, then hold the last frame
//   ![](cat.gif){gif-plays=3}      play three times, then hold
//   ![](cat.gif){gif-plays=loop}   loop forever (the GIF as it is)
//
// Options (document YAML):
//
//   gif-control:
//     plays: loop             # GIFs with no class or attribute: loop or a number
//     replay-on-click: true   # click a GIF that has stopped to play it again
//
// If the GIF can't be fetched (for example, a deck opened from file://) or
// isn't a GIF, the image is left as it is, so it loops as before.

(function () {
  "use strict";

  const LOOP = Infinity;
  const MAX_PLAYS = 65536; // the loop count is 16 bits: 65535 repeats + 1
  const MARKED = "[data-gif-plays], .play-once";
  const REPLAY_CLASS = "gif-control-replay";

  // ---- GIF bytes ----------------------------------------------------------

  function colourTableSize(flags) {
    return flags & 0x80 ? 3 << ((flags & 0x07) + 1) : 0;
  }

  function ascii(bytes, start, length) {
    return String.fromCharCode.apply(null, bytes.subarray(start, start + length));
  }

  // Position after a chain of data sub-blocks that starts at `pos`
  function skipSubBlocks(bytes, pos) {
    for (;;) {
      if (pos >= bytes.length) throw new Error("data ends inside a block");
      const size = bytes[pos];
      pos += 1 + size;
      if (size === 0) return pos;
    }
  }

  // The application extension that makes a GIF loop
  function isLoopBlock(bytes, pos) {
    if (bytes[pos] !== 11) return false;
    const id = ascii(bytes, pos + 1, 11);
    return id === "NETSCAPE2.0" || id === "ANIMEXTS1.0";
  }

  function loopBlock(repeats) {
    const block = new Uint8Array(19);
    block.set([0x21, 0xff, 11]);
    for (let i = 0; i < 11; i++) block[3 + i] = "NETSCAPE2.0".charCodeAt(i);
    block.set([3, 1, repeats & 0xff, (repeats >> 8) & 0xff, 0], 14);
    return block;
  }

  // The GIF's bytes, as a list of parts, rewritten to play `plays` times.
  // Only the block structure is read: no image data is decoded.
  function rewrite(bytes, plays) {
    const signature = ascii(bytes, 0, 6);
    if (signature !== "GIF87a" && signature !== "GIF89a") {
      throw new Error("not a GIF");
    }
    let pos = 13 + colourTableSize(bytes[10]);
    if (pos > bytes.length) throw new Error("data ends inside the header");

    const head = bytes.slice(0, pos);
    const parts = [head];
    if (plays > 1) {
      head[4] = 0x39; // extensions need GIF89a
      // Browsers play a GIF (loop count + 1) times; 0 means forever
      parts.push(loopBlock(plays - 1));
    }

    for (;;) {
      if (pos >= bytes.length) {
        parts.push(new Uint8Array([0x3b])); // no trailer: add one
        return parts;
      }
      const start = pos;
      const type = bytes[pos];
      if (type === 0x3b) {
        parts.push(bytes.subarray(pos));
        return parts;
      }
      if (type === 0x21) {
        pos = skipSubBlocks(bytes, pos + 2);
        if (bytes[start + 1] === 0xff && isLoopBlock(bytes, start + 2)) continue;
      } else if (type === 0x2c) {
        // Image descriptor, local colour table, LZW code size, image data
        pos = skipSubBlocks(bytes, pos + 10 + colourTableSize(bytes[pos + 9]) + 1);
      } else {
        throw new Error("unexpected byte " + type + " at " + pos);
      }
      parts.push(bytes.subarray(start, pos));
    }
  }

  // ---- Options ------------------------------------------------------------

  // A number of plays, LOOP, or NaN if `value` isn't one
  function parsePlays(value) {
    const text = String(value).trim().toLowerCase();
    if (text === "loop" || text === "infinite" || text === "forever") return LOOP;
    if (/^\d+$/.test(text) && Number(text) >= 1) return Math.min(Number(text), MAX_PLAYS);
    return NaN;
  }

  function isGifUrl(url) {
    if (!url) return false;
    if (/^data:image\/gif[;,]/i.test(url)) return true;
    return /\.gif(?:$|[?#])/i.test(url);
  }

  // ---- Plugin -------------------------------------------------------------

  function Plugin() {
    let deck;
    let options;
    const gifs = new Map(); // img -> state

    function playsFor(img, slides) {
      const marked = img.closest(MARKED);
      if (!marked || !slides.contains(marked)) return options.plays;
      if (!marked.hasAttribute("data-gif-plays")) return 1;
      const value = marked.getAttribute("data-gif-plays");
      const plays = parsePlays(value);
      if (Number.isNaN(plays)) {
        console.warn("gif-control: gif-plays should be a number or loop, not", value, img);
        return LOOP;
      }
      return plays;
    }

    function prepare(img, state) {
      state.blob = fetch(state.source)
        .then((response) => {
          if (!response.ok) throw new Error("HTTP " + response.status);
          return response.arrayBuffer();
        })
        .then((buffer) => new Blob(rewrite(new Uint8Array(buffer), state.plays), { type: "image/gif" }))
        .catch((error) => {
          console.warn("gif-control: leaving " + state.source + " as it is:", error.message || error);
          gifs.delete(img);
          img.classList.remove(REPLAY_CLASS);
          return null;
        });
    }

    // Play the GIF again from its first frame
    function restart(img) {
      const state = gifs.get(img);
      if (!state) return;
      const turn = ++state.turn;
      state.blob.then((blob) => {
        if (!blob || turn !== state.turn) return;
        const old = state.url;
        state.url = URL.createObjectURL(blob);
        img.removeAttribute("data-src"); // so revealjs lazy loading doesn't replace it
        img.src = state.url;
        if (old) {
          // The old image stays on screen until the new one is ready
          const release = () => URL.revokeObjectURL(old);
          img.addEventListener("load", release, { once: true });
          img.addEventListener("error", release, { once: true });
        }
      });
    }

    // On the current slide and not in a fragment that is still hidden
    function isShown(img) {
      const slide = deck.getCurrentSlide();
      if (!slide || !slide.contains(img)) return false;
      for (let el = img; el && el !== slide; el = el.parentElement) {
        if (el.classList.contains("fragment") && !el.classList.contains("visible")) return false;
      }
      return true;
    }

    function restartShownIn(root) {
      if (!root) return;
      gifs.forEach((state, img) => {
        if ((root === img || root.contains(img)) && isShown(img)) restart(img);
      });
    }

    function start() {
      const slides = deck.getSlidesElement();
      slides.querySelectorAll("img").forEach((img) => {
        const source = img.getAttribute("data-src") || img.getAttribute("src");
        if (!isGifUrl(source)) return;
        const plays = playsFor(img, slides);
        if (plays === LOOP) return;
        const state = { source: new URL(source, document.baseURI).href, plays, turn: 0, url: null };
        gifs.set(img, state);
        prepare(img, state);
        if (options.replayOnClick) {
          img.classList.add(REPLAY_CLASS);
          img.addEventListener("click", () => restart(img));
        }
      });

      deck.on("slidechanged", (event) => restartShownIn(event.currentSlide));
      deck.on("fragmentshown", (event) => {
        (event.fragments || [event.fragment]).forEach(restartShownIn);
      });
      restartShownIn(deck.getCurrentSlide());
    }

    return {
      id: "gif-control",
      init(reveal) {
        deck = reveal;
        const config = deck.getConfig().gifControl || {};
        let plays = config.plays === undefined ? LOOP : parsePlays(config.plays);
        if (Number.isNaN(plays)) {
          console.warn("gif-control: plays should be a number or loop, not", config.plays);
          plays = LOOP;
        }
        const replay = config["replay-on-click"] ?? config.replayOnClick;
        options = { plays, replayOnClick: replay !== false };
        if (deck.isReady()) start();
        else deck.on("ready", start);
      },
      // Play a GIF that this plugin controls again from the start
      replay: (img) => restart(img)
    };
  }

  window.RevealGifControl = Plugin;
})();
