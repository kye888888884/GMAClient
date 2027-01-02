import fs from "node:fs";
import path from "node:path";
import { commit } from "../backupManager.js";
import { findJsonArrayBounds, insertJsonArrayItem, resolveObjectEventSpec } from "../gmCliBridge.js";
import { checkGmYyWrite, parseGmJson } from "../gmYySchema.js";
import { collectObjectVariables, normalizeObjectPropertyList, replaceObjectPropertiesInYy } from "../objectVariables.js";
import { modelName as validateModelName } from "./model.js";
import { install as installRuntime } from "./routes.js";
import { propEventCode, propPropertyDefs } from "./templates.js";

const BEGIN_MARKER = "/// @gma_3d_prop_begin";
const END_MARKER = "/// @gma_3d_prop_end";
const PROP_REQUIRED_KEYS = ["model", "z", "rotX", "rotY", "scaleZ"];
const VALID_COLLIDERS = new Set(["none", "aabb", "mesh"]);

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function wrapPropBlock(code) {
  return `${BEGIN_MARKER}\n${code.trim()}\n${END_MARKER}`;
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function extractObject3dMeta(projectRoot, objectName, assertSafeProjectPath) {
  if (!objectName || objectName === "obj_gma_3d_camera") {
    return { is3dProp: false, modelName: "", model3dDefaults: null };
  }
  let vars;
  try {
    vars = collectObjectVariables(projectRoot, objectName, assertSafeProjectPath);
  } catch {
    return { is3dProp: false, modelName: "", model3dDefaults: null };
  }
  const byName = new Map();
  for (const item of vars.resolved) byName.set(item.name, item);

  const isPropObj = objectName === "obj_gma_3d_prop";
  const hasCoreProps = PROP_REQUIRED_KEYS.every((key) => byName.has(key));
  if (!isPropObj && !hasCoreProps) {
    return { is3dProp: false, modelName: "", model3dDefaults: null };
  }

  const propVal = (key, fallback) => (byName.has(key) ? byName.get(key).value : fallback);
  const rawCollider = String(propVal("collider", isPropObj ? "aabb" : "none"));
  const collider = VALID_COLLIDERS.has(rawCollider) ? rawCollider : "none";
  const propertyOwners = {};
  for (const key of ["model", "z", "rotX", "rotY", "scaleZ", "collider"]) {
    const entry = byName.get(key);
    if (entry) {
      propertyOwners[key] = { name: entry.ownerName, path: entry.ownerPath };
    }
  }
  const defaults = {
    model: String(propVal("model", "") || ""),
    z: finiteOr(propVal("z", 0), 0),
    rotX: finiteOr(propVal("rotX", 0), 0),
    rotY: finiteOr(propVal("rotY", 0), 0),
    scaleZ: finiteOr(propVal("scaleZ", 1), 1),
    collider,
    propertyOwners
  };
  return {
    is3dProp: true,
    modelName: defaults.model,
    model3dDefaults: defaults
  };
}

function serializeOverriddenProperty(prop) {
  const order = [
    "$GMOverriddenProperty",
    "%Name",
    "name",
    "objectId",
    "propertyId",
    "resourceType",
    "resourceVersion",
    "value"
  ];
  const out = {};
  for (const key of order) {
    if (Object.hasOwn(prop, key)) out[key] = prop[key];
  }
  for (const [key, value] of Object.entries(prop)) {
    if (!Object.hasOwn(out, key)) out[key] = value;
  }
  const fields = Object.entries(out).map(([k, v]) => `"${k}":${JSON.stringify(v)}`);
  return `    {${fields.join(",")},}`;
}

function replaceObjectOverriddenPropertiesInYy(rawText, list) {
  const replacement = list.length
    ? `[\n${list.map(serializeOverriddenProperty).join(",\n")},\n  ]`
    : "[]";
  const bounds = findJsonArrayBounds(rawText, "overriddenProperties");
  let updated;
  if (bounds) {
    updated = `${rawText.slice(0, bounds.openIndex)}${replacement}${rawText.slice(bounds.closeIndex + 1)}`;
  } else {
    const insertMatch = rawText.match(/^[ \t]*"properties"\s*:/m) || rawText.match(/^[ \t]*"resourceVersion"\s*:/m);
    if (!insertMatch) {
      throw httpError(409, "오브젝트 .yy에 overriddenProperties를 삽입할 위치를 찾을 수 없습니다.");
    }
    updated = `${rawText.slice(0, insertMatch.index)}"overriddenProperties":${replacement},\n${rawText.slice(insertMatch.index)}`;
  }
  const before = parseGmJson(rawText);
  const after = parseGmJson(updated);
  if (JSON.stringify({ ...before, overriddenProperties: list }) !== JSON.stringify(after)) {
    throw httpError(409, "오브젝트 .yy 원본 구조를 안전하게 보존할 수 없습니다.");
  }
  return updated;
}

function upsertPropertyValue(rawText, vars, propName, nextValue) {
  const ownList = Array.isArray(vars.properties) ? vars.properties.map((p) => ({ ...p })) : [];
  const ownIdx = ownList.findIndex((p) => p.name === propName);
  if (ownIdx >= 0) {
    ownList[ownIdx] = { ...ownList[ownIdx], value: String(nextValue) };
    const normalized = normalizeObjectPropertyList(ownList, vars.properties);
    return replaceObjectPropertiesInYy(rawText, normalized);
  }
  const inherited = vars.resolved.find((item) => item.name === propName);
  if (!inherited) {
    throw httpError(400, `오브젝트에 "${propName}" 속성이 정의되어 있지 않습니다.`);
  }
  const parsed = parseGmJson(rawText);
  const overrides = Array.isArray(parsed.overriddenProperties)
    ? parsed.overriddenProperties.map((item) => ({ ...item }))
    : [];
  const ovIdx = overrides.findIndex((item) => item?.propertyId?.name === propName);
  const ownerRef = { name: inherited.ownerName, path: inherited.ownerPath };
  if (ovIdx >= 0) {
    overrides[ovIdx] = { ...overrides[ovIdx], value: String(nextValue) };
  } else {
    overrides.push({
      $GMOverriddenProperty: "v1",
      "%Name": "",
      name: "",
      objectId: ownerRef,
      propertyId: { name: propName, path: inherited.ownerPath },
      resourceType: "GMOverriddenProperty",
      resourceVersion: "2.0",
      value: String(nextValue)
    });
  }
  return replaceObjectOverriddenPropertiesInYy(rawText, overrides);
}

function hasEvent(eventList, eventType, eventNum) {
  return Array.isArray(eventList) && eventList.some(
    (ev) => Number(ev?.eventType) === eventType && Number(ev?.eventNum) === eventNum
  );
}

function buildEventEntry(label) {
  const { fileName, collisionObjectId, eventNum, eventType } = resolveObjectEventSpec(label);
  return {
    fileName,
    eventType,
    eventNum,
    entry: {
      $GMEvent: "v1",
      "%Name": "",
      collisionObjectId,
      eventNum,
      eventType,
      isDnD: false,
      name: "",
      resourceType: "GMEvent",
      resourceVersion: "2.0"
    }
  };
}

function mergeCreateCode(existing) {
  const block = wrapPropBlock(propEventCode.Create);
  if (!existing || !existing.trim()) return block + "\n";
  if (existing.includes(BEGIN_MARKER) || existing.includes("gma_3d_model_get(")) {
    return existing;
  }
  const normalized = existing.replace(/\r\n?/g, "\n").replace(/^\n+/, "");
  return `${block}\n\n${normalized}${normalized.endsWith("\n") ? "" : "\n"}`;
}

function mergeDrawCode(existing) {
  const block = wrapPropBlock(propEventCode.Draw);
  if (!existing || !existing.trim()) return block + "\n";
  if (existing.includes(BEGIN_MARKER) || existing.includes("gma_draw_model(")) {
    return existing;
  }
  const normalized = existing.replace(/\r\n?/g, "\n").trimEnd();
  return `${normalized}\n\n${block}\n`;
}

export function convertObjectTo3d({
  projectRoot,
  objectName,
  modelName = "",
  collider = "aabb",
  requireProjectYyp,
  getProjectResourceOrderPath,
  assertSafeProjectPath
}) {
  if (objectName === "obj_gma_3d_camera") {
    throw httpError(400, "카메라 오브젝트는 3D 프롭 오브젝트로 전환할 수 없습니다.");
  }
  const cleanModel = typeof modelName === "string" && modelName.trim()
    ? validateModelName(modelName.trim())
    : "";
  const cleanCollider = VALID_COLLIDERS.has(String(collider)) ? String(collider) : "aabb";

  const yypPath = requireProjectYyp();
  const project = parseGmJson(fs.readFileSync(yypPath, "utf8"));
  if (project.resourceVersion !== "2.0") {
    throw httpError(409, "GameMaker 2.0 프로젝트가 필요합니다.");
  }
  const file = (rel) => assertSafeProjectPath(path.join(projectRoot, rel));

  const changes = new Map();
  let runtimeInstalled = false;

  // Ensure scr_gma_3d is installed (and safely upgrade untouched stock runtime to latest version).
  const hasRuntimeScript = (project.resources ?? []).some(
    (entry) => String(entry?.id?.name || "").toLowerCase() === "scr_gma_3d"
  ) && fs.existsSync(file("scripts/scr_gma_3d/scr_gma_3d.gml"));
  const hasCameraObj = (project.resources ?? []).some(
    (entry) => String(entry?.id?.name || "").toLowerCase() === "obj_gma_3d_camera"
  );

  try {
    const runtimeChanges = installRuntime(
      { file, yyp: yypPath, project, orderFile: getProjectResourceOrderPath(yypPath) },
      hasCameraObj,
      false
    );
    for (const [dest, data] of runtimeChanges) changes.set(dest, data);
    if (!hasRuntimeScript) runtimeInstalled = true;
  } catch (err) {
    // If runtime is already installed with user customizations, preserve it and still convert the object.
    if (!hasRuntimeScript) throw err;
  }

  const vars = collectObjectVariables(projectRoot, objectName, assertSafeProjectPath);
  const yyPath = vars.yyPath;
  const objDir = path.dirname(yyPath);
  let yyText = vars.raw;
  const parsed = parseGmJson(yyText);

  // 1. Add missing obj_gma_3d_prop properties to own properties, preserving existing ones.
  const existingNames = new Set(vars.resolved.map((item) => item.name));
  const ownProps = vars.properties.map((p) => ({ ...p }));
  const requiredDefs = propPropertyDefs(cleanModel, cleanCollider);
  let propsChanged = false;
  for (const def of requiredDefs) {
    if (!existingNames.has(def.name)) {
      ownProps.push(def);
      existingNames.add(def.name);
      propsChanged = true;
    }
  }
  if (propsChanged) {
    const normalized = normalizeObjectPropertyList(ownProps, vars.properties);
    yyText = replaceObjectPropertiesInYy(yyText, normalized);
  }

  // If explicit modelName or collider was given and property already existed, update its value too.
  if (cleanModel) {
    const refreshedVars = {
      ...vars,
      properties: parseGmJson(yyText).properties ?? [],
      resolved: collectObjectVariables(projectRoot, objectName, assertSafeProjectPath).resolved
    };
    const ownHasModel = refreshedVars.properties.some((p) => p.name === "model");
    if (ownHasModel || refreshedVars.resolved.some((p) => p.name === "model")) {
      yyText = upsertPropertyValue(yyText, refreshedVars, "model", cleanModel);
    }
  }

  // 2. Merge Create & Draw events without overwriting existing user GML code.
  const createSpec = buildEventEntry("Create");
  const drawSpec = buildEventEntry("Draw");
  const currentEventList = Array.isArray(parsed.eventList) ? parsed.eventList : [];

  if (!hasEvent(currentEventList, createSpec.eventType, createSpec.eventNum)) {
    yyText = insertJsonArrayItem(yyText, "eventList", JSON.stringify(createSpec.entry));
  }
  if (!hasEvent(currentEventList, drawSpec.eventType, drawSpec.eventNum)) {
    yyText = insertJsonArrayItem(yyText, "eventList", JSON.stringify(drawSpec.entry));
  }

  if (yyText !== vars.raw) {
    checkGmYyWrite(yyPath, yyText);
    changes.set(yyPath, yyText);
  }

  const createPath = assertSafeProjectPath(path.join(objDir, createSpec.fileName));
  const existingCreate = fs.existsSync(createPath) ? fs.readFileSync(createPath, "utf8") : "";
  const nextCreate = mergeCreateCode(existingCreate);
  if (!fs.existsSync(createPath) || nextCreate !== existingCreate) {
    changes.set(createPath, nextCreate);
  }

  const drawPath = assertSafeProjectPath(path.join(objDir, drawSpec.fileName));
  const existingDraw = fs.existsSync(drawPath) ? fs.readFileSync(drawPath, "utf8") : "";
  const nextDraw = mergeDrawCode(existingDraw);
  if (!fs.existsSync(drawPath) || nextDraw !== existingDraw) {
    changes.set(drawPath, nextDraw);
  }

  for (const [dest, data] of changes) {
    if (dest.endsWith(".yy") && typeof data === "string") checkGmYyWrite(dest, data);
  }

  const saved = commit(projectRoot, changes);
  const meta = extractObject3dMeta(projectRoot, objectName, assertSafeProjectPath);
  return {
    ...saved,
    runtimeInstalled,
    ...meta,
    updatedEvents: [
      { fileName: createSpec.fileName, code: nextCreate },
      { fileName: drawSpec.fileName, code: nextDraw }
    ]
  };
}

export function updateObject3dModel({
  projectRoot,
  objectName,
  modelName,
  collider,
  assertSafeProjectPath
}) {
  const vars = collectObjectVariables(projectRoot, objectName, assertSafeProjectPath);
  const hasModel = vars.resolved.some((item) => item.name === "model");
  if (!hasModel) {
    throw httpError(400, "먼저 오브젝트를 3D 오브젝트로 전환하세요.");
  }

  let yyText = vars.raw;
  let workingVars = vars;

  if (modelName !== undefined) {
    const cleanModel = modelName === null || String(modelName).trim() === ""
      ? ""
      : validateModelName(String(modelName).trim());
    yyText = upsertPropertyValue(yyText, workingVars, "model", cleanModel);
    workingVars = {
      ...workingVars,
      properties: parseGmJson(yyText).properties ?? []
    };
  }

  if (collider !== undefined) {
    const cleanCollider = String(collider);
    if (!VALID_COLLIDERS.has(cleanCollider)) {
      throw httpError(400, "collider는 none, aabb, mesh 중 하나여야 합니다.");
    }
    if (workingVars.resolved.some((item) => item.name === "collider")) {
      yyText = upsertPropertyValue(yyText, workingVars, "collider", cleanCollider);
    }
  }

  if (yyText !== vars.raw) {
    checkGmYyWrite(vars.yyPath, yyText);
    commit(projectRoot, new Map([[vars.yyPath, yyText]]));
  }
  return extractObject3dMeta(projectRoot, objectName, assertSafeProjectPath);
}
