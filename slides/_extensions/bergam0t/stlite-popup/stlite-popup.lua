-- stlite-popup: "Try it" buttons that open a Streamlit app over a revealjs
-- presentation. The app runs in the browser with stlite (Streamlit on Pyodide),
-- and its code can be shown, edited and run again without leaving the slides.
--
-- Usage:
--
--   filters:
--     - stlite-popup
--
-- Options (all optional):
--
--   stlite-popup:
--     stlite-version: "1.12.2"  # the @stlite/browser release, from jsDelivr
--     requirements: [simpy]     # installed when stlite first starts
--     files: [code/model.py]    # put beside the app, so `import model` works
--     preload: false            # idle: start stlite once the deck is ready
--     key: "t"                  # opens the Streamlit scratchpad (letter or digit)
--     menu: true                # add the scratchpad to the Tools menu
--     font-size: 18             # the code editor's, in px
--     app-zoom: 1               # scale the app, for example 1.25 on a projector
--
-- Paths are relative to the deck, and may lead out of its folder. A file is put
-- beside the app under its own name. To put it somewhere else, give `path` and
-- `as`:
--
--     files:
--       - code/model.py
--       - path: data/arrivals.csv
--         as: data/arrivals.csv
--
-- A "Try it" button. The block holds the whole app, as `streamlit run` would
-- see it:
--
--   ```{.python .stlite-try label="Try it" title="Columns"}
--   import streamlit as st
--   st.write("Hello")
--   ```
--
-- The slide shows only the button, unless the block has show-code="true". The
-- window's title is "Try it: " and the slide's heading, unless `title` is given.
-- open-code="true" opens the window with the code beside the app, and
-- open-code="false" with it hidden; left out, the window shows the code or not
-- as it did last time.
--
-- The scratchpad is an app of your own, opened with the key or from the Tools
-- menu. Its code is kept in the browser.
--
-- A warm-up button starts Python in the background, so that the first app
-- opens quickly later. It shows how starting is going, and once Python is
-- ready it opens the scratchpad. Put one on any slide, inline or as a block:
--
--   [Warm up Streamlit]{.stlite-warmup}
--
--   ::: {.stlite-warmup}
--   :::
--
-- Outside revealjs it is left out.
--
-- The work is done in the browser by stlite-popup.js; this filter only adds the
-- script, passes the options and files to it, and turns blocks into buttons.

local options = {
  stliteVersion = "1.12.2",
  requirements = {},
  files = {},
  preload = false,
  key = "t",
  menu = true,
  fontSize = 18,
  appZoom = 1
}

local snippet_count = 0

-- The files are written into the HTML, so warn when they add a lot to it
local LARGE_FILES_MB = 5

local function warn(message)
  quarto.log.warning("stlite-popup: " .. message)
end

local function is_true(value)
  if value == nil then
    return false
  end

  if type(value) == "boolean" then
    return value
  end

  return pandoc.utils.stringify(value) == "true"
end

-- Quarto reads metadata as Markdown, which turns __init__.py into a bold "init"
-- and data\x.csv into "data" and a LaTeX command. This puts a file name back
local function as_typed(value)
  if pandoc.utils.type(value) ~= "Inlines" then
    return pandoc.utils.stringify(value)
  end

  local marks = { Strong = "__", Emph = "_", Strikeout = "~~", Subscript = "~", Superscript = "^" }
  local parts = {}
  for _, item in ipairs(value) do
    local mark = marks[item.t]
    if mark then
      table.insert(parts, mark .. as_typed(item.content) .. mark)
    elseif item.t == "Quoted" then
      local quote = item.quotetype == "DoubleQuote" and '"' or "'"
      table.insert(parts, quote .. as_typed(item.content) .. quote)
    elseif item.t == "Str" or item.t == "Code" or item.t == "RawInline" then
      table.insert(parts, item.text)
    else
      table.insert(parts, pandoc.utils.stringify(item))
    end
  end

  -- And the typographic punctuation
  return (table.concat(parts)
    :gsub("\u{2019}", "'")
    :gsub("\u{2014}", "---")
    :gsub("\u{2013}", "--")
    :gsub("\u{2026}", "..."))
end

