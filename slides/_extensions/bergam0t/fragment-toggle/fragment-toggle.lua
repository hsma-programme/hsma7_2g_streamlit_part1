-- fragment-toggle: turn every within-slide step (fragments) in a revealjs
-- presentation on or off with one key or a Tools menu item, so the same deck
-- works for teaching (step by step) and for revision (everything shown).
--
-- Usage:
--
--   filters:
--     - fragment-toggle
--
-- Options (all optional):
--
--   fragment-toggle:
--     key: "a"         # the key that toggles (a letter or digit)
--     remember: true   # keep the reader's choice between visits
--     menu: true       # add an item to the Tools menu
--
-- The work is done in the browser by fragment-toggle.js; this filter only adds
-- the script and passes the options to it.

local options = {
  key = "a",
  remember = true,
  menu = true
}

local function is_true(value)
  if value == nil then
    return false
  end

  if type(value) == "boolean" then
    return value
  end

  return pandoc.utils.stringify(value) == "true"
end

local function read_options(meta)
  local given = meta["fragment-toggle"]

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
      quarto.log.warning("fragment-toggle: key must be a single letter or digit, keeping '" .. options.key .. "'")
    end
  end

  if given["remember"] ~= nil then
    options.remember = is_true(given["remember"])
  end

  if given["menu"] ~= nil then
    options.menu = is_true(given["menu"])
  end
end

-- The key is always a single letter or digit, so it needs no escaping
local function to_json()
  return string.format(
    '{"key":"%s","remember":%s,"menu":%s}',
    options.key,
    tostring(options.remember),
    tostring(options.menu)
  )
end

local function fragment_toggle(meta)
  if not quarto.doc.is_format("revealjs") then
    return nil
  end

  read_options(meta)

  quarto.doc.add_html_dependency({
    name = "fragment-toggle",
    version = "0.1.0",
    scripts = { { path = "fragment-toggle.js", afterBody = true } },
    stylesheets = { "fragment-toggle.css" }
  })

  quarto.doc.include_text(
    "in-header",
    "<script>window.FragmentToggleConfig = " .. to_json() .. ";</script>"
  )

  return nil
end

return {
  { Meta = fragment_toggle }
}
