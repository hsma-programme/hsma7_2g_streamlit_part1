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

local defaults = {
  autoplay = false,
  emphasis = true,
  speed = 35,
  pause = 1500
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

local function code_typewriter(el)
  if not el.classes:includes("code-typewriter") then
    return nil
  end

  local versions = {}
  for _, block in ipairs(el.content) do
    if block.t == "CodeBlock" then
      table.insert(versions, block)
    end
  end

  if #versions == 0 then
    return nil
  end

  -- Outside revealjs there is nothing to animate with: show the final version
  if not quarto.doc.is_format("revealjs") then
    return versions[#versions]
  end

  if #versions < 2 then
    quarto.log.warning("code-typewriter: a block needs at least two code blocks to animate")
  end

  quarto.doc.add_html_dependency({
    name = "code-typewriter",
    version = "0.1.0",
    scripts = { { path = "code-typewriter.js", afterBody = true } },
    stylesheets = { "code-typewriter.css" }
  })

  local autoplay = bool_option(el, "autoplay")
  local emphasis = bool_option(el, "emphasis")
  local speed = number_option(el, "speed")
  local pause = number_option(el, "pause")
  local fragment_index = tonumber(el.attributes["fragment-index"] or "")
  el.attributes["fragment-index"] = nil

  local content = {}

  for i, block in ipairs(versions) do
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

  el.content = content
  el.attributes["data-ct-autoplay"] = tostring(autoplay)
  el.attributes["data-ct-emphasis"] = tostring(emphasis)
  el.attributes["data-ct-speed"] = tostring(speed)
  el.attributes["data-ct-pause"] = tostring(pause)

  return el
end

-- Two passes so the document options are read before any block is rewritten
return {
  { Meta = read_options },
  { Div = code_typewriter }
}