-- A single value or a list of them, as a list
local function as_list(value)
  if pandoc.utils.type(value) == "List" then
    return value
  end
  return { value }
end

-- A relative path with forward slashes, or nil if it is absolute. With
-- `inside`, also nil if it climbs out of its folder
local function clean_path(text, inside)
  local path = text:gsub("\\", "/"):gsub("^%./", "")
  if path == "" or path:match("^/") or path:match("^%a:") then
    return nil
  end
  if inside then
    for part in path:gmatch("[^/]+") do
      if part == ".." then
        return nil
      end
    end
  end
  return path
end

local function read_files_option(value)
  local files = {}
  for _, item in ipairs(as_list(value)) do
    local source, target
    if pandoc.utils.type(item) == "table" or (type(item) == "table" and item["path"] ~= nil) then
      source = item["path"] and as_typed(item["path"])
      target = item["as"] and as_typed(item["as"])
    else
      source = as_typed(item)
    end

    if not source or source == "" then
      warn("each of files needs a path, leaving one out")
    else
      table.insert(files, { source = source, target = target })
    end
  end
  return files
end

local function read_options(meta)
  local given = meta["stlite-popup"]

  if type(given) ~= "table" then
    return
  end

  if given["stlite-version"] ~= nil then
    local version = pandoc.utils.stringify(given["stlite-version"])
    if version:match("^[%w%.%-]+$") then
      options.stliteVersion = version
    else
      warn("stlite-version looks wrong, keeping " .. options.stliteVersion)
    end
  end

  if given["requirements"] ~= nil then
    options.requirements = {}
    for _, item in ipairs(as_list(given["requirements"])) do
      table.insert(options.requirements, as_typed(item))
    end
  end

  if given["files"] ~= nil then
    options.files = read_files_option(given["files"])
  end

  if given["preload"] ~= nil then
    local value = given["preload"]
    if type(value) ~= "boolean" then
      value = pandoc.utils.stringify(value)
    end
    options.preload = value == true or value == "true" or value == "idle"
  end

  if given["key"] ~= nil then
    local key = pandoc.utils.stringify(given["key"])
    -- A single letter or digit: Reveal binds keys by key code, and other
    -- characters don't map to one reliably across keyboard layouts
    if key:match("^%w$") then
      options.key = key:lower()
    else
      warn("key must be a single letter or digit, keeping '" .. options.key .. "'")
    end
  end

  if given["menu"] ~= nil then
    options.menu = is_true(given["menu"])
  end

  if given["font-size"] ~= nil then
    local size = tonumber((pandoc.utils.stringify(given["font-size"]):gsub("px$", "")))
    if size then
      options.fontSize = size
    else
      warn("font-size must be a number of pixels, keeping " .. options.fontSize)
    end
  end

  if given["app-zoom"] ~= nil then
    local zoom = tonumber(pandoc.utils.stringify(given["app-zoom"]))
    if zoom and zoom >= 0.5 and zoom <= 3 then
      options.appZoom = zoom
    else
      warn("app-zoom must be a number from 0.5 to 3, keeping " .. options.appZoom)
    end
  end
end

-- JSON that is safe inside a <script> element: with no "<" at all, the content
-- can't close the element early
local function script_json(value)
  return (quarto.json.encode(value):gsub("<", "\\u003c"))
end

