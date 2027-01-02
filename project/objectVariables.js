import fs from "node:fs";
import path from "node:path";
import { commit } from "./backupManager.js";
import { findJsonArrayBounds } from "./gmCliBridge.js";
import { parseGmJson } from "./gmYySchema.js";

const VALID_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const VALID_OBJECT_NAME = /^[A-Za-z0-9_.-]+$/;
const PROPERTY_KEY_ORDER = [
  "$GMObjectProperty",
  "%Name",
  "filters",
  "listItems",
  "multiselect",
  "name",
  "rangeEnabled",
  "rangeMax",
  "rangeMin",
  "resource",
  "resourceType",
  "resourceVersion",
  "value",
  "varType"
];

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function orderProperty(prop) {
  const out = {};
  for (const key of PROPERTY_KEY_ORDER) {
    if (Object.hasOwn(prop, key)) out[key] = prop[key];
  }
  for (const [key, value] of Object.entries(prop)) {
    if (!Object.hasOwn(out, key)) out[key] = value;
  }
  return out;
}

function readObjectYy(projectRoot, objectName, assertSafeProjectPath) {
  if (!VALID_OBJECT_NAME.test(objectName) || objectName === "." || objectName === "..") {
    throw httpError(400, "유효하지 않은 오브젝트 이름입니다.");
  }
  const yyPath = path.join(projectRoot, "objects", objectName, `${objectName}.yy`);
  assertSafeProjectPath(yyPath);
  if (!fs.existsSync(yyPath)) {
    throw httpError(404, `오브젝트를 찾을 수 없습니다: ${objectName}`);
  }
  const raw = fs.readFileSync(yyPath, "utf8");
  const parsed = parseGmJson(raw);
  return { yyPath, raw, parsed };
}

export function collectObjectVariables(projectRoot, objectName, assertSafeProjectPath) {
  const chain = [];
  const visited = new Set();
  let cursor = objectName;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    let data;
    try {
      data = readObjectYy(projectRoot, cursor, assertSafeProjectPath);
    } catch (err) {
      if (cursor === objectName) throw err;
      break;
    }
    chain.push({ name: cursor, ...data });
    cursor = data.parsed.parentObjectId?.name || null;
  }

  // Walk from root ancestor down to target object so overriddenProperties apply in order.
  const orderedChain = [...chain].reverse();
  const byKey = new Map();
  const resolved = [];

  for (const node of orderedChain) {
    const isOwn = node.name === objectName;
    const ownerPath = `objects/${node.name}/${node.name}.yy`;
    const props = Array.isArray(node.parsed.properties) ? node.parsed.properties : [];
    for (const rawProp of props) {
      if (!rawProp || typeof rawProp !== "object" || !rawProp.name) continue;
      const entry = {
        name: String(rawProp.name),
        varType: Number.isInteger(Number(rawProp.varType)) ? Number(rawProp.varType) : 0,
        value: rawProp.value === undefined || rawProp.value === null ? "" : String(rawProp.value),
        defaultValue: rawProp.value === undefined || rawProp.value === null ? "" : String(rawProp.value),
        ownerName: node.name,
        ownerPath,
        inherited: !isOwn,
        filters: Array.isArray(rawProp.filters) ? rawProp.filters : [],
        listItems: Array.isArray(rawProp.listItems) ? rawProp.listItems : [],
        multiselect: Boolean(rawProp.multiselect),
        rangeEnabled: Boolean(rawProp.rangeEnabled),
        rangeMin: Number.isFinite(Number(rawProp.rangeMin)) ? Number(rawProp.rangeMin) : 0,
        rangeMax: Number.isFinite(Number(rawProp.rangeMax)) ? Number(rawProp.rangeMax) : 10,
        ...(rawProp.resource ? { resource: rawProp.resource } : {})
      };
      const key = `${node.name}:${entry.name}`;
      byKey.set(key, entry);
      resolved.push(entry);
    }
    const overrides = Array.isArray(node.parsed.overriddenProperties) ? node.parsed.overriddenProperties : [];
    for (const ov of overrides) {
      const propName = ov?.propertyId?.name;
      const ownerPathMatch = String(ov?.propertyId?.path || "").match(/^objects\/([^/]+)\//);
      if (!propName) continue;
      const owner = ownerPathMatch?.[1];
      const match = (owner && byKey.get(`${owner}:${propName}`)) || resolved.find((r) => r.name === propName);
      if (match && ov.value !== undefined) {
        const nextVal = String(ov.value);
        match.value = nextVal;
        match.defaultValue = nextVal;
      }
    }
  }

  const targetParsed = chain[0].parsed;
  const ownProperties = Array.isArray(targetParsed.properties)
    ? targetParsed.properties.map((p) => orderProperty({ ...p }))
    : [];
  const inheritedProperties = resolved.filter((item) => item.inherited);

  return {
    objectName,
    yyPath: chain[0].yyPath,
    raw: chain[0].raw,
    properties: ownProperties,
    inheritedProperties,
    resolved
  };
}

