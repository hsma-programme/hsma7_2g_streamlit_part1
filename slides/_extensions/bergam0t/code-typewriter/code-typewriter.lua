-- code-typewriter: animate the changes between successive versions of a code
-- block in a revealjs presentation, typing (or deleting) the differences.
--
-- Usage:
--
--   ::: {.code-typewriter}
--   ```{.python}
--   version one
--   ```
--
--   ```{.python}
--   version two
--   ```
--   :::
--
-- Every code block in the div is highlighted by Quarto as usual. The first is
-- shown, the rest are hidden and read by code-typewriter.js, which animates
-- from one version to the next on each fragment step (or automatically, with
-- autoplay="true").
--
-- Markdown written after a code block is the caption of that version. The
-- caption follows the version being typed; with steps off, in print and in
-- other formats, every caption is listed under the final code.

local defaults = {
  autoplay = false,
  emphasis = true,
  ["emphasis-lasts"] = "step",
  speed = 35,
  pause = 1500,
  ["typed-bold"] = false,
  ["typed-color"] = "",
  ["typed-highlight"] = "",
  ["typed-css"] = "",
  ["typed-scope"] = "chars",
  ["typed-lasts"] = "step",
  ["fit-width"] = false,
  ["fit-align"] = "left"
}

local string_options = { "emphasis-lasts", "typed-color", "typed-highlight", "typed-css", "typed-scope", "typed-lasts", "fit-align" }

local default_highlight = "rgba(255, 213, 0, 0.35)"

local function is_true(value)
  if value == nil then
    return false
  end

  if type(value) == "boolean" then
    return value
  end

  return pandoc.utils.stringify(value) == "true"
end

local function to_number(value, fallback)
  if value == nil then
    return fallback
  end

  local n = tonumber(pandoc.utils.stringify(value))
  if n == nil then
    return fallback
  end

  return n
end

local function read_options(meta)
  local options = meta["code-typewriter"]

  if type(options) ~= "table" then
    return nil
  end

  if options["autoplay"] ~= nil then
    defaults.autoplay = is_true(options["autoplay"])
  end

  if options["emphasis"] ~= nil then
    defaults.emphasis = is_true(options["emphasis"])
  end

  if options["typed-bold"] ~= nil then
    defaults["typed-bold"] = is_true(options["typed-bold"])
  end

  if options["fit-width"] ~= nil then
    defaults["fit-width"] = is_true(options["fit-width"])
  end

  for _, name in ipairs(string_options) do
    if options[name] ~= nil then
      defaults[name] = pandoc.utils.stringify(options[name])
    end
  end

  defaults.speed = to_number(options["speed"], defaults.speed)
  defaults.pause = to_number(options["pause"], defaults.pause)

  return nil
end

-- A per-block attribute wins over the document default
local function bool_option(el, name)
  local value = el.attributes[name]
  el.attributes[name] = nil

  if value == nil then
    return defaults[name]
  end

  return value == "true"
end

local function number_option(el, name)
  local value = el.attributes[name]
  el.attributes[name] = nil

  return to_number(value, defaults[name])
end

local function string_option(el, name)
  local value = el.attributes[name]
  el.attributes[name] = nil

  if value == nil then
    return defaults[name]
  end

  return value
end

-- "", "none" and "false" switch a style off, so a block can clear a default
local function is_off(value)
  value = (value or ""):match("^%s*(.-)%s*$")
  return value == "" or value == "none" or value == "false"
end

-- The CSS for the typed code, from the core options and then the custom CSS
local function typed_style(bold, color, highlight, css)
  local declarations = {}

  if bold then
    table.insert(declarations, "font-weight: bold")
  end

  if not is_off(color) then
    table.insert(declarations, "color: " .. color)
  end

  if not is_off(highlight) then
    if highlight == "true" then
      highlight = default_highlight
    end
    table.insert(declarations, "background-color: " .. highlight)
  end

  if not is_off(css) then
    table.insert(declarations, (css:gsub("[%s;]+$", "")))
  end

  return table.concat(declarations, "; ")
end

local function typed_scope(value)
  if value == "chars" or value == "line" then
    return value
  end

  quarto.log.warning("code-typewriter: typed-scope should be 'chars' or 'line', not '" .. value .. "'")
  return "chars"
end

-- typed-lasts and emphasis-lasts: how long the typed style or the emphasis stays
local function lasts_option(name, value)
  if value == "step" or value == "typing" or value == "always" then
    return value
  end

  local ms = tonumber(value)
  if ms ~= nil and ms >= 0 then
    return tostring(ms)
  end

  quarto.log.warning("code-typewriter: " .. name .. " should be 'step', 'typing', 'always' or a number of milliseconds, not '" .. value .. "'")
  return "step"
end

local function fit_align(value)
  if value == "left" or value == "center" then
    return value
  end

  if value == "centre" then
    return "center"
  end

  quarto.log.warning("code-typewriter: fit-align should be 'left' or 'center', not '" .. value .. "'")
  return "left"
end

