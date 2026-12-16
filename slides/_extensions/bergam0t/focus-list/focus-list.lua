-- Likely inspired by the conversation here: https://github.com/orgs/quarto-dev/discussions/4626

local dim_parents = false

-- A nested list has to sit outside its parent's fragment div, otherwise the
-- dimming inherits down the levels and compounds on every step
local function is_list(block)
  return block.t == "BulletList" or block.t == "OrderedList"
end

local function to_roman(n)
  local numerals = {
    { 1000, "m" }, { 900, "cm" }, { 500, "d" }, { 400, "cd" },
    { 100, "c" }, { 90, "xc" }, { 50, "l" }, { 40, "xl" },
    { 10, "x" }, { 9, "ix" }, { 5, "v" }, { 4, "iv" }, { 1, "i" }
  }
  local out = ""
  for _, pair in ipairs(numerals) do
    while n >= pair[1] do
      out = out .. pair[2]
      n = n - pair[1]
    end
  end
  return out
end

local function to_alpha(n)
  local out = ""
  while n > 0 do
    n = n - 1
    out = string.char(97 + n % 26) .. out
    n = n // 26
  end
  return out
end

-- The text of an ordered list item's marker, e.g. "3.", "b)" or "(iv)",
-- following the list's own start number, numbering style and delimiter
local function marker_for(list, index)
  local n = list.start + index - 1
  local style = list.style
  local label

  if style == "LowerAlpha" then
    label = to_alpha(n)
  elseif style == "UpperAlpha" then
    label = to_alpha(n):upper()
  elseif style == "LowerRoman" then
    label = to_roman(n)
  elseif style == "UpperRoman" then
    label = to_roman(n):upper()
  else
    label = tostring(n)
  end

  local delimiter = list.delimiter
  if delimiter == "OneParen" then
    return label .. ")"
  elseif delimiter == "TwoParens" then
    return "(" .. label .. ")"
  end
  return label .. "."
end

-- Wrap only the item's own content in the fragment, leaving any nested list as
-- a sibling of that div inside the <li>. An ordered list's item number goes on
-- the fragment as data-marker, so the number fades and dims with its text
local function focus_item(item, marker)
  local own = {}
  local rest = {}
  local seen_list = false

  for _, block in ipairs(item) do
    if is_list(block) then
      seen_list = true
    end

    if seen_list then
      table.insert(rest, block)
    else
      table.insert(own, block)
    end
  end

  local blocks = {}

  if #own > 0 then
    local attr = pandoc.Attr("", { "fragment" })
    if marker then
      attr.attributes["data-marker"] = marker
    end
    table.insert(blocks, pandoc.Div(own, attr))
  end

  for _, block in ipairs(rest) do
    table.insert(blocks, block)
  end

  return blocks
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

local function read_options(meta)
  local options = meta["focus-list"]

  if type(options) == "table" then
    dim_parents = is_true(options["dim-parents"])
  end
end

local function focus_list(el)
  if not el.classes:includes("focus-list") then
    return nil
  end

  quarto.doc.add_html_dependency({
    name = "focus-list-styles",
    version = "1.3.0",
    stylesheets = {"focus-list.css"}
  })

  if dim_parents and not el.classes:includes("dim-parents") then
    el.classes:insert("dim-parents")
  end

  -- The handlers are deliberately not recursive: a hoisted nested list stays a
  -- plain list in the item, so the walk still reaches it exactly once
  return pandoc.walk_block(el, {
    BulletList = function(list)
      for i, item in ipairs(list.content) do
        list.content[i] = focus_item(item)
      end
      return list
    end,
    OrderedList = function(list)
      for i, item in ipairs(list.content) do
        list.content[i] = focus_item(item, marker_for(list, i))
      end
      return list
    end
  })
end

-- Two passes so the document options are read before any list is rewritten
return {
  { Meta = read_options },
  { Div = focus_list }
}
