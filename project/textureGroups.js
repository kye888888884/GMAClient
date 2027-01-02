import fs from "node:fs";
import path from "node:path";
import { commit } from "./backupManager.js";
import { parseGmJson } from "./gmYySchema.js";

const DEFAULT_GROUP = "Default";
export const DEFAULT_3D_TEXTURE_GROUP = "Textures3D";
const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESOURCE_KINDS = [
  { type: "GMSprite", kind: "sprite", dir: "sprites" },
  { type: "GMTileSet", kind: "tileset", dir: "tilesets" },
  { type: "GMFont", kind: "font", dir: "fonts" }
];
const GROUP_KEY_ORDER = [
  "$GMTextureGroup",
  "%Name",
  "autocrop",
  "border",
  "compressFormat",
  "customOptions",
  "directory",
  "groupParent",
  "isScaled",
  "loadType",
  "mipsToGenerate",
  "name",
  "resourceType",
  "resourceVersion",
  "targets"
];

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function defaultGroupObject(name = DEFAULT_GROUP) {
  return {
    $GMTextureGroup: "",
    "%Name": name,
    autocrop: true,
    border: 2,
    compressFormat: "bz2",
    customOptions: "",
    directory: "",
    groupParent: null,
    isScaled: true,
    loadType: "default",
    mipsToGenerate: 0,
    name,
    resourceType: "GMTextureGroup",
    resourceVersion: "2.0",
    targets: -1
  };
}

function default3dGroupObject(name = DEFAULT_3D_TEXTURE_GROUP) {
  return orderGroupObject({
    $GMTextureGroup: "",
    "%Name": name,
    autocrop: false,
    border: 2,
    compressFormat: "bz2",
    customOptions: "",
    directory: "",
    groupParent: null,
    isScaled: false,
    loadType: "default",
    mipsToGenerate: 4,
    name,
    resourceType: "GMTextureGroup",
    resourceVersion: "2.0",
    targets: -1
  });
}

function orderGroupObject(group) {
  const out = {};
  for (const key of GROUP_KEY_ORDER) {
    if (Object.hasOwn(group, key)) out[key] = group[key];
  }
  for (const [key, value] of Object.entries(group)) {
    if (!Object.hasOwn(out, key)) out[key] = value;
  }
  return out;
}

function validateGroupName(name) {
  const value = String(name ?? "").trim();
  if (!VALID_NAME.test(value)) {
    throw httpError(400, "그룹 이름은 영문/밑줄로 시작하고 영문, 숫자, 밑줄만 사용해 64자 이내로 입력하세요.");
  }
  return value;
}

function normalizeParent(value, selfName, allGroups) {
  if (value === null || value === undefined || value === "") return null;
  const parentName = typeof value === "object" ? String(value.name ?? "").trim() : String(value).trim();
  if (!parentName) return null;
  if (parentName === selfName) {
    throw httpError(400, "자기 자신을 부모 Texture Group으로 지정할 수 없습니다.");
  }
  const byName = new Map(allGroups.map((g) => [g.name, g]));
  if (!byName.has(parentName)) {
    throw httpError(400, `부모 Texture Group "${parentName}"을(를) 찾을 수 없습니다.`);
  }
  const visited = new Set([selfName]);
  let cursor = parentName;
  while (cursor) {
    if (visited.has(cursor)) {
      throw httpError(400, "Texture Group 부모 관계에 순환 참조가 발생합니다.");
    }
    visited.add(cursor);
    const parentObj = byName.get(cursor)?.groupParent;
    cursor = parentObj && typeof parentObj === "object" ? parentObj.name : null;
  }
  return { name: parentName, path: `texturegroups/${parentName}` };
}