-- An HTML comment isn't part of a caption
local function is_comment(block)
  return block.t == "RawBlock" and block.format == "html" and block.text:match("^%s*<!%-%-.-%-%->%s*$") ~= nil
end

-- Pair each code block with the blocks that follow it, its caption
local function read_versions(el)
  local versions = {}
  local stray = false

  for _, block in ipairs(el.content) do
    if block.t == "CodeBlock" then
      table.insert(versions, { block = block, caption = {} })
    elseif not is_comment(block) then
      if #versions == 0 then
        stray = true
      else
        table.insert(versions[#versions].caption, block)
      end
    end
  end

  if stray and #versions > 0 then
    quarto.log.warning("code-typewriter: content before the first code block is ignored")
  end

  return versions
end

local function captions_of(versions)
  local captions = {}
  for _, version in ipairs(versions) do
    if #version.caption > 0 then
      table.insert(captions, version.caption)
    end
  end

  return captions
end

local function code_typewriter(el)
  if not el.classes:includes("code-typewriter") then
    return nil
  end

  local versions = read_versions(el)

  if #versions == 0 then
    return nil
  end

  local captions = captions_of(versions)

  -- Outside revealjs there is nothing to animate with: show the final version,
  -- then every caption
  if not quarto.doc.is_format("revealjs") then
    local blocks = pandoc.Blocks({ versions[#versions].block })

    if #captions == 1 then
      blocks:extend(captions[1])
    elseif #captions > 1 then
      blocks:insert(pandoc.OrderedList(captions))
    end

    return blocks
  end

  if #versions < 2 then
    quarto.log.warning("code-typewriter: a block needs at least two code blocks to animate")
  end

  quarto.doc.add_html_dependency({
    name = "code-typewriter",
    version = "0.7.0",
    scripts = { { path = "code-typewriter.js", afterBody = true } },
    stylesheets = { "code-typewriter.css" }
  })

  local autoplay = bool_option(el, "autoplay")
  local emphasis = bool_option(el, "emphasis")
  local emphasis_lasts = lasts_option("emphasis-lasts", string_option(el, "emphasis-lasts"))
  local speed = number_option(el, "speed")
  local pause = number_option(el, "pause")
  local style = typed_style(
    bool_option(el, "typed-bold"),
    string_option(el, "typed-color"),
    string_option(el, "typed-highlight"),
    string_option(el, "typed-css")
  )
  local scope = typed_scope(string_option(el, "typed-scope"))
  local lasts = lasts_option("typed-lasts", string_option(el, "typed-lasts"))
  local fit = bool_option(el, "fit-width")
  local align = fit_align(string_option(el, "fit-align"))
  local fragment_index = tonumber(el.attributes["fragment-index"] or "")
  el.attributes["fragment-index"] = nil

  local content = {}

  for i, version in ipairs(versions) do
    local block = version.block

    -- Quarto's line-highlight plugin would rewrite these blocks; emphasis
    -- does that job here instead
    block.attributes["code-line-numbers"] = nil

    local classes = { "ct-version" }
    if i > 1 then
      table.insert(classes, "ct-hidden")
    end

    table.insert(content, pandoc.Div({ block }, pandoc.Attr("", classes)))
  end

  -- One empty fragment per step, so Reveal handles step order, going back,
  -- and the fragment index in the URL
  if not autoplay then
    for i = 1, #versions - 1 do
      local attributes = { ["data-ct-step"] = tostring(i) }

      if fragment_index ~= nil then
        attributes["data-fragment-index"] = tostring(fragment_index + i - 1)
      end

      table.insert(content, pandoc.Div({}, pandoc.Attr("", { "fragment", "ct-step" }, attributes)))
    end
  end

  -- One caption per version, empty ones included, so their positions match the
  -- version numbers the script uses
  if #captions > 0 then
    local boxes = {}

    for i, version in ipairs(versions) do
      local classes = { "ct-caption" }
      if #version.caption == 0 then
        table.insert(classes, "ct-empty")
      end

      local attributes = { ["data-ct-version"] = tostring(i - 1) }
      table.insert(boxes, pandoc.Div(version.caption, pandoc.Attr("", classes, attributes)))
    end

    local classes = { "ct-captions" }
    if #captions == 1 then
      table.insert(classes, "ct-single")
    end

    table.insert(content, pandoc.Div(boxes, pandoc.Attr("", classes)))
  end

  el.content = content
  el.attributes["data-ct-autoplay"] = tostring(autoplay)
  el.attributes["data-ct-emphasis"] = tostring(emphasis)
  el.attributes["data-ct-emphasis-lasts"] = emphasis_lasts
  el.attributes["data-ct-speed"] = tostring(speed)
  el.attributes["data-ct-pause"] = tostring(pause)
  el.attributes["data-ct-typed-style"] = style
  el.attributes["data-ct-typed-scope"] = scope
  el.attributes["data-ct-typed-lasts"] = lasts
  el.attributes["data-ct-fit"] = tostring(fit)
  el.attributes["data-ct-align"] = align

  return el
end

-- Two passes so the document options are read before any block is rewritten
return {
  { Meta = read_options },
  { Div = code_typewriter }
}
