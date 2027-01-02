import fs from "node:fs";
import path from "node:path";
import { resolveGmObjectEvent } from "./gmObjectEvents.js";
import { stripTrailingCommas as stripGmTrailingCommas } from "./gmYySchema.js";
import { isGmliveRuntime } from "./live/gmlive.js";

async function analyzeSources(parser, project, files) {
  if (!files.some(file => isGmliveRuntime(file.id))) return parser.analyzeProject(project);

  // The generated GMLive interpreter can cause exponential type inference.
  // Keep the parser's declaration pass (names, signatures, globals, macros)
  // and syntax tree, but never type-check its implementation, even on edits.
  class ProjectAnalyzer extends parser.GmlAnalyzer {
    check(id) {
      return isGmliveRuntime(id) ? this.files.get(id) : super.check(id);
    }
  }
  const spec = await parser.readGmlSpec(parser.fallbackGmlSpecPath);
  const analyzer = new ProjectAnalyzer(new parser.NativeTable([spec]));
  analyzer.setProject(parser.projectInfo(project));
  for (let start = 0; start < files.length; start += 64) {
    const batch = files.slice(start, start + 64);
    const texts = await Promise.all(batch.map(file => fs.promises.readFile(path.join(project.dir, file.id), "utf8")));
    batch.forEach((file, i) => analyzer.setFile(file, texts[i]));
  }
  analyzer.analyze();
  return analyzer;
}

export function isTimelineMomentPath(relativePath) {
  return /^timelines\/[^/]+\/moment_\d+\.gml$/i.test(
    String(relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "")
  );
}

export function filterTimelineMomentDiagnostics(relativePath, diagnostics) {
  if (!isTimelineMomentPath(relativePath)) return Array.isArray(diagnostics) ? diagnostics : [];

  return (Array.isArray(diagnostics) ? diagnostics : []).filter((diagnostic) => {
    const code = String(diagnostic?.code || "").trim().toLowerCase();
    const message = String(diagnostic?.message || "").toLowerCase();
    if (code === "syntax" || code === "parse-error") return true;
    const variableCode = /(?:^|[-_])(undeclared|undefined|unassigned)(?:[-_]|$)/i.test(code)
      || /(?:^|[-_])(unknown|unresolved)[-_]?(?:variable|symbol|reference)?(?:[-_]|$)/i.test(code)
      || code.includes("undeclared") || code.includes("undefined") || code.includes("unassigned");
    if (variableCode) return false;

    const variableMessage = /(?:not declared|undeclared|undefined|unassigned|not assigned|미선언|미정의|할당되지)/i.test(message);
    return !variableMessage;
  });
}

export class GmlParserManager {
  constructor(getYypPath) {
    this.getYypPath = getYypPath;
    this.project = null;
    this.analyzer = null;
    this.sourceFiles = [];
    this.sourceById = new Map();
    this.initPromise = null;
    this.parserModules = null;
    this.projectRoot = null;
  }