function applyGroupSettings(base, settings, name, allGroups) {
  const next = { ...base, $GMTextureGroup: base.$GMTextureGroup ?? "", "%Name": name, name, resourceType: "GMTextureGroup", resourceVersion: base.resourceVersion ?? "2.0" };
  if (settings && typeof settings === "object") {
    if (Object.hasOwn(settings, "autocrop")) {
      if (typeof settings.autocrop !== "boolean") throw httpError(400, "autocrop 값은 boolean이어야 합니다.");
      next.autocrop = settings.autocrop;
    }
    if (Object.hasOwn(settings, "isScaled")) {
      if (typeof settings.isScaled !== "boolean") throw httpError(400, "isScaled 값은 boolean이어야 합니다.");
      next.isScaled = settings.isScaled;
    }
    if (Object.hasOwn(settings, "border")) {
      const border = Number(settings.border);
      if (!Number.isInteger(border) || border < 0 || border > 64) {
        throw httpError(400, "border는 0~64 사이의 정수여야 합니다.");
      }
      next.border = border;
    }
    if (Object.hasOwn(settings, "mipsToGenerate")) {
      if (typeof settings.mipsToGenerate === "boolean") {
        next.mipsToGenerate = settings.mipsToGenerate ? 1 : 0;
      } else {
        const mips = Number(settings.mipsToGenerate);
        if (!Number.isInteger(mips) || mips < 0 || mips > 16) {
          throw httpError(400, "mipsToGenerate는 0~16 사이의 정수여야 합니다.");
        }
        next.mipsToGenerate = mips;
      }
    }
    if (Object.hasOwn(settings, "compressFormat")) {
      const fmt = String(settings.compressFormat ?? "").trim();
      if (!fmt || fmt.length > 64) throw httpError(400, "유효하지 않은 compressFormat입니다.");
      next.compressFormat = fmt;
    }
    if (Object.hasOwn(settings, "loadType")) {
      const lt = String(settings.loadType ?? "").trim();
      if (!lt || lt.length > 64) throw httpError(400, "유효하지 않은 loadType입니다.");
      next.loadType = lt;
    }
    if (Object.hasOwn(settings, "directory")) {
      next.directory = String(settings.directory ?? "");
    }
    if (Object.hasOwn(settings, "customOptions")) {
      next.customOptions = String(settings.customOptions ?? "");
    }
    if (Object.hasOwn(settings, "groupParent")) {
      next.groupParent = normalizeParent(settings.groupParent, name, allGroups);
    }
    if (Object.hasOwn(settings, "targets")) {
      const targets = Number(settings.targets);
      if (!Number.isSafeInteger(targets)) throw httpError(400, "유효하지 않은 targets 값입니다.");
      next.targets = targets;
    }
  }
  return orderGroupObject(next);
}

function replaceTextureGroupId(rawText, groupName, gmCli) {
  const ref = { name: groupName, path: `texturegroups/${groupName}` };
  const pattern = /"textureGroupId"\s*:\s*(?:null|\{[^{}]*\})/;
  let updated;
  if (pattern.test(rawText)) {
    updated = rawText.replace(
      pattern,
      `"textureGroupId":{\n    "name":"${groupName}",\n    "path":"texturegroups/${groupName}",\n  }`
    );
  } else {
    updated = gmCli.replaceYyProperty(rawText, "textureGroupId", JSON.stringify(ref));
  }
  const before = parseGmJson(rawText);
  const after = parseGmJson(updated);
  if (JSON.stringify({ ...before, textureGroupId: ref }) !== JSON.stringify(after)) {
    throw httpError(409, "리소스 원본 구조를 안전하게 보존할 수 없습니다.");
  }
  return updated;
}

function assertYypTextureGroupsRoundTrip(rawYyp, updatedYyp, expectedGroups) {
  const before = parseGmJson(rawYyp);
  const after = parseGmJson(updatedYyp);
  if (JSON.stringify({ ...before, TextureGroups: expectedGroups }) !== JSON.stringify(after)) {
    throw httpError(409, ".yyp 원본 구조를 안전하게 보존할 수 없습니다.");
  }
}

function readTextureGroups(yypPath) {
  const raw = fs.readFileSync(yypPath, "utf8");
  const parsed = parseGmJson(raw);
  const groups = Array.isArray(parsed.TextureGroups) && parsed.TextureGroups.length
    ? parsed.TextureGroups.map((g) => orderGroupObject({ ...g }))
    : [defaultGroupObject(DEFAULT_GROUP)];
  return { raw, parsed, groups };
}