export function normalizeObjectPropertyList(input, existingList = []) {
  if (!Array.isArray(input)) {
    throw httpError(400, "properties는 배열이어야 합니다.");
  }
  const existingByName = new Map();
  for (const item of existingList) {
    if (item?.name) existingByName.set(String(item.name), item);
  }
  const seen = new Set();
  const normalized = [];

  for (const raw of input) {
    if (!raw || typeof raw !== "object") {
      throw httpError(400, "유효하지 않은 변수 정의 항목입니다.");
    }
    const name = String(raw.name ?? "").trim();
    if (!VALID_VAR_NAME.test(name)) {
      throw httpError(400, `변수 이름 "${name}"이(가) 올바르지 않습니다. (영문/밑줄 시작, 영문/숫자/밑줄만 허용)`);
    }
    if (seen.has(name)) {
      throw httpError(400, `중복된 변수 이름이 있습니다: "${name}"`);
    }
    seen.add(name);

    const varType = Number(raw.varType);
    if (!Number.isInteger(varType) || varType < 0 || varType > 7) {
      throw httpError(400, `변수 "${name}"의 형식(varType)이 올바르지 않습니다.`);
    }

    const prevKey = typeof raw.originalName === "string" && existingByName.has(raw.originalName)
      ? raw.originalName
      : name;
    const prev = existingByName.get(prevKey) || {};
    const value = raw.value === undefined || raw.value === null ? "" : String(raw.value);

    const entry = {
      ...prev,
      $GMObjectProperty: prev.$GMObjectProperty ?? "v2",
      "%Name": name,
      filters: Array.isArray(raw.filters) ? raw.filters : (Array.isArray(prev.filters) ? prev.filters : []),
      listItems: Array.isArray(raw.listItems) ? raw.listItems : (Array.isArray(prev.listItems) ? prev.listItems : []),
      multiselect: typeof raw.multiselect === "boolean" ? raw.multiselect : Boolean(prev.multiselect),
      name,
      rangeEnabled: typeof raw.rangeEnabled === "boolean" ? raw.rangeEnabled : Boolean(prev.rangeEnabled),
      rangeMax: Number.isFinite(Number(raw.rangeMax)) ? Number(raw.rangeMax) : (Number.isFinite(Number(prev.rangeMax)) ? Number(prev.rangeMax) : 10),
      rangeMin: Number.isFinite(Number(raw.rangeMin)) ? Number(raw.rangeMin) : (Number.isFinite(Number(prev.rangeMin)) ? Number(prev.rangeMin) : 0),
      resourceType: "GMObjectProperty",
      resourceVersion: prev.resourceVersion ?? "2.0",
      value,
      varType
    };

    if (varType === 5) {
      if (raw.resource && typeof raw.resource === "object" && raw.resource.name) {
        entry.resource = raw.resource;
      } else if (prev.resource && prev.value === value) {
        entry.resource = prev.resource;
      } else if (!value) {
        delete entry.resource;
      }
    } else {
      delete entry.resource;
    }

    normalized.push(orderProperty(entry));
  }

  return normalized;
}

function serializeProperty(prop) {
  const fields = Object.entries(prop).map(([k, v]) => `"${k}":${JSON.stringify(v)}`);
  return `    {${fields.join(",")},}`;
}

export function replaceObjectPropertiesInYy(rawText, normalizedList) {
  const replacement = normalizedList.length
    ? `[\n${normalizedList.map(serializeProperty).join(",\n")},\n  ]`
    : "[]";
  const bounds = findJsonArrayBounds(rawText, "properties");
  let updated;
  if (bounds) {
    updated = `${rawText.slice(0, bounds.openIndex)}${replacement}${rawText.slice(bounds.closeIndex + 1)}`;
  } else {
    const insertMatch = rawText.match(/^[ \t]*"resourceVersion"\s*:/m);
    if (!insertMatch) {
      throw httpError(409, "오브젝트 .yy에 properties를 삽입할 위치를 찾을 수 없습니다.");
    }
    updated = `${rawText.slice(0, insertMatch.index)}"properties":${replacement},\n${rawText.slice(insertMatch.index)}`;
  }
  const before = parseGmJson(rawText);
  const after = parseGmJson(updated);
  if (JSON.stringify({ ...before, properties: normalizedList }) !== JSON.stringify(after)) {
    throw httpError(409, "오브젝트 .yy 원본 구조를 안전하게 보존할 수 없습니다.");
  }
  return updated;
}

export function registerObjectVariables(router, ctx) {
  const { projectRoot, assertSafeProjectPath, invalidateCaches } = ctx;

  router.get("/local/objects/:name/variables", (req, res) => {
    try {
      const data = collectObjectVariables(projectRoot, String(req.params.name ?? ""), assertSafeProjectPath);
      res.json({
        ok: true,
        objectName: data.objectName,
        properties: data.properties,
        inheritedProperties: data.inheritedProperties,
        resolved: data.resolved
      });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "오브젝트 변수 조회 실패" });
    }
  });

  router.put("/local/objects/:name/variables", (req, res) => {
    try {
      const name = String(req.params.name ?? "");
      const current = readObjectYy(projectRoot, name, assertSafeProjectPath);
      const existingList = Array.isArray(current.parsed.properties) ? current.parsed.properties : [];
      const expected = req.body?.expectedProperties;
      if (expected !== undefined && JSON.stringify(expected) !== JSON.stringify(existingList.map(p => orderProperty({ ...p })))) {
        throw Object.assign(new Error("다른 편집기에서 오브젝트 변수를 변경했습니다. 초안을 확인해 주세요."), { status: 409 });
      }
      const normalized = normalizeObjectPropertyList(req.body?.properties ?? [], existingList);
      const updated = replaceObjectPropertiesInYy(current.raw, normalized);
      commit(projectRoot, new Map([[current.yyPath, updated]]));
      invalidateCaches?.();
      const next = collectObjectVariables(projectRoot, name, assertSafeProjectPath);
      res.json({
        ok: true,
        objectName: next.objectName,
        properties: next.properties,
        inheritedProperties: next.inheritedProperties,
        resolved: next.resolved
      });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "오브젝트 변수 저장 실패" });
    }
  });
}
