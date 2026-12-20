const BUILTIN_NAMES = new Set([
  "self", "other", "global", "all", "noone", "true", "false", "undefined",
  "argument", "argument0", "argument1", "argument2", "argument3",
  "argument4", "argument5", "argument6", "argument7", "argument8",
  "argument9", "argument10", "argument11", "argument12", "argument13",
  "argument14", "argument15", "x", "y", "xprevious", "yprevious",
  "speed", "direction", "image_index", "image_speed", "visible", "depth",
  "alarm", "path_index", "object_index", "id", "persistent",
  "room", "room_width", "room_height", "fps", "fps_real",
  "delta_time", "current_time", "event_number", "event_type"
]);

const GML_KEYWORDS = new Set([
  "var", "if", "else", "switch", "case", "default", "for", "while",
  "do", "repeat", "with", "until", "break", "continue", "exit",
  "return", "then", "begin", "end", "function", "constructor",
  "static", "enum", "try", "catch", "throw", "finally", "new",
  "delete", "in", "of", "not", "and", "or", "xor"
]);

function hashCode(text) {
  let hash = 2166136261;
  const value = String(text || "");
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a:${(hash >>> 0).toString(16)}`;
}

function stripStringsAndComments(code) {
  const source = String(code || "");
  let output = "";
  let blockComment = false;
  let stringQuote = "";
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        output += "  ";
        index += 1;
      } else if (char === "\n" || char === "\r") {
        output += char;
      } else {
        output += " ";
      }
      continue;
    }
    if (stringQuote) {
      if (escaped) {
        escaped = false;
        output += " ";
      } else if (char === "\\") {
        escaped = true;
        output += " ";
      } else if (char === stringQuote) {
        stringQuote = "";
        output += " ";
      } else if (char === "\n" || char === "\r") {
        output += char;
      } else {
        output += " ";
      }
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      output += "  ";
      index += 1;
    } else if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n" && source[index] !== "\r") {
        output += " ";
        index += 1;
      }
      if (index < source.length) output += source[index];
    } else if (char === "\"" || char === "'") {
      stringQuote = char;
      output += " ";
    } else {
      output += char;
    }
  }
  return output;
}

function identifierSet(text) {
  const names = new Set();
  for (const match of String(text || "").matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)) {
    names.add(match[0]);
  }
  return names;
}

// Keep the public symbol shape intact. Source identity avoids hashing every
// unchanged moment and also disambiguates collisions in the legacy code hash.
const symbolSources = new WeakMap();

export function extractMomentSymbols(code, cache, moment) {
  const source = String(code || "");
  if (cache instanceof Map && moment !== undefined) {
    const key = Number(moment);
    const cached = cache.get(key);
    if (cached && symbolSources.get(cached) === source) return cached;
  }

  const cleaned = stripStringsAndComments(source);
  const lines = cleaned.split(/\r\n|\r|\n/);
  const defines = [];
  const reads = [];
  const definesSeen = new Set();
  const readsSeen = new Set();
  const localVariables = new Set();

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lineNumber = lineIndex + 1;
    let line = lines[lineIndex];

    for (const match of line.matchAll(/\bvar\s+([^;]+)(?:;|$)/gi)) {
      for (const declaration of String(match[1] || "").split(",")) {
        const nameMatch = declaration.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)/);
        if (nameMatch) localVariables.add(nameMatch[1]);
      }
      line = line.slice(0, match.index) + " ".repeat(match[0].length) + line.slice(match.index + match[0].length);
    }

    for (const match of line.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*(\+\+|--)/g)) {
      const name = match[1];
      if (!localVariables.has(name) && !BUILTIN_NAMES.has(name) && !definesSeen.has(name) && !readsSeen.has(name)) {
        readsSeen.add(name);
        reads.push({ name, line: lineNumber });
      }
    }

    for (const match of line.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*(\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<=|>>=)\s*/g)) {
      const name = match[1];
      if (!localVariables.has(name) && !BUILTIN_NAMES.has(name) && !definesSeen.has(name) && !readsSeen.has(name)) {
        readsSeen.add(name);
        reads.push({ name, line: lineNumber });
      }
    }

    for (const match of line.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=|>)(.*)$/g)) {
      const leftName = match[1];
      const rightHandSide = match[2] || "";
      for (const rightName of identifierSet(rightHandSide)) {
        if (localVariables.has(rightName) || BUILTIN_NAMES.has(rightName)
          || GML_KEYWORDS.has(rightName) || definesSeen.has(rightName) || readsSeen.has(rightName)) continue;
        if (new RegExp(`\\b${rightName}\\s*\\(`).test(rightHandSide)) continue;
        readsSeen.add(rightName);
        reads.push({ name: rightName, line: lineNumber });
      }
    }

    for (const match of line.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=|>)/g)) {
      const name = match[1];
      if (localVariables.has(name) || BUILTIN_NAMES.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      if (!definesSeen.has(name)) {
        definesSeen.add(name);
        defines.push({ name, line: lineNumber });
      }
    }

    const identifiers = identifierSet(line);
    for (const name of identifiers) {
      if (localVariables.has(name) || BUILTIN_NAMES.has(name) || GML_KEYWORDS.has(name)
        || definesSeen.has(name) || readsSeen.has(name)) continue;
      const leftOfAssignment = new RegExp(`\\b${name}\\s*(?:=|\\+=|-=|\\*=|\\/=|%=|&=|\\|=|\\^=|<<=|>>=)`).test(line);
      if (leftOfAssignment) continue;
      const functionCall = new RegExp(`\\b${name}\\s*\\(`).test(line);
      if (functionCall) continue;
      readsSeen.add(name);
      reads.push({ name, line: lineNumber });
    }
  }

  const result = { codeHash: hashCode(source), defines, reads };
  symbolSources.set(result, source);
  if (cache instanceof Map && moment !== undefined) cache.set(Number(moment), result);
  return result;
}

export function createTimelineSymbolCache() {
  return new Map();
}

export function analyzeTimelineOrder(moments, cache = null) {
  const normalized = (Array.isArray(moments) ? moments : [])
    .map((entry) => ({
      moment: Number(entry?.moment),
      code: typeof entry?.code === "string" ? entry.code : ""
    }))
    .filter((entry) => Number.isInteger(entry.moment) && entry.moment >= 0)
    .sort((left, right) => left.moment - right.moment);

  const symbolCache = cache instanceof Map ? cache : createTimelineSymbolCache();
  if (symbolCache.size) {
    const present = new Set(normalized.map(entry => entry.moment));
    for (const moment of symbolCache.keys()) if (!present.has(moment)) symbolCache.delete(moment);
  }
  const extracted = normalized.map((entry) => ({
    ...entry,
    symbols: extractMomentSymbols(entry.code, symbolCache, entry.moment)
  }));

  const futureDefines = new Map();
  for (const entry of extracted) {
    for (const definition of entry.symbols.defines) {
      if (!futureDefines.has(definition.name)) futureDefines.set(definition.name, []);
      futureDefines.get(definition.name).push(entry.moment);
    }
  }

  const definedSoFar = new Set();
  const warnings = [];
  for (const entry of extracted) {
    for (const read of entry.symbols.reads) {
      if (definedSoFar.has(read.name)) continue;
      const futureMoments = futureDefines.get(read.name) || [];
      const firstFutureMoment = futureMoments.find((moment) => moment > entry.moment);
      if (firstFutureMoment !== undefined) {
        warnings.push({
          moment: entry.moment,
          line: read.line,
          variable: read.name,
          initializedAt: firstFutureMoment,
          severity: "warning",
          message: `변수 '${read.name}'가 Moment ${entry.moment}에서 먼저 사용되었지만, Moment ${firstFutureMoment}에서 처음 초기화됩니다. (시간 순 초기화 확인)`
        });
      }
    }
    for (const definition of entry.symbols.defines) {
      definedSoFar.add(definition.name);
    }
  }

  return warnings;
}