function scanAssets(projectRoot, yypParsed, assertSafeProjectPath) {
  const assets = [];
  const resources = Array.isArray(yypParsed.resources) ? yypParsed.resources : [];
  const spriteSizes = new Map();

  // Pass 1: collect sprite dimensions for tileset thumbnails/estimates too.
  for (const entry of resources) {
    const id = entry?.id;
    if (!id?.name || !id?.path) continue;
    const normPath = String(id.path).replaceAll("\\", "/");
    const spec = RESOURCE_KINDS.find((item) => normPath.startsWith(item.dir + "/"));
    if (!spec) continue;
    const absPath = path.join(projectRoot, normPath);
    try { assertSafeProjectPath(absPath); } catch { continue; }
    if (!fs.existsSync(absPath)) continue;
    let parsed;
    try { parsed = parseGmJson(fs.readFileSync(absPath, "utf8")); } catch { continue; }
    if (parsed.resourceType !== spec.type) continue;
    const mtime = Math.floor(fs.statSync(absPath).mtimeMs);
    const textureGroup = parsed.textureGroupId?.name || DEFAULT_GROUP;
    const item = {
      kind: spec.kind,
      name: parsed.name || id.name,
      path: normPath,
      textureGroup,
      mtime
    };
    if (spec.kind === "sprite") {
      const width = Number(parsed.width) || 0;
      const height = Number(parsed.height) || 0;
      const frameCount = Array.isArray(parsed.frames) ? Math.max(1, parsed.frames.length) : 1;
      item.width = width;
      item.height = height;
      item.frameCount = frameCount;
      item.for3d = parsed.For3D === true;
      item.estimatedPixels = width * height * frameCount;
      item.estimatedBytes = item.estimatedPixels * 4;
      item.thumbUrl = `/local/sprites/${encodeURIComponent(item.name)}/frame/0?v=${mtime}`;
      spriteSizes.set(item.name, { width, height, mtime });
    } else if (spec.kind === "tileset") {
      item.tileWidth = Number(parsed.tileWidth) || 0;
      item.tileHeight = Number(parsed.tileHeight) || 0;
      item.spriteName = parsed.spriteId?.name || null;
      item.estimatedPixels = 0;
      item.estimatedBytes = 0;
    } else if (spec.kind === "font") {
      item.fontName = parsed.fontName || "";
      item.size = Number(parsed.size) || 0;
      item.estimatedPixels = 0;
      item.estimatedBytes = 0;
    }
    assets.push(item);
  }

  // Pass 2: enrich tilesets with backing sprite thumbnail/size if available.
  for (const item of assets) {
    if (item.kind === "tileset" && item.spriteName && spriteSizes.has(item.spriteName)) {
      const sp = spriteSizes.get(item.spriteName);
      item.width = sp.width;
      item.height = sp.height;
      item.thumbUrl = `/local/sprites/${encodeURIComponent(item.spriteName)}/frame/0?v=${sp.mtime}`;
      item.estimatedPixels = sp.width * sp.height;
      item.estimatedBytes = item.estimatedPixels * 4;
    }
  }

  assets.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  return assets;
}

