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

local stlite_sharing_url = "https://share.stlite.net/"

local config = {
  lazy = true,
  preload_ahead = 1,
  keep_behind = 0,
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

local function read_config(meta)
  local opts = meta["stlite"]
  if opts == nil then return end
  config.lazy = read_bool(opts["lazy"], "lazy", config.lazy)
  config.preload_ahead = read_count(opts["preload-ahead"], "preload-ahead", config.preload_ahead)
  config.keep_behind = read_count(opts["keep-behind"], "keep-behind", config.keep_behind)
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

      return pandoc.RawBlock("html", "<iframe " .. attrs .. " class=\"stlite\"></iframe>")
  end
end

-- Read the options first, then convert the code blocks.
return {
  { Meta = read_config },
  { CodeBlock = code_block },
}
