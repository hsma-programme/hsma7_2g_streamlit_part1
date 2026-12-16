-- pyodide-popup: a Python window you can bring up over a revealjs presentation,
-- demonstrate something in, and dismiss again.
--
-- Usage:
--
--   filters:
--     - pyodide-popup
--
-- Options (all optional):
--
--   pyodide-popup:
--     key: "y"               # opens and closes the scratchpad (letter or digit)
--     menu: true             # add an item to the Tools menu
--     button: true           # small teacher button in the bottom-left corner
--     preload: false         # false: load Python on first open. idle: warm up early
--     packages: [numpy]      # installed when Python starts
--     files: [data.csv]      # copied to where the Python code can read them
--     font-size: 20          # px
--     pyodide-version: "314.0.8"
--     try-all: false         # true: a "Try it" button on every Python code block
--
-- A "Try it" button on a slide, which opens the window with that code in it:
--
--   ```{.python .pyodide-try label="Try it" show-code="true" autorun="true"}
--   print("hello")
--   ```
--
-- popup-class="name", on the block or a div around it, puts that class on the
-- window while this button has it open, so that CSS can style it.
--
-- Buttons with the same group="name" share their variables. A setup block is
-- not shown, and runs before the first run of each button (with a group, only of
-- the buttons in that group):
--
--   ```{.python .pyodide-setup group="name"}
--   import pandas as pd
--   ```
--
-- The work is done in the browser by pyodide-popup.js; this filter only adds
-- the script, passes the options to it, turns "Try it" blocks into buttons and
-- collects the setup blocks. The `try-all` buttons are added by the script, as
-- only the finished page shows where each code block ended up.

local options = {
  key = "y",
  menu = true,
  button = true,
  preload = false,
  packages = {},
  files = {},
  fontSize = 20,
  pyodideVersion = "314.0.8",
  tryAll = false
}

local snippet_count = 0
local setup_blocks = {}
local button_groups = {}

-- The group shared by the buttons which `try-all` adds
local TRY_ALL_GROUP = "try-all"

-- The files are written into the HTML, so warn when they add a lot to it
local LARGE_FILES_MB = 5

local function warn(message)
  quarto.log.warning("pyodide-popup: " .. message)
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

local function read_options(meta)
  local given = meta["pyodide-popup"]

  if type(given) ~= "table" then
    return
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

  if given["button"] ~= nil then
    options.button = is_true(given["button"])
  end

  if given["try-all"] ~= nil then
    options.tryAll = is_true(given["try-all"])
  end

  if given["preload"] ~= nil then
    local value = given["preload"]
    if type(value) ~= "boolean" then
      value = pandoc.utils.stringify(value)
    end
    options.preload = value == true or value == "true" or value == "idle"
  end

  if given["packages"] ~= nil then
    options.packages = {}
    for _, item in ipairs(as_list(given["packages"])) do
      table.insert(options.packages, pandoc.utils.stringify(item))
    end
  end

  if given["files"] ~= nil then
    options.files = {}
    for _, item in ipairs(as_list(given["files"])) do
      table.insert(options.files, as_typed(item))
    end
  end

  if given["font-size"] ~= nil then
    local size = tonumber((pandoc.utils.stringify(given["font-size"]):gsub("px$", "")))
    if size then
      options.fontSize = size
    else
      warn("font-size must be a number of pixels, keeping " .. options.fontSize)
    end
  end

  if given["pyodide-version"] ~= nil then
    local version = pandoc.utils.stringify(given["pyodide-version"])
    if version:match("^[%w%.%-]+$") then
      options.pyodideVersion = version
    else
      warn("pyodide-version looks wrong, keeping " .. options.pyodideVersion)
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
local function read_files(names)
  local folder = pandoc.path.directory(quarto.doc.input_file)
  local files = {}
  local total = 0

  for _, name in ipairs(names) do
    local path = name:gsub("\\", "/"):gsub("^%./", "")
    if path:match("^/") or path:match("^%a:") then
      warn("files must be given relative to the deck, leaving out " .. name)
    else
      local handle = io.open(pandoc.path.join({ folder, path }), "rb")
      local content = handle and handle:read("a")
      if handle then
        handle:close()
      end

      if content then
        total = total + #content
        table.insert(files, { path = path, content = quarto.base64.encode(content) })
      else
        warn("could not read the file " .. name)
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
  if options.tryAll then
    button_groups[TRY_ALL_GROUP] = true
  end

  quarto.doc.add_html_dependency({
    name = "pyodide-popup",
    version = "0.3.0",
    scripts = {
      { path = "codemirror.js", afterBody = true },
      { path = "pyodide-popup.js", afterBody = true }
    },
    stylesheets = { "pyodide-popup.css" },
    -- Published beside codemirror.js, as the MIT licences of its packages ask
    resources = { "codemirror.LICENSE.txt" }
  })

  local config = {
    key = options.key,
    menu = options.menu,
    button = options.button,
    preload = options.preload,
    fontSize = options.fontSize,
    pyodideVersion = options.pyodideVersion,
    tryAll = options.tryAll
  }
  -- Left out when empty, as an empty Lua table would encode as {} not []
  if #options.packages > 0 then
    config.packages = options.packages
  end
  local files = read_files(options.files)
  if #files > 0 then
    config.files = files
  end

  quarto.doc.include_text(
    "in-header",
    "<script>window.PyodidePopupConfig = " .. script_json(config) .. ";</script>"
  )

  return nil