export function registerTextureGroups(router, ctx) {
  const { projectRoot, requireProjectYyp, assertSafeProjectPath, gmCli, invalidateCaches } = ctx;

  function loadContext() {
    const yypPath = requireProjectYyp();
    assertSafeProjectPath(yypPath);
    const { raw, parsed, groups } = readTextureGroups(yypPath);
    const assets = scanAssets(projectRoot, parsed, assertSafeProjectPath);
    return { yypPath, raw, parsed, groups, assets };
  }

  function findAssetPath(assets, reqAsset) {
    const kind = String(reqAsset?.kind ?? "");
    const name = String(reqAsset?.name ?? "");
    const match = assets.find((a) => a.kind === kind && a.name === name);
    if (!match) throw httpError(404, `리소스를 찾을 수 없습니다: ${kind}/${name}`);
    const absPath = path.join(projectRoot, match.path);
    assertSafeProjectPath(absPath);
    return { asset: match, absPath };
  }

  router.get("/local/texture-groups", (_req, res) => {
    try {
      const { groups, assets } = loadContext();
      res.json({ ok: true, defaultGroup: DEFAULT_GROUP, groups, assets });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Texture Groups 조회 실패" });
    }
  });

  router.post("/local/texture-groups/ensure-3d", (_req, res) => {
    try {
      const { yypPath, raw, groups } = loadContext();
      const existing = groups.find((g) => g.name.toLowerCase() === DEFAULT_3D_TEXTURE_GROUP.toLowerCase());
      if (existing) {
        return res.json({ ok: true, group: existing, groups, created: false });
      }
      const created = default3dGroupObject(DEFAULT_3D_TEXTURE_GROUP);
      const nextGroups = [...groups, created];
      const updatedYyp = gmCli.replaceYyArrayProperty(raw, "TextureGroups", nextGroups);
      assertYypTextureGroupsRoundTrip(raw, updatedYyp, nextGroups);
      commit(projectRoot, new Map([[yypPath, updatedYyp]]));
      invalidateCaches?.();
      res.status(201).json({ ok: true, group: created, groups: nextGroups, created: true });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "3D Texture Group 생성 실패" });
    }
  });

  router.post("/local/texture-groups", (req, res) => {
    try {
      const name = validateGroupName(req.body?.name);
      const { yypPath, raw, groups } = loadContext();
      if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
        throw httpError(409, `Texture Group "${name}"이(가) 이미 존재합니다.`);
      }
      const copyFrom = req.body?.copyFrom ? String(req.body.copyFrom) : null;
      const template = copyFrom ? groups.find((g) => g.name === copyFrom) : null;
      if (copyFrom && !template) {
        throw httpError(404, `복제할 Texture Group "${copyFrom}"을(를) 찾을 수 없습니다.`);
      }
      const base = template ? { ...template } : defaultGroupObject(name);
      const created = applyGroupSettings(base, req.body?.settings, name, [...groups, { ...base, name }]);
      const nextGroups = [...groups, created];
      const updatedYyp = gmCli.replaceYyArrayProperty(raw, "TextureGroups", nextGroups);
      assertYypTextureGroupsRoundTrip(raw, updatedYyp, nextGroups);
      const changes = new Map([[yypPath, updatedYyp]]);
      commit(projectRoot, changes);
      invalidateCaches?.();
      res.status(201).json({ ok: true, group: created, groups: nextGroups });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Texture Group 생성 실패" });
    }
  });

  router.patch("/local/texture-groups/:name", (req, res) => {
    try {
      const oldName = String(req.params.name ?? "");
      const { yypPath, raw, groups, assets } = loadContext();
      const index = groups.findIndex((g) => g.name === oldName);
      if (index < 0) throw httpError(404, `Texture Group "${oldName}"을(를) 찾을 수 없습니다.`);

      const renaming = req.body?.newName !== undefined && String(req.body.newName).trim() !== oldName;
      const targetName = renaming ? validateGroupName(req.body.newName) : oldName;
      if (renaming && oldName === DEFAULT_GROUP) {
        throw httpError(400, "Default Texture Group 이름은 변경할 수 없습니다.");
      }
      if (renaming && groups.some((g, i) => i !== index && g.name.toLowerCase() === targetName.toLowerCase())) {
        throw httpError(409, `Texture Group "${targetName}"이(가) 이미 존재합니다.`);
      }

      const workingGroups = groups.map((g, i) => {
        if (i === index) return { ...g, name: targetName, "%Name": targetName };
        if (renaming && g.groupParent?.name === oldName) {
          return { ...g, groupParent: { name: targetName, path: `texturegroups/${targetName}` } };
        }
        return g;
      });

      const updatedGroup = applyGroupSettings(workingGroups[index], req.body?.settings ?? req.body, targetName, workingGroups);
      workingGroups[index] = updatedGroup;

      const updatedYyp = gmCli.replaceYyArrayProperty(raw, "TextureGroups", workingGroups);
      assertYypTextureGroupsRoundTrip(raw, updatedYyp, workingGroups);

      const changes = new Map();
      const updatedSprites = [];
      let renamedAssets = 0;
      if (renaming) {
        for (const asset of assets) {
          if (asset.textureGroup !== oldName) continue;
          const absPath = path.join(projectRoot, asset.path);
          assertSafeProjectPath(absPath);
          const rawYy = fs.readFileSync(absPath, "utf8");
          changes.set(absPath, replaceTextureGroupId(rawYy, targetName, gmCli));
          renamedAssets++;
          if (asset.kind === "sprite") updatedSprites.push(absPath);
        }
      }
      changes.set(yypPath, updatedYyp);
      const result = commit(projectRoot, changes);
      invalidateCaches?.(updatedSprites);
      res.json({ ok: true, group: updatedGroup, groups: workingGroups, renamedAssets, changedFiles: result.changed });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Texture Group 수정 실패" });
    }
  });

  router.delete("/local/texture-groups/:name", (req, res) => {
    try {
      const targetName = String(req.params.name ?? "");
      if (targetName === DEFAULT_GROUP) {
        throw httpError(400, "Default Texture Group은 삭제할 수 없습니다.");
      }
      const { yypPath, raw, groups, assets } = loadContext();
      if (!groups.some((g) => g.name === targetName)) {
        throw httpError(404, `Texture Group "${targetName}"을(를) 찾을 수 없습니다.`);
      }
      const nextGroups = groups
        .filter((g) => g.name !== targetName)
        .map((g) => g.groupParent?.name === targetName ? orderGroupObject({ ...g, groupParent: null }) : g);
      if (!nextGroups.some((g) => g.name === DEFAULT_GROUP)) {
        nextGroups.unshift(defaultGroupObject(DEFAULT_GROUP));
      }
      const updatedYyp = gmCli.replaceYyArrayProperty(raw, "TextureGroups", nextGroups);
      assertYypTextureGroupsRoundTrip(raw, updatedYyp, nextGroups);

      const changes = new Map();
      const updatedSprites = [];
      let movedAssets = 0;
      for (const asset of assets) {
        if (asset.textureGroup !== targetName) continue;
        const absPath = path.join(projectRoot, asset.path);
        assertSafeProjectPath(absPath);
        const rawYy = fs.readFileSync(absPath, "utf8");
        changes.set(absPath, replaceTextureGroupId(rawYy, DEFAULT_GROUP, gmCli));
        movedAssets++;
        if (asset.kind === "sprite") updatedSprites.push(absPath);
      }
      changes.set(yypPath, updatedYyp);
      commit(projectRoot, changes);
      invalidateCaches?.(updatedSprites);
      res.json({ ok: true, groups: nextGroups, movedAssets });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Texture Group 삭제 실패" });
    }
  });

  router.post("/local/texture-groups/:name/assets", (req, res) => {
    try {
      const targetName = String(req.params.name ?? "");
      const list = Array.isArray(req.body?.assets) ? req.body.assets : [];
      if (!list.length) throw httpError(400, "배정할 리소스를 선택하세요.");
      const { groups, assets } = loadContext();
      if (!groups.some((g) => g.name === targetName)) {
        throw httpError(404, `Texture Group "${targetName}"을(를) 찾을 수 없습니다.`);
      }
      const changes = new Map();
      const updatedSprites = [];
      const updated = [];
      for (const entry of list) {
        const { asset, absPath } = findAssetPath(assets, entry);
        if (asset.textureGroup === targetName) continue;
        const rawYy = fs.readFileSync(absPath, "utf8");
        changes.set(absPath, replaceTextureGroupId(rawYy, targetName, gmCli));
        updated.push({ kind: asset.kind, name: asset.name });
        if (asset.kind === "sprite") updatedSprites.push(absPath);
      }
      if (changes.size) {
        commit(projectRoot, changes);
        invalidateCaches?.(updatedSprites);
      }
      res.json({ ok: true, targetGroup: targetName, updated });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "리소스 배정 실패" });
    }
  });
}
