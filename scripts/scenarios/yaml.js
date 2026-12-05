// A strict reader for the small part of YAML that scenario files use, so the
// loader needs nothing beyond node's standard library, as the app does.
//
// What it reads:
//   - block mappings whose keys are plain words (letters, digits, _ and -)
//   - block sequences ("- item"), of scalars or of mappings
//   - literal block scalars ("|" keeps the final line break, "|-" drops it)
//   - plain, "double quoted" (JSON escapes) and 'single quoted' scalars;
//     a plain integer or decimal is a number, true and false are booleans,
//     null and ~ are null, and anything else plain is a string
//   - comments on their own line, and after a plain or quoted scalar
//
// Anything else (flow collections, anchors, tags, folded scalars, tabs in
// indentation, a plain scalar holding ": ", a repeated key) is refused with
// its line number, never guessed at, so a file this reads means the same to
// any YAML parser.

export class YamlError extends Error {
  constructor(line, message) {
    super(`line ${line}: ${message}`)
    this.name = 'YamlError'
    this.line = line
  }
}

const KEY = /^([A-Za-z_][A-Za-z0-9_-]*):(?= |$)/
const BLOCK = /^\|(-?)\s*(?:#.*)?$/

function isBlank(line) {
  return /^\s*(?:#.*)?$/.test(line)
}

function indentOf(line, number) {
  const spaces = /^ */.exec(line)[0].length
  if (line[spaces] === '\t') throw new YamlError(number, 'a tab in the indentation; indent with spaces')
  return spaces
}

function isItem(body) {
  return body === '-' || body.startsWith('- ')
}

function scalar(text, number) {
  const double = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(text)
  if (double) {
    try {
      return JSON.parse(`"${double[1]}"`)
    } catch {
      throw new YamlError(number, 'a double-quoted string with an escape this reader does not know')
    }
  }
  const single = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(text)
  if (single) return single[1].replaceAll("''", "'")
  if (/^["']/.test(text)) throw new YamlError(number, 'a quoted string that is not closed on its line')
  if (/^[[\]{}&*!%@`|>]/.test(text)) throw new YamlError(number, `"${text[0]}" starts something outside the YAML this reader takes`)
  const plain = text.replace(/\s+#.*$/, '').trim()
  if (/: |:$/.test(plain)) throw new YamlError(number, 'a plain value holding ": "; quote it or use a "|" block')
  if (/^-?(?:0|[1-9]\d*)$/.test(plain)) return Number(plain)
  if (/^-?(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(plain)) return Number(plain)
  if (plain === 'true' || plain === 'false') return plain === 'true'
  if (plain === 'null' || plain === '~') return null
  return plain
}

class Reader {
  constructor(text) {
    this.lines = String(text).replace(/\r\n?/g, '\n').split('\n')
    this.at = 0
  }

  get number() {
    return this.at + 1
  }

  skipBlank() {
    while (this.at < this.lines.length && isBlank(this.lines[this.at])) this.at++
  }

  done() {
    this.skipBlank()
    return this.at >= this.lines.length
  }

  node(indent) {
    return isItem(this.lines[this.at].slice(indent)) ? this.sequence(indent) : this.mapping(indent)
  }

  /** What follows "key:" or "- " with nothing after it: a nested block, or null. */
  nested(indent, { sameIndentList }) {
    if (this.done()) return null
    const line = this.lines[this.at]
    const next = indentOf(line, this.number)
    if (next > indent) return this.node(next)
    if (sameIndentList && next === indent && isItem(line.slice(indent))) return this.sequence(indent)
    return null
  }

  literal(parentIndent, chomp) {
    const body = []
    let blockIndent
    while (this.at < this.lines.length) {
      const line = this.lines[this.at]
      if (line.trim() === '') {
        body.push('')
        this.at++
        continue
      }
      const spaces = indentOf(line, this.number)
      if (blockIndent === undefined) {
        if (spaces <= parentIndent) break
        blockIndent = spaces
      }
      if (spaces < blockIndent) break
      body.push(line.slice(blockIndent))
      this.at++
    }
    while (body.length > 0 && body.at(-1) === '') body.pop()
    const text = body.join('\n')
    return chomp === '-' || text === '' ? text : `${text}\n`
  }

  /** A value written after "key:" or "- " on the same line. */
  inline(text, indent) {
    const block = BLOCK.exec(text)
    if (block) {
      this.at++
      return this.literal(indent, block[1])
    }
    const value = scalar(text, this.number)
    this.at++
    return value
  }

  mapping(indent) {
    const out = {}
    while (!this.done()) {
      const line = this.lines[this.at]
      const spaces = indentOf(line, this.number)
      if (spaces < indent) break
      if (spaces > indent) throw new YamlError(this.number, 'indented deeper than the key above it')
      const body = line.slice(indent)
      if (isItem(body)) break
      const key = KEY.exec(body)
      if (!key) throw new YamlError(this.number, 'expected "key: value" (keys are plain words)')
      if (Object.hasOwn(out, key[1])) throw new YamlError(this.number, `the key "${key[1]}" appears twice`)
      const rest = body.slice(key[0].length).trim()
      if (rest === '' || rest.startsWith('#')) {
        this.at++
        out[key[1]] = this.nested(indent, { sameIndentList: true })
      } else {
        out[key[1]] = this.inline(rest, indent)
      }
    }
    return out
  }

  sequence(indent) {
    const out = []
    while (!this.done()) {
      const line = this.lines[this.at]
      const spaces = indentOf(line, this.number)
      if (spaces < indent) break
      if (spaces > indent) throw new YamlError(this.number, 'indented deeper than the list item above it')
      const body = line.slice(indent)
      if (!isItem(body)) break
      const rest = body.slice(1)
      const content = rest.trimStart()
      const contentIndent = indent + 1 + (rest.length - content.length)
      if (content === '' || content.startsWith('#')) {
        this.at++
        const value = this.nested(indent, { sameIndentList: false })
        if (value === null) throw new YamlError(this.number - 1, 'an empty list item')
        out.push(value)
      } else if (isItem(content)) {
        throw new YamlError(this.number, 'a list opened on the line of another list item; put it on its own lines')
      } else if (KEY.test(content)) {
        // "- key: value" opens a mapping whose keys sit where this key does.
        this.lines[this.at] = `${' '.repeat(contentIndent)}${content}`
        out.push(this.mapping(contentIndent))
      } else {
        out.push(this.inline(content, indent))
      }
    }
    return out
  }
}

/** Parse a scenario file's text. Throws YamlError, naming the line, on anything outside the subset. */
export function parseYaml(text) {
  const reader = new Reader(text)
  if (reader.done()) return null
  const first = reader.lines[reader.at]
  if (indentOf(first, reader.number) !== 0) throw new YamlError(reader.number, 'the document must start at the left margin')
  if (/^---\s*$/.test(first)) throw new YamlError(reader.number, 'a document marker; a scenario file is one document, written without "---"')
  const value = reader.node(0)
  if (!reader.done()) throw new YamlError(reader.number, 'unexpected indentation or content after the document')
  return value
}