end

-- Outside revealjs both kinds are left as ordinary Python code blocks
local function code_block(block)
  if not quarto.doc.is_format("revealjs") then
    return nil
  end

  local group = block.attributes["group"]

  if block.classes:includes("pyodide-setup") then
    table.insert(setup_blocks, { code = block.text, group = group })
    return {}
  end

  if not block.classes:includes("pyodide-try") then
    return nil
  end

  if group then
    button_groups[group] = true
  end

  snippet_count = snippet_count + 1

  local label = block.attributes["label"] or "Try it"
  -- Classes for the window this button opens, to style it with
  local style = block.attributes["popup-class"]
  local style_attribute = style and string.format(' data-popup-class="%s"', escape_html(style)) or ""
  local html = string.format(
    '<div class="pyodide-popup-try-wrap">'
      .. '<button type="button" class="pyodide-popup-try" data-snippet="%d"%s>%s</button>'
      .. '<script type="application/json" id="pyodide-popup-snippet-%d">%s</script>'
      .. '</div>',
    snippet_count,
    style_attribute,
    escape_html(label),
    snippet_count,
    script_json({ code = block.text, group = group, autorun = block.attributes["autorun"] == "true" })
  )
  local button = pandoc.RawBlock("html", html)

  if block.attributes["show-code"] ~= "true" then
    return button
  end

  local shown = block:clone()
  shown.classes = shown.classes:filter(function(class) return class ~= "pyodide-try" end)
  shown.attributes["label"] = nil
  shown.attributes["show-code"] = nil
  shown.attributes["autorun"] = nil
  shown.attributes["group"] = nil
  shown.attributes["popup-class"] = nil
  -- It has its button already
  shown.classes:insert("no-pyodide-try")

  return { shown, button }
end

-- Passed to the script in the header: anything added to the body, ahead of the
-- first heading, would make an empty slide
local function add_setup_blocks()
  if #setup_blocks == 0 then
    return nil
  end

  for _, block in ipairs(setup_blocks) do
    if block.group and not button_groups[block.group] then
      warn('no button has group="' .. block.group .. '", so its setup code never runs')
    end
  end

  quarto.doc.include_text(
    "in-header",
    "<script>window.PyodidePopupSetup = " .. script_json(setup_blocks) .. ";</script>"
  )

  return nil
end

return {
  { Meta = setup },
  { CodeBlock = code_block },
  { Pandoc = add_setup_blocks }
}
