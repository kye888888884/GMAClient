import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort } from "node:worker_threads";

function decodeXmlEntities(value) {
  const entities = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": "\"",
    "&apos;": "'"
  };
  let decoded = String(value || "").replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => entities[entity] || entity);
  decoded = decoded.replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)));
  decoded = decoded.replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCodePoint(parseInt(code, 16)));
  return decoded;
}

function parseXmlAttributes(raw) {
  const attributes = {};
  for (const match of String(raw || "").matchAll(/([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(["'])(.*?)\2/g)) {
    attributes[match[1]] = decodeXmlEntities(match[3]);
  }
  return attributes;
}

function extractXmlDescription(block) {
  const descriptionMatch = String(block || "").match(/<Description(?:\s[^>]*)?>([\s\S]*?)<\/Description>/i);
  if (!descriptionMatch) return "";
  const plain = decodeXmlEntities(descriptionMatch[1]
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim());
  const firstSentence = plain.match(/^.{1,180}?(?:[.!。]\s|[.!。]$)/);
  return firstSentence ? firstSentence[0].trim() : plain.slice(0, 180).trim();
}

function parseGmlSpecXml(raw) {
  const functions = [];
  const variables = [];
  const constants = [];
  const functionRegex = /<Function\b([^>]*)>([\s\S]*?)<\/Function\s*>|<Function\b([^>]*)\s*\/>/gi;
  for (const match of String(raw || "").matchAll(functionRegex)) {
    const attributes = parseXmlAttributes(match[1] ?? match[3] ?? "");
    const name = String(attributes.Name || attributes.name || "").trim();
    if (!name) continue;
    const block = match[2] || "";
    const parameters = [];
    for (const parameterMatch of block.matchAll(/<(?:Parameter|Argument)\b([^>]*)\s*\/>|<(?:Parameter|Argument)\b([^>]*)>([\s\S]*?)<\/(?:Parameter|Argument)\s*>/gi)) {
      const attributesRaw = parameterMatch[1] ?? parameterMatch[2] ?? "";
      const parameter = parseXmlAttributes(attributesRaw);
      const parameterName = String(parameter.Name || parameter.name || "").trim();
      if (!parameterName) continue;
      const parameterBody = parameterMatch[3] || "";
      const description = extractXmlDescription(parameterBody);
      const optionalValue = String(
        parameter.Optional ?? parameter.optional ?? parameter.ValueOptional ?? ""
      ).trim();
      parameters.push({
        name: parameterName,
        type: String(parameter.Type || parameter.type || parameter.ValueType || "").trim(),
        optional: /^(true|1|yes)$/i.test(optionalValue),
        ...(description ? { description } : {})
      });
    }
    const functionAttributes = `${match[1] ?? match[3] ?? ""} ${Object.entries(attributes).map(([key, value]) => `${key}="${value}"`).join(" ")}`;
    const variadic = parameters.some((parameter) =>
      parameter.name.includes("...") || parameter.type.includes("...")
    ) || /\b(?:Params|VariableArguments)\s*=\s*(["'])true\1/i.test(functionAttributes);
    const requiredCount = parameters.filter((parameter) =>
      !parameter.optional && !parameter.name.includes("...") && !parameter.type.includes("...")
    ).length;
    const minArgs = requiredCount;
    const maxArgs = variadic ? null : parameters.length;
    const signatureParams = parameters.map((parameter) => {
      const label = parameter.name || "arg";
      if (label.includes("...") || parameter.type.includes("...")) return "...";
      if (parameter.optional) return `[${label.replace(/\.\.\.$/, "")}]`;
      return label;
    });
    const signature = `(${signatureParams.join(", ")})`;
    functions.push({
      name,
      minArgs,
      maxArgs,
      variadic,
      signature,
      returnType: String(attributes.ReturnType || attributes.returnType || "").trim(),
      description: extractXmlDescription(block),
      params: parameters
    });
  }

  for (const match of String(raw || "").matchAll(/<(?:GM)?Variable\b([^>]*)\s*\/>|<(?:GM)?Variable\b([^>]*)>([\s\S]*?)<\/(?:GM)?Variable\s*>/gi)) {
    const attributes = parseXmlAttributes(match[1] ?? match[2] ?? "");
    const name = String(attributes.Name || attributes.name || "").trim();
    if (!name) continue;
    const description = extractXmlDescription(match[3] || "");
    variables.push({
      name,
      type: String(attributes.Type || attributes.type || "").trim(),
      description,
      deprecated: /^(true|1|yes)$/i.test(String(attributes.Deprecated || attributes.deprecated || ""))
    });
  }
  for (const match of String(raw || "").matchAll(/<(?:GM)?Constant\b([^>]*)\s*\/>|<(?:GM)?Constant\b([^>]*)>([\s\S]*?)<\/(?:GM)?Constant\s*>/gi)) {
    const attributes = parseXmlAttributes(match[1] ?? match[2] ?? "");
    const name = String(attributes.Name || attributes.name || "").trim();
    if (!name) continue;
    constants.push({
      name,
      type: String(attributes.Type || attributes.type || "").trim(),
      description: extractXmlDescription(match[3] || ""),
      deprecated: /^(true|1|yes)$/i.test(String(attributes.Deprecated || attributes.deprecated || ""))
    });
  }
  return { functions, variables, constants };
}

function parseFnames(raw) {
  const functions = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\((.*)\)\s*$/);
    if (!match) continue;
    const name = match[1];
    const content = match[2].trim();
    if (!content) {
      functions.push({
        name,
        minArgs: 0,
        maxArgs: 0,
        variadic: false,
        signature: "()",
        returnType: "",
        description: ""
      });
      continue;
    }
    const parts = content.split(",").map((part) => part.trim()).filter(Boolean);
    const variadic = parts.some((part) => part.includes("..."));
    const requiredCount = variadic
      ? parts.filter((part) => !part.includes("...") && !part.startsWith("[")).length
      : parts.filter((part) => !part.startsWith("[")).length;
    const signatureParams = parts.map((part) => {
      if (part.includes("...")) return "...";
      if (/^\[.*\]$/.test(part)) return `[${part.slice(1, -1)}]`;
      return part;
    });
    functions.push({
      name,
      minArgs: requiredCount,
      maxArgs: variadic ? null : parts.length,
      variadic,
      signature: `(${signatureParams.join(", ")})`,
      returnType: "",
      description: ""
    });
  }
  return functions;
}

function findFilesRecursively(root, fileNames, maxDepth = 4) {
  const found = [];
  if (!root || !fs.existsSync(root)) return found;
  const visit = (directory, depth) => {
    if (depth > maxDepth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isFile() && fileNames.includes(entry.name)) found.push(absolute);
      else if (entry.isDirectory() && !entry.isSymbolicLink()) visit(absolute, depth + 1);
    }
  };
  visit(root, 0);
  return found;
}

function findGmlSpecFile() {
  const explicit = String(process.env.GM_SPEC_PATH || "").trim();
  if (explicit) {
    if (fs.existsSync(explicit)) {
      const stat = fs.statSync(explicit);
      if (stat.isFile()) {
        if (path.basename(explicit).toLowerCase() === "fnames") {
          return { specPaths: [], fallbackPaths: [explicit] };
        }
        return { specPaths: [explicit], fallbackPaths: [] };
      }
      const candidates = findFilesRecursively(explicit, ["GmlSpec.xml", "fnames"], 6);
      return {
        specPaths: candidates.filter((candidate) => path.basename(candidate).toLowerCase() === "gmlspec.xml"),
        fallbackPaths: candidates.filter((candidate) => path.basename(candidate).toLowerCase() === "fnames")
      };
    }
  }

  const specPaths = [];
  const fallbackPaths = [];
  const runtimeRoots = [
    path.join(process.env.ProgramData || "C:\\ProgramData", "GameMakerStudio2", "Cache", "runtimes"),
    path.join(process.env.ProgramData || "C:\\ProgramData", "GameMakerStudio2-Beta", "Cache", "runtimes"),
    path.join(process.env.ProgramData || "C:\\ProgramData", "GameMakerStudio2-LTS", "Cache", "runtimes"),
    "C:\\ProgramData\\GameMakerStudio2\\Cache\\runtimes",
    "C:\\ProgramData\\GameMakerStudio2-Beta\\Cache\\runtimes",
    "C:\\ProgramData\\GameMakerStudio2-LTS\\Cache\\runtimes"
  ];
  const programData = process.env.ProgramData || "C:\\ProgramData";
  if (fs.existsSync(programData)) {
    try {
      for (const entry of fs.readdirSync(programData, { withFileTypes: true })) {
        if (entry.isDirectory() && /^GameMakerStudio2/i.test(entry.name)) {
          runtimeRoots.push(path.join(programData, entry.name, "Cache", "runtimes"));
        }
      }
    } catch {}
  }
  for (const runtimeRoot of new Set(runtimeRoots)) {
    if (!fs.existsSync(runtimeRoot)) continue;
    let runtimeDirs = [];
    try {
      runtimeDirs = fs.readdirSync(runtimeRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^runtime-/i.test(entry.name))
        .map((entry) => path.join(runtimeRoot, entry.name))
        .sort((a, b) => path.basename(b).localeCompare(path.basename(a), undefined, { numeric: true, sensitivity: "base" }));
    } catch {
      runtimeDirs = [];
    }
    for (const runtimeDir of runtimeDirs) {
      const candidates = findFilesRecursively(runtimeDir, ["GmlSpec.xml", "fnames"], 5);
      specPaths.push(...candidates.filter((candidate) => path.basename(candidate).toLowerCase() === "gmlspec.xml"));
      fallbackPaths.push(...candidates.filter((candidate) => path.basename(candidate).toLowerCase() === "fnames"));
    }
  }

  const installRoots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.APPDATA,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "GameMakerStudio2") : null,
    process.env.APPDATA ? path.join(process.env.APPDATA, "GameMakerStudio2") : null,
    "C:\\Program Files",
    "C:\\Program Files (x86)",
    "C:\\Program Files (x86)\\Steam\\steamapps\\common",
    "C:\\Program Files\\GameMaker",
    "C:\\Program Files\\GameMaker-Beta",
    "C:\\Program Files (x86)\\Steam\\steamapps\\common\\GameMaker"
  ];
  for (const installRoot of new Set(installRoots)) {
    if (!installRoot) continue;
    if (!fs.existsSync(installRoot)) continue;
    const candidates = findFilesRecursively(installRoot, ["GmlSpec.xml", "fnames"], 6);
    specPaths.push(...candidates.filter((candidate) => path.basename(candidate).toLowerCase() === "gmlspec.xml"));
    fallbackPaths.push(...candidates.filter((candidate) => path.basename(candidate).toLowerCase() === "fnames"));
  }
  return {
    specPaths: [...new Set(specPaths)],
    fallbackPaths: [...new Set(fallbackPaths)]
  };
}

function mergeGmlSpecMaps(localBase, officialSpec, fnames = []) {
  const functions = new Map();
  const variables = new Map();
  const constants = new Map();

  for (const item of localBase?.functions || []) if (item?.name) functions.set(item.name, item);
  for (const item of localBase?.variables || []) if (item?.name) variables.set(item.name, item);
  for (const item of localBase?.constants || []) if (item?.name) constants.set(item.name, item);

  for (const item of officialSpec?.functions || []) {
    if (!item?.name) continue;
    const rawParams = Array.isArray(item.parameters) ? item.parameters
      : Array.isArray(item.params) ? item.params : [];
    const params = rawParams
      ? rawParams.map((parameter) => ({
          name: String(parameter.name || parameter.Name || "").trim(),
          type: String(parameter.type || parameter.Type || "").trim(),
          optional: parameter.optional === true || /^(true|1|yes)$/i.test(String(parameter.optional || parameter.Optional || "")),
          description: String(parameter.description || parameter.Description || "").trim()
        })).filter((parameter) => parameter.name)
      : [];
    const variadic = params.some((parameter) =>
      String(parameter.name || "").includes("...") || String(parameter.type || "").includes("...")
    );
    const requiredCount = params.filter((parameter) => !parameter.optional).length;
    const existing = functions.get(item.name);
    const mergedParams = params.length ? params : (Array.isArray(existing?.params) ? existing.params : []);
    const mergedVariadic = params.length
      ? variadic
      : mergedParams.some((parameter) => String(parameter.name || "").includes("...") || String(parameter.type || "").includes("..."));
    const mergedRequiredCount = params.length
      ? requiredCount
      : mergedParams.filter((parameter) => !parameter.optional).length;
    functions.set(item.name, {
      name: item.name,
      minArgs: mergedRequiredCount,
      maxArgs: mergedVariadic ? null : mergedParams.length,
      variadic: mergedVariadic,
      signature: `(${mergedParams.map((parameter) =>
        parameter.optional ? `[${parameter.name}]` : (parameter.name || "...")
      ).join(", ")})`,
      returnType: item.returnType || existing?.returnType || "",
      description: item.description || existing?.description || "",
      params: mergedParams
    });
  }
  for (const item of officialSpec?.variables || []) {
    if (!item?.name) continue;
    const existing = variables.get(item.name);
    variables.set(item.name, {
      name: item.name,
      type: item.type || existing?.type || "",
      description: item.description || existing?.description || "",
      deprecated: item.deprecated === true || existing?.deprecated === true
    });
  }
  for (const item of officialSpec?.constants || []) {
    if (!item?.name) continue;
    const existing = constants.get(item.name);
    constants.set(item.name, {
      name: item.name,
      type: item.type || existing?.type || "",
      description: item.description || existing?.description || "",
      deprecated: item.deprecated === true || existing?.deprecated === true
    });
  }
  for (const item of fnames) {
    if (item?.name && !functions.has(item.name)) functions.set(item.name, item);
  }

  return {
    functions: [...functions.values()].sort((a, b) => a.name.localeCompare(b.name)),
    variables: [...variables.values()].sort((a, b) => a.name.localeCompare(b.name)),
    constants: [...constants.values()].sort((a, b) => a.name.localeCompare(b.name))
  };
}

async function loadGmlSpec() {
  const found = findGmlSpecFile();
  const localBase = { functions: [], variables: [], constants: [] };
  let officialSpec = null;
  let fnames = [];

  for (const specPath of found.specPaths) {
    try {
      const raw = fs.readFileSync(specPath, "utf8");
      const parsed = parseGmlSpecXml(raw);
      for (const item of parsed.functions) if (item?.name) localBase.functions.push(item);
      for (const item of parsed.variables) if (item?.name) localBase.variables.push(item);
      for (const item of parsed.constants) if (item?.name) localBase.constants.push(item);
    } catch {}
  }
  for (const fnamesPath of found.fallbackPaths) {
    try {
      fnames.push(...parseFnames(fs.readFileSync(fnamesPath, "utf8")));
    } catch {}
  }

  try {
    const parserPackage = await import("@bscotch/gml-parser");
    if (typeof parserPackage.readGmlSpec === "function") {
      for (const specPath of found.specPaths) {
        try {
          const parsedOfficial = await parserPackage.readGmlSpec(specPath);
          if (!officialSpec) {
            officialSpec = parsedOfficial;
          } else {
            officialSpec = {
              ...officialSpec,
              functions: [...(officialSpec.functions || []), ...(parsedOfficial.functions || [])],
              variables: [...(officialSpec.variables || []), ...(parsedOfficial.variables || [])],
              constants: [...(officialSpec.constants || []), ...(parsedOfficial.constants || [])]
            };
          }
        } catch {}
      }
      if (!officialSpec) {
        officialSpec = await parserPackage.readGmlSpec(parserPackage.fallbackGmlSpecPath);
      } else {
        try {
          const bundled = await parserPackage.readGmlSpec(parserPackage.fallbackGmlSpecPath);
          officialSpec = {
            ...officialSpec,
            functions: [...(officialSpec.functions || []), ...(bundled.functions || [])],
            variables: [...(officialSpec.variables || []), ...(bundled.variables || [])],
            constants: [...(officialSpec.constants || []), ...(bundled.constants || [])]
          };
        } catch {}
      }
    }
  } catch {}

  const parsed = mergeGmlSpecMaps(localBase, officialSpec, fnames);
  if (parsed.functions.length >= 2000 || parsed.variables.length || parsed.constants.length) {
    const sourceParts = [];
    if (found.specPaths.length) sourceParts.push("GmlSpec.xml");
    if (found.fallbackPaths.length) sourceParts.push("fnames");
    sourceParts.push("@bscotch/gml-parser");
    let bundledPath = null;
    try {
      const parserPackage = await import("@bscotch/gml-parser");
      if (parserPackage.fallbackGmlSpecPath) {
        bundledPath = fileURLToPath(parserPackage.fallbackGmlSpecPath);
      }
    } catch {}
    return {
      ok: true,
      source: sourceParts.join("+"),
      sourcePath: found.specPaths[0] || found.fallbackPaths[0] || bundledPath,
      counts: {
        functions: parsed.functions.length,
        variables: parsed.variables.length,
        constants: parsed.constants.length
      },
      ...parsed
    };
  }

  return {
    ok: false,
    source: "fallback",
    sourcePath: null,
    counts: { functions: 0, variables: 0, constants: 0 },
    functions: [],
    variables: [],
    constants: []
  };
}

parentPort.postMessage(await loadGmlSpec());