  async initialize(force = false) {
    if (!force && this.analyzer) return this;
    if (!force && this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const yypPath = this.getYypPath();
        if (!yypPath) throw new Error("No .yyp project is available");
        this.projectRoot = path.dirname(yypPath);

        const [{ GameMakerProject }, parser] = await Promise.all([
          import("@bscotch/gamemaker-project"),
          import("@bscotch/gml-parser")
        ]);
        const project = await GameMakerProject.open(yypPath);
        const sourceFiles = parser.listSourceFiles(project);
        const analyzer = await analyzeSources(parser, project, sourceFiles);
        const sourceById = new Map(sourceFiles.map((source) => [source.id, source]));

        this.project = project;
        this.analyzer = analyzer;
        this.sourceFiles = sourceFiles;
        this.sourceById = sourceById;
        this.parserModules = parser;
        return this;
      } catch (error) {
        this.project = null;
        this.analyzer = null;
        this.sourceFiles = [];
        this.sourceById = new Map();
        this.parserModules = null;
        throw error;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  async refresh() {
    return this.initialize(true);
  }

  async reloadObjectInParser(objectName) {
    const startedAt = Date.now();
    const name = String(objectName || "").trim();
    if (!name) throw new Error("Object name is required");

    await this.refresh();

    const yypPath = this.getYypPath();
    if (!yypPath) throw new Error("No .yyp project is available");
    const objectDirectory = path.join(path.dirname(yypPath), "objects", name);
    const yyPath = path.join(objectDirectory, `${name}.yy`);
    if (!fs.existsSync(yyPath)) throw new Error(`Object "${name}" not found`);

    const metadata = JSON.parse(stripGmTrailingCommas(fs.readFileSync(yyPath, "utf8")));
    const eventList = Array.isArray(metadata.eventList) ? metadata.eventList : [];

    const eventFiles = new Map();
    for (const event of eventList) {
      const eventType = Number(event.eventType);
      const eventNum = Number(event.eventNum);
      const collisionReference = event.collisionObjectId;
      let collisionObjectName = "";
      if (collisionReference && typeof collisionReference === "object") {
        collisionObjectName = String(collisionReference.name || "");
      } else if (typeof event.collisionObjectName === "string") {
        collisionObjectName = event.collisionObjectName;
      }
      try {
        const spec = resolveGmObjectEvent(eventType, eventNum, eventType === 4 ? collisionObjectName : null);
        eventFiles.set(spec.fileName, {
          fileName: spec.fileName,
          eventType,
          eventNum
        });
      } catch {}
    }

    if (fs.existsSync(objectDirectory)) {
      for (const entry of fs.readdirSync(objectDirectory, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".gml")) continue;
        if (!eventFiles.has(entry.name)) {
          await this.removeFile(`objects/${name}/${entry.name}`).catch(() => {});
        }
      }
    }

    const orderedEvents = [];
    const createEvent = [...eventFiles.values()].find((event) => event.eventType === 0);
    if (createEvent) orderedEvents.push(createEvent);
    for (const event of eventFiles.values()) {
      if (event !== createEvent) orderedEvents.push(event);
    }

    for (const event of orderedEvents) {
      const gmlPath = path.join(objectDirectory, event.fileName);
      if (!fs.existsSync(gmlPath)) continue;
      await this.updateFile(`objects/${name}/${event.fileName}`, fs.readFileSync(gmlPath, "utf8"));
    }

    return {
      objectName: name,
      eventFileCount: orderedEvents.length,
      reloadMs: Date.now() - startedAt
    };
  }

  // setFile parses before checking its hash. Compare the live parser snapshot
  // first, but always run analyze() to resolve changes in other files.
  setSourceIfChanged(source, code) {
    const text = String(code ?? "");
    const parsed = this.analyzer.getFile(source.id);
    if (parsed?.text === text && parsed.file.kind === source.kind &&
        parsed.file.asset === source.asset && parsed.file.event === source.event &&
        parsed.file.object === source.object) return;
    this.analyzer.setFile(source, text);
  }

  async syncSavedFiles(paths) {
    // Only read files that belong to the open project's index. A new/deleted
    // event needs the updated asset metadata as well.
    if (!this.analyzer) return this.initialize();
    for (const id of paths) {
      const source = this.sourceById.get(this.normalizeRelativePath(id));
      if (!source) return this.refresh();
      const file = path.join(this.projectRoot, source.id);
      if (!fs.existsSync(file)) return this.refresh();
      this.setSourceIfChanged(source, fs.readFileSync(file, "utf8"));
    }
    this.analyzer.analyze();
    return this;
  }

  async updateFile(relativeId, code) {
    await this.initialize();
    if (!this.analyzer || !this.parserModules) {
      throw new Error("GML parser is not initialized");
    }
    const normalizedId = this.normalizeRelativePath(relativeId);
    const source = this.sourceById.get(normalizedId)
      || this.inferSourceFile(normalizedId);
    this.setSourceIfChanged(source, code);
    this.analyzer.analyze();
    return this;
  }

  async removeFile(relativeId) {
    await this.initialize();
    if (!this.analyzer) return this;
    const normalizedId = this.normalizeRelativePath(relativeId);
    this.analyzer.removeFile(normalizedId);
    this.analyzer.analyze();
    return this;
  }

  normalizeRelativePath(relativePath) {
    const normalized = String(relativePath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .replace(/\/{2,}/g, "/");
    if (!normalized || normalized.includes("../") || normalized.startsWith("../")) {
      throw new Error("Invalid relative GML path");
    }
    if (normalized.includes("\0") || path.posix.isAbsolute(normalized)) {
      throw new Error("Invalid relative GML path");
    }
    return normalized;
  }

  formatTypeUnion(typeUnion) {
    if (!Array.isArray(typeUnion) || typeUnion.length === 0) return "";
    const names = [];
    for (const type of typeUnion) {
      let name = "";
      if (typeof type?.name === "string" && type.name) {
        name = type.kind === "Struct" || type.kind === "Enum"
          ? type.name
          : `${type.kind}.${type.name}`;
      } else if (typeof type?.kind === "string") {
        name = type.kind;
      }
      if (name && !names.includes(name)) names.push(name);
    }
    return names.join(" | ");
  }

  formatSignature(fn, params) {
    const names = params.map((param) => {
      if (param.optional) return `[${param.name}]`;
      return param.name;
    });
    if (fn?.variadic) names.push("...");
    return `(${names.join(", ")})`;
  }

  sourceScriptName(def) {
    const file = typeof def?.file === "string" ? def.file.replace(/\\/g, "/") : "";
    if (!file) return undefined;
    const parts = file.split("/");
    if (parts[0] === "scripts" && parts.length >= 3) return parts[1];
    return file.split("/").at(-1)?.replace(/\.gml$/i, "") || undefined;
  }

  findMatchingBrace(source, openBrace) {
    if (source[openBrace] !== "{") return -1;
    let depth = 0;
    let quote = null;
    let blockComment = false;
    for (let index = openBrace; index < source.length; index++) {
      const char = source[index];
      const next = source[index + 1];
      if (blockComment) {
        if (char === "*" && next === "/") {
          blockComment = false;
          index++;
        }
        continue;
      }
      if (quote) {
        if (char === "\\") {
          index++;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }
      if (char === "/" && next === "*") {
        blockComment = true;
        index++;
      } else if (char === "/" && next === "/") {
        while (index < source.length && source[index] !== "\n") index++;
      } else if (char === "\"" || char === "'") {
        quote = char;
      } else if (char === "{") {
        depth++;
      } else if (char === "}") {
        depth--;
        if (depth === 0) return index;
      }
    }
    return -1;
  }

  extractProjectAssets() {
    const yypPath = this.getYypPath();
    if (!yypPath || !fs.existsSync(yypPath)) return [];

    const mapping = {
      sprites: { kind: "sprite", detail: "Asset.GMSprite" },
      objects: { kind: "object", detail: "Asset.GMObject" },
      sounds: { kind: "sound", detail: "Asset.GMSound" },
      rooms: { kind: "room", detail: "Asset.GMRoom" },
      shaders: { kind: "shader", detail: "Asset.GMShader" },
      fonts: { kind: "font", detail: "Asset.GMFont" },
      paths: { kind: "path", detail: "Asset.GMPath" },
      tilesets: { kind: "tileset", detail: "Asset.GMTileSet" },
      tile_sets: { kind: "tileset", detail: "Asset.GMTileSet" },
      timelines: { kind: "timeline", detail: "Asset.GMTimeline" },
      sequences: { kind: "sequence", detail: "Asset.GMSequence" },
      animcurves: { kind: "animcurve", detail: "Asset.GMAnimCurve" },
      animation_curves: { kind: "animcurve", detail: "Asset.GMAnimCurve" },
      particlesystems: { kind: "particlesystem", detail: "Asset.GMParticleSystem" },
      particle_systems: { kind: "particlesystem", detail: "Asset.GMParticleSystem" },
      particle_system_assets: { kind: "particlesystem", detail: "Asset.GMParticleSystem" },
      scripts: { kind: "script", detail: "Asset.GMScript" },
      extensions: { kind: "extension", detail: "Asset.GMExtension" }
    };
    const resourceTypeMapping = {
      GMRoom: { kind: "room", detail: "Asset.GMRoom" },
      GMSprite: { kind: "sprite", detail: "Asset.GMSprite" },
      GMObject: { kind: "object", detail: "Asset.GMObject" },
      GMSound: { kind: "sound", detail: "Asset.GMSound" },
      GMShader: { kind: "shader", detail: "Asset.GMShader" },
      GMFont: { kind: "font", detail: "Asset.GMFont" },
      GMPath: { kind: "path", detail: "Asset.GMPath" },
      GMTileSet: { kind: "tileset", detail: "Asset.GMTileSet" },
      GMTimeline: { kind: "timeline", detail: "Asset.GMTimeline" },
      GMSequence: { kind: "sequence", detail: "Asset.GMSequence" },
      GMAnimCurve: { kind: "animcurve", detail: "Asset.GMAnimCurve" },
      GMParticleSystem: { kind: "particlesystem", detail: "Asset.GMParticleSystem" },
      GMScript: { kind: "script", detail: "Asset.GMScript" },
      GMExtension: { kind: "extension", detail: "Asset.GMExtension" }
    };
    const assets = new Map();
    let yyp;
    try {
      yyp = JSON.parse(fs.readFileSync(yypPath, "utf8"));
    } catch {
      yyp = null;
    }

    const addAsset = (name, relativePath) => {
      if (!name || typeof relativePath !== "string") return;
      const normalizedPath = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      const parts = normalizedPath.split("/");
      const directory = String(parts[0] || "").toLowerCase();
      if (!directory || directory === "notes" || directory === "folders") return;
      const mapped = mapping[directory];

      let folder;
      let metadata = null;
      let resourceYy = path.join(this.projectRoot || path.dirname(yypPath), normalizedPath);
      if (!resourceYy.toLowerCase().endsWith(".yy")) {
        resourceYy = `${resourceYy}.yy`;
      }
      if (fs.existsSync(resourceYy)) {
        try {
          metadata = JSON.parse(fs.readFileSync(resourceYy, "utf8"));
          const parent = String(metadata.parent || metadata.folderPath || "").replace(/\\/g, "/");
          if (parent && parent !== ".") {
            const folderMatch = parent.match(/^folders\/(.+)\.yy$/i);
            folder = folderMatch?.[1] ? folderMatch[1].replace(/\//g, "/") : parent;
          }
        } catch {}
      }

      let resolved = mapped;
      if (!resolved && metadata?.resourceType && resourceTypeMapping[metadata.resourceType]) {
        resolved = resourceTypeMapping[metadata.resourceType];
      }
      if (!resolved) {
        const resourceType = String(metadata?.resourceType || "").trim();
        if (resourceType && /^GM[A-Za-z0-9]+$/.test(resourceType)) {
          resolved = {
            kind: directory.replace(/[^a-z0-9]/gi, "").replace(/s$/, "") || "resource",
            detail: `Asset.${resourceType}`
          };
        } else {
          const pascalDirectory = directory
            .split(/[^a-zA-Z0-9]+/)
            .filter(Boolean)
            .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
            .join("");
          resolved = {
            kind: directory.replace(/[^a-z0-9]/gi, "").replace(/s$/, "") || "resource",
            detail: `Asset.GM${pascalDirectory || "Resource"}`
          };
        }
      }
      assets.set(name, {
        name,
        kind: resolved.kind,
        detail: resolved.detail,
        ...(folder ? { folder } : {})
      });
    };

    for (const entry of Array.isArray(yyp?.resources) ? yyp.resources : []) {
      const id = entry?.id;
      addAsset(id?.name, id?.path);
    }

    const knownDirectories = Object.keys(mapping);
    for (const directory of knownDirectories) {
      const absoluteDirectory = path.join(this.projectRoot || path.dirname(yypPath), directory);
      if (!fs.existsSync(absoluteDirectory)) continue;
      for (const entry of fs.readdirSync(absoluteDirectory, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const yyPath = path.join(absoluteDirectory, entry.name, `${entry.name}.yy`);
        if (fs.existsSync(yyPath)) addAsset(entry.name, `${directory}/${entry.name}/${entry.name}.yy`);
      }
    }

    return [...assets.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  extractProjectSymbols() {
    if (!this.analyzer || !this.analyzer.table) {
      throw new Error("GML parser is not initialized");
    }

    const table = this.analyzer.table;
    const functions = [];
    const enums = [];
    const macros = [];
    const structs = [];
    const memberMap = {};
    const objects = {};
    const builtinStructMembers = {};
    const objectMetadata = {};

    const memberSymbol = (symbol) => {
      const fn = symbol.fn
        ? (table.getFunction(symbol.fn) || table.base?.getFunction(symbol.fn))
        : undefined;
      const params = fn
        ? fn.params.map((paramId) => table.getSymbol(paramId) || table.base?.getSymbol(paramId)).filter(Boolean).map((param) => ({
            name: param.name,
            optional: param.optional === true,
            type: this.formatTypeUnion(param.type) || undefined
          }))
        : [];
      const variadic = fn?.variadic === true;
      if (variadic) {
        params.push({ name: "...", optional: true, type: undefined });
      }
      const signature = fn
        ? this.formatSignature(fn, params)
        : params.length
          ? `(${params.map((param) => param.optional ? `[${param.name}]` : param.name).join(", ")})`
          : "()";
      return {
        name: symbol.name,
        kind: symbol.kind === "enumMember"
          ? "enumMember"
          : fn ? "method" : "property",
        detail: symbol.description || undefined,
        params,
        signature,
        isMethod: Boolean(fn),
        optional: symbol.optional === true,
        type: this.formatTypeUnion(symbol.type) || undefined,
        description: symbol.description || fn?.description || undefined
      };
    };

    const getSourceText = (def) => {
      const file = typeof def?.file === "string" ? def.file.replace(/\\/g, "/") : "";
      // Never rescan the generated runtime for JSDoc/return expressions.
      if (!file || !this.projectRoot || isGmliveRuntime(file)) return "";
      const parsed = this.analyzer.getFile(file);
      if (parsed) return parsed.text;
      let absolutePath = file;
      if (!path.isAbsolute(file)) absolutePath = path.join(this.projectRoot, file);
      try {
        return fs.readFileSync(absolutePath, "utf8");
      } catch {
        return "";
      }
    };

    const getExplicitReturnType = (symbol, fn) => {
      const source = getSourceText(symbol.def);
      if (!source) return undefined;
      const escapedName = String(symbol.name || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const declarationMatch = source.match(new RegExp(
        `(?:\\/\\/\\/[^\\n]*(?:\\n\\/\\/\\/[^\\n]*)*\\n)?\\s*(?:function\\s+)?${escapedName}\\s*=\\s*function|function\\s+${escapedName}\\s*\\(`,
        "m"
      ));
      if (!declarationMatch) return undefined;
      const from = declarationMatch.index ?? 0;
      const nearbyBefore = source.slice(Math.max(0, from - 500), from);
      const docMatch = nearbyBefore.match(/(?:\/\/\/[^\n]*\n|\/\/\/[^\n]*$)/g);
      if (docMatch?.length) {
        const docs = docMatch.join("\n");
        const returnMatch = docs.match(/@(?:return|returns)\s*\{([^}]+)\}/i);
        if (returnMatch?.[1]) return returnMatch[1].trim();
      }
      const declarationIndex = source.indexOf(symbol.name, from);
      if (declarationIndex < 0) return undefined;
      const openBrace = source.indexOf("{", declarationIndex);
      if (openBrace < 0) return undefined;
      const closeBrace = this.findMatchingBrace(source, openBrace);
      const body = closeBrace >= 0 ? source.slice(openBrace + 1, closeBrace) : source.slice(openBrace + 1);
      const newMatch = body.match(/\breturn\s+new\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (newMatch?.[1]) return `Struct.${newMatch[1]}`;
      const structMatch = body.match(/\breturn\s+\{([\s\S]*?)\}/);
      if (structMatch) return "Struct";
      return fn ? this.formatTypeUnion(fn.returns) || undefined : undefined;
    };

    const getJsDocInfo = (symbol, paramNames = []) => {
      const source = getSourceText(symbol.def);
      if (!source) return { description: undefined, params: {}, returnType: undefined };
      const escapedName = String(symbol.name || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const declarationPatterns = [
        new RegExp(`function\\s+${escapedName}\\b`, "m"),
        new RegExp(`(?:static\\s+)?${escapedName}\\s*=\\s*function\\b`, "m"),
        new RegExp(`function\\s+${escapedName}\\s*\\([^)]*\\)\\s*:[^\\n]*constructor\\b`, "m")
      ];
      let declaration = -1;
      for (const pattern of declarationPatterns) {
        const match = pattern.exec(source);
        if (match && (declaration < 0 || match.index < declaration)) declaration = match.index;
      }
      if (declaration < 0) return { description: undefined, params: {}, returnType: undefined };
      const before = source.slice(0, declaration);
      const lines = before.split(/\r?\n/);
      let commentStart = lines.length;
      for (let index = lines.length - 1; index >= 0; index--) {
        if (/^\s*\/\/\//.test(lines[index])) commentStart = index;
        else if (commentStart !== lines.length) break;
      }
      if (commentStart === lines.length) return { description: undefined, params: {}, returnType: undefined };
      const recent = lines.slice(commentStart).map((line) => line.replace(/^\s*\/\/\/\s?/, "")).join("\n").trim();
      const descriptionMatch = recent.match(/@description\s+([^\n]+)/i);
      const returnMatch = recent.match(/@(?:return|returns)\s+(?:\{([^}]+)\}\s*)?([^\n]*)/i);
      const paramDescriptions = {};
      for (const line of recent.split(/\r?\n/)) {
        const match = line.match(/@param(?:\{([^}]+)\})?\s+(?:\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))(?:\s*-\s*|\s+)?(.+)?/i);
        if (!match) continue;
        const name = String(match[2] || match[3] || "").replace(/\[\]$/, "").trim();
        if (name) paramDescriptions[name] = String(match[4] || "").replace(/^\s*-\s*/, "").trim();
      }
      return {
        description: descriptionMatch?.[1]?.trim(),
        params: paramDescriptions,
        returnType: returnMatch?.[1]?.trim() || undefined
      };
    };

    for (const symbol of table.symbols.values()) {
      if (!symbol.def || symbol.native) continue;
      if (symbol.kind === "function" || symbol.kind === "constructor") {
        const fn = symbol.fn ? table.getFunction(symbol.fn) : undefined;
        const params = fn
          ? fn.params.map((paramId) => table.getSymbol(paramId)).filter(Boolean).map((param) => ({
              name: param.name,
              optional: param.optional === true,
              type: this.formatTypeUnion(param.type) || undefined
            }))
          : [];
        if (fn?.variadic) params.push({ name: "...", optional: true, type: undefined });
        const signature = this.formatSignature(fn, params);
        const jsDoc = getJsDocInfo(symbol, params.map((param) => param.name));
        for (const param of params) {
          if (jsDoc.params[param.name]) param.description = jsDoc.params[param.name];
        }
        const members = [];
        const shapeId = symbol.shape || fn?.constructs;
        if (symbol.kind === "constructor" && shapeId) {
          for (const member of table.listMembers(shapeId)) {
            if (!member.hidden) members.push(memberSymbol(member));
          }
          memberMap[symbol.name] = members;
          structs.push(symbol.name);
        }
        const declarationSource = symbol.kind === "constructor" ? getSourceText(symbol.def) : "";
        const escapedName = String(symbol.name || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const parentMatch = declarationSource && declarationSource.match(new RegExp(
          `function\\s+${escapedName}\\s*\\([^)]*\\)\\s*:\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`,
          "m"
        ));
        const parentName = parentMatch?.[1];
        functions.push({
          name: symbol.name,
          isConstructor: symbol.kind === "constructor" || fn?.isConstructor === true,
          params,
          signature,
          returnType: (symbol.kind === "constructor" || fn?.isConstructor === true)
            ? `Struct.${symbol.name}`
            : fn
            ? jsDoc.returnType
              || getExplicitReturnType(symbol, fn)
              || this.formatTypeUnion(fn.returns)
              || (fn.isConstructor ? `Struct.${symbol.name}` : undefined)
            : jsDoc.returnType || getExplicitReturnType(symbol, fn),
          description: jsDoc.description || symbol.description || fn?.description || undefined,
          sourceScript: this.sourceScriptName(symbol.def),
          members: symbol.kind === "constructor" ? members : undefined,
          parentName: symbol.kind === "constructor" ? parentName : undefined
        });
      } else if (symbol.kind === "macro") {
        macros.push({
          name: symbol.name,
          detail: symbol.description || this.formatTypeUnion(symbol.type) || undefined,
          sourceScript: this.sourceScriptName(symbol.def)
        });
      } else if (symbol.kind === "enum") {
        const memberNames = [];
        if (symbol.shape) {
          for (const member of table.listMembers(symbol.shape)) {
            if (member.kind === "enumMember") memberNames.push(member.name);
          }
          memberMap[symbol.name] = table.listMembers(symbol.shape)
            .filter((member) => member.kind === "enumMember")
            .map(memberSymbol);
        }
        enums.push({
          name: symbol.name,
          members: memberNames,
          sourceScript: this.sourceScriptName(symbol.def)
        });
      }
    }

    for (const symbol of table.symbols.values()) {
      if (!symbol.def || symbol.native || symbol.owner !== "global") continue;
      if (!["variable", "function", "constructor", "macro", "enum"].includes(symbol.kind)) continue;
      if (symbol.kind === "variable" || symbol.kind === "function" || symbol.kind === "constructor") {
        if (!memberMap.global) memberMap.global = [];
        const list = memberMap.global;
        if (!list.some((member) => member.name === symbol.name)) list.push(memberSymbol(symbol));
      }
    }

    for (const shape of table.shapes.values()) {
      if (shape.kind !== "struct" || !shape.name) continue;
      if (structs.includes(shape.name)) continue;
      structs.push(shape.name);
      memberMap[shape.name] = table.listMembers(shape.id)
        .filter((member) => !member.hidden)
        .map(memberSymbol);
    }

    if (table.base) {
      const instanceShape = [...table.base.shapes.values()].find((shape) =>
        shape.kind === "instanceBase"
      );
      if (instanceShape) {
        const builtinInstanceMembers = table.base.listMembers(instanceShape.id)
          .filter((member) => !member.hidden)
          .map(memberSymbol);
        for (const member of builtinInstanceMembers) {
          member.origin = "builtin";
        }
        memberMap.__builtinInstanceMembers = builtinInstanceMembers;
      }

      for (const shape of table.base.shapes.values()) {
        if (shape.kind !== "struct" || !shape.name || !shape.readonly) continue;
        const members = table.base.listMembers(shape.id)
          .filter((member) => !member.hidden)
          .map(memberSymbol);
        builtinStructMembers[shape.name] = members;
        builtinStructMembers[`Struct.${shape.name}`] = members;
      }
    }

    const builtinInstanceMembers = memberMap.__builtinInstanceMembers || [];
    delete memberMap.__builtinInstanceMembers;

    if (this.project?.listAssets) {
      for (const objectAsset of this.project.listAssets("objects")) {
        const objectName = objectAsset?.name;
        if (!objectName) continue;
        const shape = [...table.shapes.values()].find((candidate) =>
          candidate.kind === "object" && candidate.name === objectName
        );
        if (!shape) continue;

        const merged = new Map();
        const addShapeMembers = (currentShape, origin) => {
          if (!currentShape) return;
          for (const symbolId of currentShape.members.values()) {
            const symbol = table.getSymbol(symbolId);
            if (!symbol || symbol.native || symbol.hidden) continue;
            if (!merged.has(symbol.name)) {
              merged.set(symbol.name, {
                ...memberSymbol(symbol),
                origin
              });
            }
          }
          for (const parentId of currentShape.parents || []) {
            if (parentId === "instance") continue;
            const parentShape = table.getShape(parentId);
            if (parentShape?.kind === "object") {
              addShapeMembers(parentShape, parentShape.name || origin);
            }
          }
        };
        addShapeMembers(shape, objectName);
        const members = [...merged.values()];
        objects[objectName] = members;

        let parentObject = undefined;
        const yyPath = path.join(this.projectRoot || "", "objects", objectName, `${objectName}.yy`);
        if (fs.existsSync(yyPath)) {
          try {
            const metadata = JSON.parse(fs.readFileSync(yyPath, "utf8"));
            const parentValue = metadata.parentObject
              || metadata.parentObjectId
              || metadata.parent
              || undefined;
            if (typeof parentValue === "string") parentObject = parentValue;
            else if (typeof parentValue?.name === "string") parentObject = parentValue.name;
          } catch {}
        }
        if (!parentObject) {
          for (const parentId of shape.parents || []) {
            if (parentId === "instance") continue;
            const parentShape = table.getShape(parentId);
            if (parentShape?.kind === "object") {
              parentObject = parentShape.name;
              break;
            }
          }
        }
        objectMetadata[objectName] = {
          ...(parentObject ? { parentObject } : {}),
          members
        };
      }
    }

    const assets = this.extractProjectAssets();
    return {
      ok: true,
      version: 0,
      functions,
      structs: [...new Set(structs)],
      macros,
      enums,
      memberMap,
      objects,
      builtinInstanceMembers,
      builtinStructMembers,
      assets,
      objectMetadata
    };
  }

  async completions({ scriptName, relativePath, code, offset }) {
    await this.initialize();
    if (!this.analyzer || !this.parserModules) {
      throw new Error("GML parser is not initialized");
    }

    let relativeId = "";
    if (typeof relativePath === "string" && relativePath.trim()) {
      relativeId = this.normalizeRelativePath(relativePath);
    } else if (typeof scriptName === "string" && scriptName.trim()) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(scriptName.trim())) {
        throw new Error("Invalid script name");
      }
      relativeId = `scripts/${scriptName.trim()}/${scriptName.trim()}.gml`;
    } else {
      throw new Error("scriptName or relativePath is required");
    }

    const source = this.sourceById.get(relativeId)
      || this.inferSourceFile(relativeId, typeof scriptName === "string" ? scriptName : undefined);
    this.setSourceIfChanged(source, code);
    this.analyzer.analyze();

    const GmlQueries = this.parserModules.GmlQueries;
    if (typeof GmlQueries !== "function") {
      throw new Error("GmlQueries is unavailable");
    }
    const queries = new GmlQueries(this.analyzer);
    const safeOffset = Math.max(0, Math.min(String(code ?? "").length, Number(offset) || 0));

    const sourceText = String(code ?? "");
    const prefix = sourceText.slice(0, safeOffset);
    const decimalDot = /\b\d+\.$/.test(prefix);
    const lastDot = decimalDot ? -1 : prefix.lastIndexOf(".");
    if (lastDot < 0) return [];

    const beforeDot = prefix.slice(0, lastDot).trim();
    const tailMatch = beforeDot.match(/([A-Za-z_][A-Za-z0-9_]*)\s*$/);
    const tailName = tailMatch?.[1] || "";
    let tailSymbol;
    if (tailName) {
      const tailOffset = Math.max(0, lastDot - tailName.length);
      const tailReference = queries.referenceAt(relativeId, tailOffset + tailName.length);
      tailSymbol = queries.symbolOf(tailReference);
    }

    const formatUnion = (types) => this.formatTypeUnion(Array.isArray(types) ? types : []);
    const primitiveKinds = new Set([
      "Real", "String", "Bool", "Undefined", "Pointer", "Any", "Unknown", "Never", "Mixed",
      "Array", "Asset", "ArgumentIdentity", "Function"
    ]);
    const isContainerType = (typeUnion) => {
      if (!Array.isArray(typeUnion) || typeUnion.length === 0) return false;
      return typeUnion.some((type) => {
        const kind = typeof type?.kind === "string" ? type.kind : "";
        const name = typeof type?.name === "string" ? type.name : "";
        if (primitiveKinds.has(kind) || kind === "Any" || kind === "Unknown" || kind === "Never") return false;
        if (kind === "Struct" || kind === "Enum" || kind === "EnumMember"
          || kind === "Instance" || kind === "InstanceType"
          || kind === "ObjectType" || kind === "StaticType"
          || kind === "Global" || kind === "Constructor") return true;
        if (kind === "Id" && name === "Instance") return true;
        if (kind === "Id.Instance" || kind === "Struct." || name?.startsWith("Struct.")
          || name?.startsWith("Enum.")) return true;
        return typeof tailSymbol?.shape === "string" && tailSymbol.shape.length > 0;
      });
    };
    const tailTypes = tailSymbol?.type || [];
    const tailTypeText = formatUnion(tailTypes);
    const tailIsPrimitive = tailTypes.length > 0
      && tailTypes.every((type) => primitiveKinds.has(type?.kind) || !isContainerType([type]));
    const tailIsUnknown = tailTypes.length === 0
      || tailTypeText === ""
      || /^(Any|Unknown|Never|Mixed|Undefined)(\s*\||$)/i.test(tailTypeText);
    const tailHasShape = typeof tailSymbol?.shape === "string" && tailSymbol.shape.length > 0;
    if (tailName && tailSymbol && !tailHasShape && (tailIsPrimitive || tailIsUnknown)) return [];
    if (tailName && !tailSymbol) return [];
    if (tailName && tailSymbol && !tailTypes.length && !tailHasShape) return [];
    if (tailName && tailSymbol && tailTypes.length > 0 && !isContainerType(tailTypes)
      && typeof tailSymbol.shape !== "string") return [];

    const symbols = queries.symbolsInScopeAt(relativeId, safeOffset);
    const structMembers = queries.structMembersAt(relativeId, safeOffset);
    const merged = new Map();

    let directMembers = [];
    if (tailSymbol?.shape) {
      try {
        directMembers = queries.membersOf(tailSymbol.shape);
      } catch {
        directMembers = [];
      }
    }
    if (directMembers.length === 0 && tailTypes.length > 0) {
      for (const type of tailTypes) {
        try {
          const shapeId = queries.shapeOf(type);
          if (shapeId) {
            const members = queries.membersOf(shapeId);
            if (Array.isArray(members) && members.length) directMembers.push(...members);
          }
        } catch {
          // Continue with the remaining type unions.
        }
      }
    }

    const candidateSymbols = [
      ...(Array.isArray(directMembers) ? directMembers : []),
      ...(Array.isArray(symbols) ? symbols : []),
      ...(Array.isArray(structMembers) ? structMembers : [])
    ];
    for (const symbol of candidateSymbols) {
      if (!symbol?.name || merged.has(symbol.name)) continue;
      if (symbol.owner === "global" || symbol.owner === this.analyzer.table?.ids?.globalShape) continue;
      const fn = symbol.fn ? this.analyzer.table.getFunction(symbol.fn) : undefined;
      const params = fn
        ? fn.params.map((paramId) => this.analyzer.table.getSymbol(paramId)).filter(Boolean).map((param) => ({
            name: param.name,
            optional: param.optional === true,
            type: this.formatTypeUnion(param.type) || undefined
          }))
        : [];
      if (fn?.variadic) params.push({ name: "...", optional: true });
      const signature = fn
        ? this.formatSignature(fn, params)
        : params.length
          ? `(${params.map((param) => param.optional ? `[${param.name}]` : param.name).join(", ")})`
          : undefined;
      merged.set(symbol.name, {
        name: symbol.name,
        kind: fn || symbol.kind === "function" || symbol.kind === "constructor"
          ? "method"
          : symbol.kind === "enumMember"
            ? "enumMember"
            : "property",
        detail: symbol.description || this.formatTypeUnion(symbol.type) || undefined,
        params,
        signature
      });
    }
    return [...merged.values()];
  }

  inferSourceFile(relativeId, scriptName) {
    const parts = relativeId.split("/");
    if (parts[0] === "scripts" && parts.length >= 3) {
      return { id: relativeId, kind: "script", asset: scriptName || parts[1] };
    }
    if (parts[0] === "objects" && parts.length >= 3) {
      const fileName = parts.at(-1)?.replace(/\.gml$/i, "");
      return {
        id: relativeId,
        kind: "objectEvent",
        asset: parts[1],
        event: fileName || undefined
      };
    }
    if (/rooms\/.*\/.*RoomCreationCode\.gml$/i.test(relativeId)) {
      return { id: relativeId, kind: "roomCreation", asset: parts[1] || "room" };
    }
    return { id: relativeId, kind: "script", asset: scriptName || parts.at(-2) || "GmlBuffer" };
  }

  async diagnose({ scriptName, relativePath, code }) {
    await this.initialize();
    if (!this.analyzer || !this.parserModules) {
      throw new Error("GML parser is not initialized");
    }

    let relativeId = "";
    if (typeof relativePath === "string" && relativePath.trim()) {
      relativeId = this.normalizeRelativePath(relativePath);
    } else if (typeof scriptName === "string" && scriptName.trim()) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(scriptName.trim())) {
        throw new Error("Invalid script name");
      }
      const name = scriptName.trim();
      relativeId = `scripts/${name}/${name}.gml`;
    } else {
      throw new Error("scriptName or relativePath is required");
    }

    const source = this.sourceById.get(relativeId)
      || this.inferSourceFile(relativeId, typeof scriptName === "string" ? scriptName : undefined);
    this.setSourceIfChanged(source, code);
    this.analyzer.analyze();

    const rawDiagnostics = isGmliveRuntime(relativeId)
      ? this.analyzer.getFile(relativeId).parsed.diagnostics.map(d => ({ ...d, code: "syntax" }))
      : this.parserModules.fileDiagnostics(this.analyzer, relativeId);
    const filteredDiagnostics = filterTimelineMomentDiagnostics(relativeId, rawDiagnostics);
    return filteredDiagnostics.map((diagnostic) => {
      const start = Math.max(0, Math.min(String(code ?? "").length, Number(diagnostic.start) || 0));
      const endValue = Math.max(start, Math.min(String(code ?? "").length, Number(diagnostic.end) || start));
      const sourceText = String(code ?? "");
      const before = sourceText.slice(0, start);
      const line = before.split(/\r\n|\r|\n/).length;
      const lineStart = Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r"));
      const column = start - lineStart;

      let severity = "info";
      if (diagnostic.severity === "error") severity = "error";
      else if (diagnostic.severity === "warning") severity = "warning";

      return {
        from: start,
        to: endValue > start ? endValue : Math.min(sourceText.length, start + 1),
        line,
        column: Math.max(1, column),
        severity,
        code: typeof diagnostic.code === "string" ? diagnostic.code : undefined,
        group: typeof diagnostic.group === "string" ? diagnostic.group : undefined,
        message: String(diagnostic.message || diagnostic.code || "GML diagnostic")
      };
    });
  }
}