local function escape_html(text)
  return (text:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"):gsub('"', "&quot;"))
end

-- The files named by the `files` option, found relative to the deck
local function read_files(wanted)
  local folder = pandoc.path.directory(quarto.doc.input_file)
  local files = {}
  local taken = {}
  local total = 0

  for _, file in ipairs(wanted) do
    local source = clean_path(file.source)
    local target = file.target and clean_path(file.target, true)
    if not source then
      warn("files must be given relative to the deck, leaving out " .. file.source)
    elseif file.target and not target then
      warn("`as` must be a path inside the app's folder, leaving out " .. file.source)
    else
      target = target or pandoc.path.filename(source)
      local handle = io.open(pandoc.path.join({ folder, source }), "rb")
      local content = handle and handle:read("a")
      if handle then
        handle:close()
      end

      if not content then
        warn("could not read the file " .. file.source)
      elseif target == "app.py" then
        warn("app.py is the app itself, so " .. file.source .. " can't be put there")
      elseif taken[target] then
        warn("two files would both be " .. target .. ", leaving out " .. file.source)
      else
        taken[target] = true
        total = total + #content
        table.insert(files, { path = target, content = quarto.base64.encode(content) })
      end
    end
  end

  if total > LARGE_FILES_MB * 1024 * 1024 then
    warn(string.format("files add %.1f MB to the deck, which may make it slow to open", total / 1024 / 1024))
  end

  return files
end

local function setup(meta)
  if not quarto.doc.is_format("revealjs") then
    return nil
  end

  read_options(meta)

  quarto.doc.add_html_dependency({
    name = "stlite-popup",
    version = "0.1.0",
    scripts = {
      { path = "codemirror.js", afterBody = true },
      { path = "stlite-popup.js", afterBody = true }
    },
    stylesheets = { "stlite-popup.css" },
    -- Published beside codemirror.js, as the MIT licences of its packages ask
    resources = { "codemirror.LICENSE.txt" }
  })

  local config = {
    stliteVersion = options.stliteVersion,
    preload = options.preload,
    key = options.key,
    menu = options.menu,
    fontSize = options.fontSize,
    appZoom = options.appZoom
  }
  -- Left out when empty, as an empty Lua table would encode as {} not []
  if #options.requirements > 0 then
    config.requirements = options.requirements
  end
  local files = read_files(options.files)
  if #files > 0 then
    config.files = files
  end

  quarto.doc.include_text(
    "in-header",
    "<script>window.StlitePopupConfig = " .. script_json(config) .. ";</script>"
  )

  return nil
end

-- Outside revealjs the block is left as an ordinary Python code block
local function code_block(block)
  if not quarto.doc.is_format("revealjs") or not block.classes:includes("stlite-try") then
    return nil
  end

  snippet_count = snippet_count + 1

  local label = block.attributes["label"] or "Try it"

  -- Whether the window opens with the code showing. Left out, the window keeps
  -- whatever it had last time
  local open_code = block.attributes["open-code"]
  if open_code == "true" then
    open_code = true
  elseif open_code == "false" then
    open_code = false
  elseif open_code ~= nil then
    warn('open-code must be "true" or "false", ignoring "' .. open_code .. '"')
    open_code = nil
  end

  local html = string.format(
    '<div class="stlite-popup-try-wrap">'
      .. '<button type="button" class="stlite-popup-try" data-snippet="%d">%s</button>'
      .. '<script type="application/json" id="stlite-popup-snippet-%d">%s</script>'
      .. '</div>',
    snippet_count,
    escape_html(label),
    snippet_count,
    script_json({ code = block.text, title = block.attributes["title"], openCode = open_code })
  )
  local button = pandoc.RawBlock("html", html)

  if block.attributes["show-code"] ~= "true" then
    return button
  end

  local shown = block:clone()
  shown.classes = shown.classes:filter(function(class) return class ~= "stlite-try" end)
  shown.attributes["label"] = nil
  shown.attributes["title"] = nil
  shown.attributes["show-code"] = nil
  shown.attributes["open-code"] = nil

  return { shown, button }
end

-- A warm-up button. Its text is the label, or "Warm up Streamlit" if empty
local WARMUP_LABEL = "Warm up Streamlit"

local function warmup_button(content)
  local label = pandoc.utils.stringify(content)
  if label == "" then
    label = WARMUP_LABEL
  end
  label = escape_html(label)
  return string.format(
    '<button type="button" class="stlite-popup-warmup" data-label="%s">%s</button>',
    label,
    label
  )
end

local function warmup_span(span)
  if not span.classes:includes("stlite-warmup") then
    return nil
  end
  if not quarto.doc.is_format("revealjs") then
    return {}
  end
  return pandoc.RawInline("html", warmup_button(span.content))
end

local function warmup_div(div)
  if not div.classes:includes("stlite-warmup") then
    return nil
  end
  if not quarto.doc.is_format("revealjs") then
    return {}
  end
  return pandoc.RawBlock("html", '<div class="stlite-popup-warmup-wrap">' .. warmup_button(div.content) .. "</div>")
end

return {
  { Meta = setup },
  { CodeBlock = code_block, Span = warmup_span, Div = warmup_div }
}
