-- Embed stlite (Streamlit in the browser) apps from `{stlite-python}` code blocks.
--
-- Each block becomes an iframe pointing at share.stlite.net. The URL is written
-- to `data-stlite-src`; stlite.js decides when to set `src`, so that in
-- reveal.js decks only the apps near the current slide are running.
--
-- Options (document front matter or _quarto.yml):
--
--   stlite:
--     lazy: true          # false = load every app on page load (upstream behaviour)
--     preload-ahead: 1    # start an app this many slides before reaching it
--     keep-behind: 0      # keep an app running this many slides after leaving it
--     max-height: 450px   # cap each app's height; taller apps scroll inside it
--
-- `max-height` can also be set on one block, overriding the document value:
--
--   ```{.stlite-python max-height="350px"}
--
-- It takes a number (pixels) or a CSS length such as `450px` or `60vh`, but
-- not a percentage. `none` on a block removes the document's cap for it.

local stlite_sharing_url = "https://share.stlite.net/"

local config = {
  lazy = true,
  preload_ahead = 1,
  keep_behind = 0,
  max_height = nil,
}

local function warn(msg)
  if quarto and quarto.log and quarto.log.warning then
    quarto.log.warning("[stlite] " .. msg)
  else
    io.stderr:write("[stlite] WARNING: " .. msg .. "\n")
  end
end

local function read_bool(value, name, default)
  if value == nil then return default end
  if type(value) == "boolean" then return value end
  local s = pandoc.utils.stringify(value):lower()
  if s == "true" or s == "yes" then return true end
  if s == "false" or s == "no" then return false end
  warn("option '" .. name .. "' should be true or false; using " .. tostring(default))
  return default
end

local function read_count(value, name, default)
  if value == nil then return default end
  local n = tonumber(pandoc.utils.stringify(value))
  if n == nil or n < 0 or n ~= math.floor(n) then
    warn("option '" .. name .. "' should be a whole number >= 0; using " .. default)
    return default
  end
  return math.floor(n)
end

-- CSS length units accepted for max-height. Percentages are left out on
-- purpose: a percentage max-height is resolved against the height of the
-- iframe's container, which is usually unset, so it would have no effect.
local css_length_units = {
  px = true, em = true, rem = true, ex = true, ch = true,
  vh = true, vw = true, vmin = true, vmax = true,
  svh = true, lvh = true, dvh = true,
  cm = true, mm = true, ["in"] = true, pt = true, pc = true,
}

-- Read a max-height value. Returns the value as a string (a number of pixels
-- or a CSS length), "none" for an explicit "no cap", or nil if it is unset or
-- not understood. `fallback` says what is used instead, for the warning.
local function read_length(value, name, fallback)
  if value == nil then return nil end
  local s = pandoc.utils.stringify(value):gsub("^%s+", ""):gsub("%s+$", "")
  if s == "" then return nil end
  if s:lower() == "none" then return "none" end
  local num, unit = s:match("^(%d+%.?%d*)(%a*)$")
  if num and num:sub(-1) ~= "." and tonumber(num) > 0
      and (unit == "" or css_length_units[unit:lower()]) then
    return s
  end
  warn("option '" .. name .. "' should be a positive number of pixels or a CSS length"
    .. " such as 450px or 60vh (percentages don't work here; try vh)."
    .. " Ignoring '" .. s .. "' and using " .. fallback)
  return nil
end

local function read_config(meta)
  local opts = meta["stlite"]
  if opts == nil then return end
  config.lazy = read_bool(opts["lazy"], "lazy", config.lazy)
  config.preload_ahead = read_count(opts["preload-ahead"], "preload-ahead", config.preload_ahead)
  config.keep_behind = read_count(opts["keep-behind"], "keep-behind", config.keep_behind)
  local max_height = read_length(opts["max-height"], "max-height", "no cap")
  if max_height ~= "none" then config.max_height = max_height end
end

local function code_block(el)
  if el.attr and el.attr.classes:find_if(function (c) return string.match(c, "{?stlite%-python}?") end) then
      local encoded_code = pandoc.pipe("python", {"-c", "import sys; import urllib.parse; print(urllib.parse.quote(sys.stdin.read()))"}, el.text)
      -- Drop the newline print() adds, so it doesn't end up inside the URL.
      encoded_code = encoded_code:gsub("%s+$", "")

      local src = stlite_sharing_url .. "?embed=true" .. "#code=" .. encoded_code

      quarto.doc.add_html_dependency(
        {
          name = "stlite",
          stylesheets = {"style.css"},
          scripts = {"iframeResizer.min.js", "stlite.js"},
        }
      )

      local attrs = "data-stlite-src=\"" .. src .. "\""
      if config.lazy then
        attrs = attrs
          .. " data-stlite-preload-ahead=\"" .. config.preload_ahead .. "\""
          .. " data-stlite-keep-behind=\"" .. config.keep_behind .. "\""
      else
        attrs = "src=\"" .. src .. "\" " .. attrs .. " data-stlite-lazy=\"false\""
      end

      -- A block's own max-height replaces the document's; "none" removes the
      -- cap for this block. A value that can't be read keeps the document's.
      local max_height = config.max_height
      local block_max_height = el.attr.attributes["max-height"]
      if block_max_height ~= nil then
        local fallback = config.max_height
          and ("the document's max-height (" .. config.max_height .. ")")
          or "no cap"
        local value = read_length(block_max_height, "max-height", fallback)
        if value == "none" then
          max_height = nil
        elseif value ~= nil then
          max_height = value
        end
      end
      if max_height ~= nil then
        attrs = attrs .. " data-stlite-max-height=\"" .. max_height .. "\""
      end

      return pandoc.RawBlock("html", "<iframe " .. attrs .. " class=\"stlite\"></iframe>")
  end
end

-- Read the options first, then convert the code blocks.
return {
  { Meta = read_config },
  { CodeBlock = code_block },
}
