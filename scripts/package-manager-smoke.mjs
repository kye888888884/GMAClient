import { selectedProject } from "./selectedProject.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import express from "express";

import { createZip, readTarGz, readZip } from "../project/packages/archive.js";
import { registerPackageManager } from "../project/packages/routes.js";
import {
  exportLocalPackage,
  importPackageBufferIntoProject,
  inspectPackageBuffer,
  scanProjectExportables
} from "../project/packages/yymps.js";
import {
  deleteVaultPackage,
  listVaultPackages,
  readVaultPackage,
  savePackageToVault
} from "../project/packages/vault.js";
import {
  addPackageSource,
  duplicatePrefabAssetsIntoProject,
  fetchPackageDetail,
  getGmpmStatus,
  installGmpmPackage,
  listPackageSources,
  removePackageSource,
  repairMissingPrefabs,
  searchAllCatalogs,
  uninstallCachedPrefab,
  unlinkPrefabFromProject
} from "../project/packages/gmpm.js";
import { GmCliBridge } from "../project/gmCliBridge.js";
import { parseGmJson } from "../project/gmYySchema.js";
import { projectTemplate } from "../project/projectTemplate.js";
import { validateDocument } from "../project/mcpTools/registry.js";

function createTarGz(entries) {
  const blocks = [];
  for (const { path: filePath, data } of entries) {
    const content = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    const header = Buffer.alloc(512, 0);
    Buffer.from(filePath, "utf8").copy(header, 0, 0, 100);
    Buffer.from("0000644\0", "ascii").copy(header, 100);
    Buffer.from("0000000\0", "ascii").copy(header, 108);
    Buffer.from("0000000\0", "ascii").copy(header, 116);
    Buffer.from(content.length.toString(8).padStart(11, "0") + "\0", "ascii").copy(header, 124);
    Buffer.from(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", "ascii").copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // '0' regular file
    Buffer.from("ustar\0", "ascii").copy(header, 257);
    Buffer.from("00", "ascii").copy(header, 263);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    Buffer.from(sum.toString(8).padStart(6, "0") + "\0 ", "ascii").copy(header, 148);
    blocks.push(header);
    if (content.length > 0) {
      blocks.push(content);
      const rem = content.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

function makeAssertSafe(root) {
  const absRoot = path.resolve(root);
  return (target) => {
    const abs = path.resolve(target);
    if (abs !== absRoot && !abs.startsWith(absRoot + path.sep)) {
      throw new Error(`Unsafe path outside project: ${target}`);
    }
  };
}

function writeProjectScaffold(dir, name, extraUnknownKey = null) {
  fs.mkdirSync(dir, { recursive: true });
  const { project, order, room } = projectTemplate(name);
  if (extraUnknownKey) {
    project[extraUnknownKey] = { preserveMe: [1, 2, 3], flag: true };
  }
  const yypPath = path.join(dir, `${name}.yyp`);
  const orderPath = path.join(dir, `${name}.resource_order`);
  fs.writeFileSync(yypPath, JSON.stringify(project, null, 2) + "\n", "utf8");
  fs.writeFileSync(orderPath, JSON.stringify(order, null, 2) + "\n", "utf8");
  fs.mkdirSync(path.join(dir, "rooms", "Room1"), { recursive: true });
  fs.writeFileSync(path.join(dir, "rooms", "Room1", "Room1.yy"), JSON.stringify(room, null, 2) + "\n", "utf8");
  return { yypPath, orderPath };
}

function makeSampleSpriteYy(name, folderPath, texGroupName = "Default") {
  const frameId = "11111111-1111-4111-8111-111111111111";
  const layerId = "22222222-2222-4222-8222-222222222222";
  return {
    $GMSprite: "",
    "%Name": name,
    bboxMode: 0,
    bbox_bottom: 15,
    bbox_left: 0,
    bbox_right: 15,
    bbox_top: 0,
    collisionKind: 1,
    collisionTolerance: 0,
    DynamicTexturePage: false,
    edgeFiltering: false,
    For3D: false,
    frames: [
      { $GMSpriteFrame: "v1", "%Name": frameId, name: frameId, resourceType: "GMSpriteFrame", resourceVersion: "2.0" }
    ],
    gridX: 0,
    gridY: 0,
    height: 16,
    HTile: false,
    layers: [
      { $GMImageLayer: "", "%Name": layerId, blendMode: 0, displayName: "default", isLocked: false, name: layerId, opacity: 100, resourceType: "GMImageLayer", resourceVersion: "2.0", visible: true }
    ],
    name,
    nineSlice: null,
    origin: 0,
    parent: { name: folderPath.split("/").pop().replace(/\.yy$/, ""), path: folderPath },
    preMultiplyAlpha: false,
    resourceType: "GMSprite",
    resourceVersion: "2.0",
    sequence: {
      $GMSequence: "v1",
      "%Name": name,
      autoRecord: true,
      backdropHeight: 768,
      backdropImageOpacity: 0.5,
      backdropImagePath: "",
      backdropWidth: 1366,
      backdropXOffset: 0,
      backdropYOffset: 0,
      events: { $KeyframeStore: "", Keyframes: [], resourceType: "KeyframeStore<MessageEventKeyframe>", resourceVersion: "2.0" },
      eventStubScript: null,
      eventToFunction: {},
      length: 1,
      lockOrigin: false,
      moments: { $KeyframeStore: "", Keyframes: [], resourceType: "KeyframeStore<MomentsEventKeyframe>", resourceVersion: "2.0" },
      name,
      playback: 1,
      playbackSpeed: 30,
      playbackSpeedType: 0,
      resourceType: "GMSequence",
      resourceVersion: "2.0",
      showBackdrop: true,
      showBackdropImage: false,
      timeUnits: 1,
      tracks: [],
      visibleRange: null,
      volume: 1,
      xorigin: 0,
      yorigin: 0
    },
    swatchColours: null,
    swfPrecision: 0.5,
    textureGroupId: { name: texGroupName, path: `texturegroups/${texGroupName}` },
    type: 0,
    VTile: false,
    width: 16
  };
}

function makeSampleObjectYy(name, spriteName, folderPath) {
  return {
    $GMObject: "",
    "%Name": name,
    eventList: [
      { $GMEvent: "v1", "%Name": "", collisionObjectId: null, eventNum: 0, eventType: 0, isDnD: false, name: "", resourceType: "GMEvent", resourceVersion: "2.0" }
    ],
    managed: true,
    name,
    overriddenProperties: [],
    parent: { name: folderPath.split("/").pop().replace(/\.yy$/, ""), path: folderPath },
    parentObjectId: null,
    persistent: false,
    physicsAngularDamping: 0.1,
    physicsDensity: 0.5,
    physicsFriction: 0.2,
    physicsGroup: 1,
    physicsKinematic: false,
    physicsLinearDamping: 0.1,
    physicsObject: false,
    physicsRestitution: 0.1,
    physicsSensor: false,
    physicsShape: 1,
    physicsShapePoints: [],
    physicsStartAwake: true,
    properties: [],
    resourceType: "GMObject",
    resourceVersion: "2.0",
    solid: false,
    spriteId: spriteName ? { name: spriteName, path: `sprites/${spriteName}/${spriteName}.yy` } : null,
    spriteMaskId: null,
    visible: true
  };
}

function makeSampleScriptYy(name, folderPath) {
  return {
    $GMScript: "v1",
    "%Name": name,
    isCompatibility: false,
    isDnD: false,
    name,
    parent: { name: folderPath.split("/").pop().replace(/\.yy$/, ""), path: folderPath },
    resourceType: "GMScript",
    resourceVersion: "2.0"
  };
}

function makeSampleSoundYy(name, folderPath, audioGroupName = "audiogroup_default") {
  return {
    $GMSound: "",
    "%Name": name,
    audioGroupId: { name: audioGroupName, path: `audiogroups/${audioGroupName}` },
    bitDepth: 1,
    bitRate: 128,
    compression: 0,
    conversionMode: 0,
    duration: 0.25,
    name,
    parent: { name: folderPath.split("/").pop().replace(/\.yy$/, ""), path: folderPath },
    preload: false,
    resourceType: "GMSound",
    resourceVersion: "2.0",
    sampleRate: 44100,
    soundFile: `${name}.wav`,
    type: 0,
    volume: 1
  };
}

const selected = selectedProject({ optional: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gma-pkg-smoke-"));
const prevDataDir = process.env.GMA_DATA_DIR;
process.env.GMA_DATA_DIR = path.join(tmpRoot, "gma_data");

let mockServer = null;

try {
  // ===== TEST 1: ZIP & TAR.GZ codec + Windows tar.exe interop + security =====
  console.log("[1/7] Archive codec & security tests...");
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);
  const sampleZip = createZip([
    { path: "metadata.json", data: JSON.stringify({ ok: true, korean: "한글 테스트" }, null, 2) },
    { path: "sprites/spr_test/frame.png", data: pngMagic },
    { path: "scripts/scr_한글/scr_한글.gml", data: "/// @desc 한글 주석\nfunction hello() { return 42; }\n" }
  ]);
  const unpacked = readZip(sampleZip);
  assert.equal(unpacked.size, 3);
  assert.deepEqual(unpacked.get("sprites/spr_test/frame.png"), pngMagic);
  assert.equal(JSON.parse(unpacked.get("metadata.json").toString("utf8")).korean, "한글 테스트");

  // Verify Windows tar.exe can natively read our ZIP (strict PKZIP compatibility!)
  if (process.platform === "win32") {
    const zipFile = path.join(tmpRoot, "interop.zip");
    const extractDir = path.join(tmpRoot, "interop_out");
    fs.writeFileSync(zipFile, sampleZip);
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync("tar.exe", ["-xf", zipFile, "-C", extractDir]);
    assert.deepEqual(fs.readFileSync(path.join(extractDir, "sprites", "spr_test", "frame.png")), pngMagic);
  }

  // Reject path traversal on createZip & readTarGz
  assert.throws(() => createZip([{ path: "../escape.txt", data: "bad" }]), /유효하지 않은 ZIP 경로/);
  const evilTar = createTarGz([{ path: "../../evil.txt", data: "nope" }]);
  assert.throws(() => readTarGz(evilTar), /허용되지 않는 TAR 경로/);

  // Reject CRC mismatch
  const corruptedZip = Buffer.from(sampleZip);
  const metaOffset = corruptedZip.indexOf(Buffer.from("korean"));
  if (metaOffset > 0) corruptedZip[metaOffset] ^= 0xff;
  assert.throws(() => readZip(corruptedZip));

  // ===== TEST 2: Export .yymps from Source Project & Verify Official Schema =====
  console.log("[2/7] .yymps export & GameMaker schema validation...");
  const srcDir = path.join(tmpRoot, "SourceProject");
  const { yypPath: srcYyp, orderPath: srcOrder } = writeProjectScaffold(srcDir, "SourceProject");
  const srcAssert = makeAssertSafe(srcDir);

  // Add custom TextureGroup, AudioGroup, nested Folders, Sprite, Object, Script, Sound, IncludedFile
  const srcYypObj = parseGmJson(fs.readFileSync(srcYyp, "utf8"));
  srcYypObj.Folders.push(
    { $GMFolder: "", "%Name": "HeroKit", folderPath: "folders/Sprites/HeroKit.yy", name: "HeroKit", resourceType: "GMFolder", resourceVersion: "2.0" },
    { $GMFolder: "", "%Name": "HeroKit", folderPath: "folders/Objects/HeroKit.yy", name: "HeroKit", resourceType: "GMFolder", resourceVersion: "2.0" }
  );
  srcYypObj.TextureGroups.push({
    $GMTextureGroup: "", "%Name": "tex_hero", autocrop: true, border: 2, compressFormat: "bz2", customOptions: "",
    directory: "", groupParent: null, isScaled: true, loadType: "default", mipsToGenerate: 0, name: "tex_hero",
    resourceType: "GMTextureGroup", resourceVersion: "2.0", targets: -1
  });
  srcYypObj.AudioGroups.push({
    $GMAudioGroup: "v1", "%Name": "aud_sfx", exportDir: "", name: "aud_sfx", resourceType: "GMAudioGroup", resourceVersion: "2.0", targets: -1
  });
  srcYypObj.resources.push(
    { id: { name: "sprHero", path: "sprites/sprHero/sprHero.yy" } },
    { id: { name: "objHero", path: "objects/objHero/objHero.yy" } },
    { id: { name: "scrHeroUtil", path: "scripts/scrHeroUtil/scrHeroUtil.yy" } },
    { id: { name: "sndJump", path: "sounds/sndJump/sndJump.yy" } }
  );
  srcYypObj.IncludedFiles.push({
    $GMIncludedFile: "", "%Name": "hero_cfg.json", CopyToMask: -1, filePath: "datafiles/config",
    name: "hero_cfg.json", resourceType: "GMIncludedFile", resourceVersion: "2.0"
  });
  fs.writeFileSync(srcYyp, JSON.stringify(srcYypObj, null, 2) + "\n", "utf8");

  fs.mkdirSync(path.join(srcDir, "sprites", "sprHero", "layers", "11111111-1111-4111-8111-111111111111"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "sprites", "sprHero", "sprHero.yy"), JSON.stringify(makeSampleSpriteYy("sprHero", "folders/Sprites/HeroKit.yy", "tex_hero"), null, 2));
  fs.writeFileSync(path.join(srcDir, "sprites", "sprHero", "11111111-1111-4111-8111-111111111111.png"), pngMagic);
  fs.writeFileSync(path.join(srcDir, "sprites", "sprHero", "layers", "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222.png"), pngMagic);

  fs.mkdirSync(path.join(srcDir, "objects", "objHero"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "objects", "objHero", "objHero.yy"), JSON.stringify(makeSampleObjectYy("objHero", "sprHero", "folders/Objects/HeroKit.yy"), null, 2));
  fs.writeFileSync(path.join(srcDir, "objects", "objHero", "Create_0.gml"), "hp = 100;\n");

  fs.mkdirSync(path.join(srcDir, "scripts", "scrHeroUtil"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "scripts", "scrHeroUtil", "scrHeroUtil.yy"), JSON.stringify(makeSampleScriptYy("scrHeroUtil", "folders/Scripts.yy"), null, 2));
  fs.writeFileSync(path.join(srcDir, "scripts", "scrHeroUtil", "scrHeroUtil.gml"), "function hero_heal(v) { return v + 10; }\n");

  fs.mkdirSync(path.join(srcDir, "sounds", "sndJump"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "sounds", "sndJump", "sndJump.yy"), JSON.stringify(makeSampleSoundYy("sndJump", "folders/Sounds.yy", "aud_sfx"), null, 2));
  fs.writeFileSync(path.join(srcDir, "sounds", "sndJump", "sndJump.wav"), Buffer.from("RIFFDATA"));

  fs.mkdirSync(path.join(srcDir, "datafiles", "config"), { recursive: true });
  fs.writeFileSync(path.join(srcDir, "datafiles", "config", "hero_cfg.json"), '{"speed":5}\n');

  const exportables = scanProjectExportables(srcDir, srcYyp, srcAssert);
  assert.equal(exportables.resources.length, 5); // Room1 + 4 added
  const objInfo = exportables.resources.find((r) => r.key === "objects/objHero");
  assert.ok(objInfo.deps.includes("sprites/sprHero"), "objHero should detect sprHero dependency");

  const pkgA = exportLocalPackage({
    projectRoot: srcDir,
    yypPath: srcYyp,
    resourceOrderPath: srcOrder,
    assertSafeProjectPath: srcAssert,
    resources: ["sprites/sprHero", "objects/objHero", "sounds/sndJump"],
    includedFiles: ["datafiles/config/hero_cfg.json"],
    metadata: {
      display_name: "Hero Starter Kit",
      package_id: "com.test.hero_kit",
      version: "1.0.0",
      publisher: "TestStudio",
      description: "Hero sprite, object, sound, config"
    }
  });
  assert.equal(pkgA.resourceCount, 3);
  assert.equal(pkgA.includedFileCount, 1);

  const pkgAZip = readZip(pkgA.buffer);
  const metaA = parseGmJson(pkgAZip.get("metadata.json").toString("utf8"));
  assert.equal(metaA.package_id, "com.test.hero_kit");
  assert.equal(metaA.display_name, "Hero Starter Kit");
  assert.equal(metaA.package_type, "asset");
  assert.equal(metaA.version, "1.0.0");

  const miniYypA = parseGmJson(pkgAZip.get("com.test.hero_kit.yyp").toString("utf8"));
  validateDocument("com.test.hero_kit.yyp", miniYypA);
  assert.equal(miniYypA.resources.length, 3);
  assert.ok(miniYypA.Folders.some((f) => f.folderPath === "folders/Sprites.yy"), "Ancestor folder Sprites.yy must be included");
  assert.ok(miniYypA.Folders.some((f) => f.folderPath === "folders/Sprites/HeroKit.yy"));

  const pkgB = exportLocalPackage({
    projectRoot: srcDir,
    yypPath: srcYyp,
    resourceOrderPath: srcOrder,
    assertSafeProjectPath: srcAssert,
    resources: ["scripts/scrHeroUtil"],
    metadata: { display_name: "Hero Utils", package_id: "com.test.hero_utils", version: "2.1.0" }
  });

  // ===== TEST 3: Multi-Package Import, Group Remapping, Conflict Rename & Lossless .yyp =====
  console.log("[3/7] Multi-package import, group remapping, rename cross-refs & lossless .yyp...");
  const dstDir = path.join(tmpRoot, "TargetProject");
  const { yypPath: dstYyp, orderPath: dstOrder } = writeProjectScaffold(dstDir, "TargetProject", "CustomUnknownMeta");
  const dstAssert = makeAssertSafe(dstDir);
  const dstCli = new GmCliBridge(dstDir, dstYyp);

  const inspectA = inspectPackageBuffer(pkgA.buffer, { fileName: pkgA.fileName, projectRoot: dstDir, yypPath: dstYyp });
  assert.equal(inspectA.conflictCount, 0);
  assert.ok(inspectA.resources.find((r) => r.name === "sprHero").warnings.some((w) => w.includes("tex_hero")));

  // Import Package A + Package B sequentially
  const impA = importPackageBufferIntoProject({
    projectRoot: dstDir, yypPath: dstYyp, resourceOrderPath: dstOrder, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    archiveBuffer: pkgA.buffer, fileName: pkgA.fileName, conflictPolicy: "skip", remapMissingGroups: true
  });
  assert.equal(impA.imported.length, 3);
  assert.equal(impA.includedFiles.length, 1);
  assert.equal(impA.remappedGroups.length, 2); // tex_hero -> Default, aud_sfx -> audiogroup_default

  const impB = importPackageBufferIntoProject({
    projectRoot: dstDir, yypPath: dstYyp, resourceOrderPath: dstOrder, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    archiveBuffer: pkgB.buffer, fileName: pkgB.fileName, conflictPolicy: "skip", targetFolderPrefix: "Vendor/Hero"
  });
  assert.equal(impB.imported.length, 1);

  // Validate target .yyp lossless preservation + valid imported .yy schemas
  const dstYypParsed = parseGmJson(fs.readFileSync(dstYyp, "utf8"));
  validateDocument("TargetProject.yyp", dstYypParsed);
  assert.deepEqual(dstYypParsed.CustomUnknownMeta, { preserveMe: [1, 2, 3], flag: true }, "Unknown .yyp field must be preserved losslessly");
  assert.equal(dstYypParsed.resources.length, 5); // Room1 + 3 from A + 1 from B
  assert.ok(dstYypParsed.Folders.some((f) => f.folderPath === "folders/Vendor/Hero/Scripts.yy"));

  const importedSpr = parseGmJson(fs.readFileSync(path.join(dstDir, "sprites", "sprHero", "sprHero.yy"), "utf8"));
  validateDocument("sprites/sprHero/sprHero.yy", importedSpr);
  assert.equal(importedSpr.textureGroupId.name, "Default", "Missing textureGroupId must remap to Default");
  assert.deepEqual(fs.readFileSync(path.join(dstDir, "sprites", "sprHero", "11111111-1111-4111-8111-111111111111.png")), pngMagic);

  const importedSnd = parseGmJson(fs.readFileSync(path.join(dstDir, "sounds", "sndJump", "sndJump.yy"), "utf8"));
  validateDocument("sounds/sndJump/sndJump.yy", importedSnd);
  assert.equal(importedSnd.audioGroupId.name, "audiogroup_default", "Missing audioGroupId must remap to audiogroup_default");

  // Re-import A with conflictPolicy="skip"
  const impASkip = importPackageBufferIntoProject({
    projectRoot: dstDir, yypPath: dstYyp, resourceOrderPath: dstOrder, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    archiveBuffer: pkgA.buffer, fileName: pkgA.fileName, conflictPolicy: "skip"
  });
  assert.equal(impASkip.changedFiles, 0);
  assert.equal(impASkip.skipped.length, 4);

  // Re-import A with conflictPolicy="rename" -> verify cross-reference update objHero_2 -> sprHero_2!
  const impARename = importPackageBufferIntoProject({
    projectRoot: dstDir, yypPath: dstYyp, resourceOrderPath: dstOrder, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    archiveBuffer: pkgA.buffer, fileName: pkgA.fileName, conflictPolicy: "rename"
  });
  assert.equal(impARename.renamed.length, 3);
  const renamedObj = parseGmJson(fs.readFileSync(path.join(dstDir, "objects", "objHero_2", "objHero_2.yy"), "utf8"));
  validateDocument("objects/objHero_2/objHero_2.yy", renamedObj);
  assert.equal(renamedObj.spriteId.name, "sprHero_2", "Renamed object must update its spriteId cross-reference");
  assert.equal(renamedObj.spriteId.path, "sprites/sprHero_2/sprHero_2.yy");
  const renamedSnd = parseGmJson(fs.readFileSync(path.join(dstDir, "sounds", "sndJump_2", "sndJump_2.yy"), "utf8"));
  assert.equal(renamedSnd.soundFile, "sndJump_2.wav");
  assert.ok(fs.existsSync(path.join(dstDir, "sounds", "sndJump_2", "sndJump_2.wav")));

  // ===== TEST 4: Local Vault save / dedupe / list / delete =====
  console.log("[4/7] Local Package Vault tests...");
  const saved1 = savePackageToVault(pkgA.buffer, pkgA.fileName);
  assert.equal(saved1.deduplicated, false);
  const savedDup = savePackageToVault(pkgA.buffer, pkgA.fileName);
  assert.equal(savedDup.deduplicated, true);
  assert.equal(savedDup.item.id, saved1.item.id);
  const saved2 = savePackageToVault(pkgB.buffer, pkgB.fileName);
  assert.equal(listVaultPackages().length, 2);
  assert.deepEqual(readVaultPackage(saved1.item.id).buffer, pkgA.buffer);
  deleteVaultPackage(saved2.item.id);
  assert.equal(listVaultPackages().length, 1);

  // ===== TEST 5: Mock GMPM Registry (Verdaccio API + .tgz Prefab + Integrity + Upgrade + Repair + Duplicate) =====
  console.log("[5/7] GMPM registry, ForcedPrefabProjectReferences, repair & duplicate tests...");
  const makePrefabTarball = (pkgName, version, scriptName) => {
    const dirBase = `${pkgName}-${version}`;
    const prefabYyp = {
      $GMProject: "v1",
      "%Name": dirBase,
      AudioGroups: [],
      configs: { children: [], name: "Default" },
      defaultScriptType: 1,
      Folders: [{ $GMFolder: "", "%Name": "Scripts", folderPath: "folders/Scripts.yy", name: "Scripts", resourceType: "GMFolder", resourceVersion: "2.0" }],
      ForcedPrefabProjectReferences: [],
      IncludedFiles: [],
      isEcma: false,
      LibraryEmitters: [],
      MetaData: { IDEVersion: "2026.1.1.34" },
      name: dirBase,
      resources: [{ id: { name: scriptName, path: `scripts/${scriptName}/${scriptName}.yy` } }],
      resourceType: "GMProject",
      resourceVersion: "2.0",
      RoomOrderNodes: [],
      templateType: null,
      TextureGroups: []
    };
    const tar = createTarGz([
      {
        path: "package/package.json",
        data: JSON.stringify({ name: pkgName, version, description: "Mock GMPM Prefab", gm: { displayName: "Mock Prefab", destination: "prefabs" } })
      },
      { path: `package/${dirBase}.yyp`, data: JSON.stringify(prefabYyp, null, 2) },
      { path: `package/scripts/${scriptName}/${scriptName}.yy`, data: JSON.stringify(makeSampleScriptYy(scriptName, "folders/Scripts.yy"), null, 2) },
      { path: `package/scripts/${scriptName}/${scriptName}.gml`, data: `function ${scriptName}() { return "${version}"; }\n` }
    ]);
    const shasum = createHash("sha1").update(tar).digest("hex");
    const integrity = "sha512-" + createHash("sha512").update(tar).digest("base64");
    return { tar, shasum, integrity };
  };

  const t100 = makePrefabTarball("io.gamemaker.mockfx", "1.0.0", "scr_mock_fx");
  const t110 = makePrefabTarball("io.gamemaker.mockfx", "1.1.0", "scr_mock_fx");

  mockServer = http.createServer((req, res) => {
    const host = `http://127.0.0.1:${mockServer.address().port}`;
    if (req.url === "/-/verdaccio/data/packages") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify([
        { name: "io.gamemaker.mockfx", version: "1.1.0", description: "Mock FX prefab", gm: { displayName: "Mock FX", destination: "prefabs" } }
      ]));
      return;
    }
    if (req.url === "/io.gamemaker.mockfx") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        name: "io.gamemaker.mockfx",
        description: "Mock FX prefab",
        "dist-tags": { latest: "1.1.0" },
        versions: {
          "1.0.0": { name: "io.gamemaker.mockfx", version: "1.0.0", gm: { displayName: "Mock FX", destination: "prefabs" }, dist: { tarball: `${host}/tar/1.0.0.tgz`, shasum: t100.shasum, integrity: t100.integrity } },
          "1.1.0": { name: "io.gamemaker.mockfx", version: "1.1.0", gm: { displayName: "Mock FX", destination: "prefabs" }, dist: { tarball: `${host}/tar/1.1.0.tgz`, shasum: t110.shasum, integrity: t110.integrity } }
        }
      }));
      return;
    }
    if (req.url === "/tar/1.0.0.tgz") { res.writeHead(200); res.end(t100.tar); return; }
    if (req.url === "/tar/1.1.0.tgz") { res.writeHead(200); res.end(t110.tar); return; }
    res.writeHead(404); res.end("Not found");
  });
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}`;

  // Disable builtin remote source during offline test and add mock registry
  const mockSource = addPackageSource({ name: "Mock GMPM", url: mockUrl, type: "registry" });
  assert.ok(listPackageSources().some((s) => s.id === mockSource.id));

  const cat = await searchAllCatalogs({ sourceId: mockSource.id, refresh: true });
  assert.equal(cat.packages.length, 1);
  assert.equal(cat.packages[0].name, "io.gamemaker.mockfx");

  const det = await fetchPackageDetail({ sourceId: mockSource.id, name: "io.gamemaker.mockfx" });
  assert.equal(det.latestVersion, "1.1.0");
  assert.equal(det.versions.length, 2);

  // Install 1.0.0 into project scope and link in ForcedPrefabProjectReferences
  const inst1 = await installGmpmPackage({
    projectRoot: dstDir, yypPath: dstYyp, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    sourceId: mockSource.id, name: "io.gamemaker.mockfx", version: "1.0.0", scope: "project", linkToProject: true
  });
  assert.equal(inst1.ok, true);
  let afterLinkYyp = parseGmJson(fs.readFileSync(dstYyp, "utf8"));
  assert.deepEqual(afterLinkYyp.ForcedPrefabProjectReferences, [
    { link: "io.gamemaker.mockfx-1.0.0", name: "io.gamemaker.mockfx-1.0.0", path: "io.gamemaker.mockfx-1.0.0.yyp" }
  ]);
  assert.deepEqual(afterLinkYyp.CustomUnknownMeta, { preserveMe: [1, 2, 3], flag: true });

  // Upgrade to 1.1.0 -> must replace 1.0.0 in ForcedPrefabProjectReferences without duplicating!
  await installGmpmPackage({
    projectRoot: dstDir, yypPath: dstYyp, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    sourceId: mockSource.id, name: "io.gamemaker.mockfx", version: "1.1.0", scope: "project", linkToProject: true
  });
  afterLinkYyp = parseGmJson(fs.readFileSync(dstYyp, "utf8"));
  assert.equal(afterLinkYyp.ForcedPrefabProjectReferences.length, 1);
  assert.equal(afterLinkYyp.ForcedPrefabProjectReferences[0].name, "io.gamemaker.mockfx-1.1.0");

  // Simulate Missing Prefab by deleting extracted dir, verify detection + repair!
  fs.rmSync(path.join(dstDir, "prefabs", "io.gamemaker.mockfx-1.1.0"), { recursive: true, force: true });
  const missingStatus = await getGmpmStatus({ projectRoot: dstDir, yypPath: dstYyp, gmCli: null, assertSafeProjectPath: dstAssert });
  assert.equal(missingStatus.missingCount, 1);

  const repaired = await repairMissingPrefabs({
    projectRoot: dstDir, yypPath: dstYyp, assertSafeProjectPath: dstAssert, gmCli: null, scope: "project"
  });
  assert.ok(repaired.repaired.includes("io.gamemaker.mockfx-1.1.0"));
  assert.ok(fs.existsSync(path.join(dstDir, "prefabs", "io.gamemaker.mockfx-1.1.0", "io.gamemaker.mockfx-1.1.0.yyp")));

  // Duplicate prefab asset into project
  const dupRes = await duplicatePrefabAssetsIntoProject({
    projectRoot: dstDir, yypPath: dstYyp, resourceOrderPath: dstOrder, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    dirName: "io.gamemaker.mockfx-1.1.0", scope: "project", conflictPolicy: "skip"
  });
  assert.deepEqual(dupRes.imported, ["scripts/scr_mock_fx"]);
  assert.ok(fs.existsSync(path.join(dstDir, "scripts", "scr_mock_fx", "scr_mock_fx.gml")));

  // Uninstall & unlink
  await uninstallCachedPrefab({
    projectRoot: dstDir, yypPath: dstYyp, assertSafeProjectPath: dstAssert, gmCli: dstCli,
    dirName: "io.gamemaker.mockfx-1.1.0", scope: "project", unlink: true
  });
  const finalYyp = parseGmJson(fs.readFileSync(dstYyp, "utf8"));
  assert.equal(finalYyp.ForcedPrefabProjectReferences.length, 0);
  unlinkPrefabFromProject({ projectRoot: dstDir, yypPath: dstYyp, assertSafeProjectPath: dstAssert, gmCli: dstCli, name: "nonexistent" });
  removePackageSource(mockSource.id);

  // ===== TEST 6: Optional read-only export from the selected workspace =====
  console.log("[6/7] Selected project subset export", selected ? "round-trip..." : "skipped (no project)");
  if (selected) {
    const { rootPath: realRoot, yypPath: realYyp } = selected;
    const realExportables = scanProjectExportables(realRoot, realYyp, makeAssertSafe(realRoot));
    const sampleKeys = realExportables.resources.slice(0, 3).map((r) => r.key);
    assert.ok(sampleKeys.length > 0);
    const realPkg = exportLocalPackage({
      projectRoot: realRoot,
      yypPath: realYyp,
      resourceOrderPath: realYyp.replace(/\.yyp$/i, ".resource_order"),
      assertSafeProjectPath: makeAssertSafe(realRoot),
      resources: sampleKeys,
      metadata: { display_name: "Project Subset", package_id: "com.gma.project_subset", version: "1.0.0" }
    });
    const realInspect = inspectPackageBuffer(realPkg.buffer, { fileName: realPkg.fileName });
    assert.equal(realInspect.resources.length, sampleKeys.length);
    assert.ok(realInspect.resources.every((r) => r.valid), "All exported selected project resources must validate cleanly");
  }

  // ===== TEST 7: Express HTTP Route End-to-End (Export -> Vault -> Multipart Inspect/Import -> Batch Import) =====
  console.log("[7/7] Express HTTP routes end-to-end test...");
  const httpDir = path.join(tmpRoot, "HttpTargetProject");
  const { yypPath: httpYyp, orderPath: httpOrder } = writeProjectScaffold(httpDir, "HttpTargetProject");
  const httpAssert = makeAssertSafe(httpDir);
  const httpCli = new GmCliBridge(httpDir, httpYyp);
  let cacheInvalidated = 0;

  const apiApp = express();
  apiApp.use(express.json({ limit: "2mb" }));
  registerPackageManager(apiApp, {
    projectRoot: httpDir,
    requireProjectYyp: () => httpYyp,
    getProjectResourceOrderPath: () => httpOrder,
    assertSafeProjectPath: httpAssert,
    gmCli: httpCli,
    invalidateCaches: () => { cacheInvalidated += 1; }
  });
  const apiServer = await new Promise((resolve) => {
    const s = apiApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${apiServer.address().port}`;
    const expRes = await fetch(`${base}/local/packages/exportables`);
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.equal(expJson.ok, true);
    assert.equal(expJson.projectName, "HttpTargetProject");

    // Multipart inspect via HTTP
    const formInspect = new FormData();
    formInspect.append("file", new Blob([pkgA.buffer], { type: "application/zip" }), pkgA.fileName);
    const inspRes = await fetch(`${base}/local/packages/inspect`, { method: "POST", body: formInspect });
    assert.equal(inspRes.status, 200);
    const inspJson = await inspRes.json();
    assert.equal(inspJson.inspection.resources.length, 3);

    // Multipart import via HTTP (selecting only 2 of 3 resources!)
    const formImport = new FormData();
    formImport.append("file", new Blob([pkgA.buffer], { type: "application/zip" }), pkgA.fileName);
    formImport.append("selectedResources", JSON.stringify(["sprites/sprHero", "objects/objHero"]));
    formImport.append("selectedIncludedFiles", JSON.stringify(["datafiles/config/hero_cfg.json"]));
    formImport.append("conflictPolicy", "skip");
    formImport.append("saveToVault", "true");
    const impHttpRes = await fetch(`${base}/local/packages/import`, { method: "POST", body: formImport });
    assert.equal(impHttpRes.status, 200);
    const impHttpJson = await impHttpRes.json();
    assert.equal(impHttpJson.imported.length, 2);
    assert.equal(impHttpJson.includedFiles.length, 1);
    assert.ok(cacheInvalidated >= 1);

    // Export back out from HttpTargetProject via HTTP
    const dlRes = await fetch(`${base}/local/packages/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resources: ["sprites/sprHero"],
        metadata: { display_name: "HTTP Exported", package_id: "com.http.exported", version: "1.0.0" },
        saveToVault: true,
        download: true
      })
    });
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    const dlZip = readZip(dlBuf);
    assert.ok(dlZip.has("metadata.json") && dlZip.has("com.http.exported.yyp"));

    // GMPM status route
    const gmpmRes = await fetch(`${base}/local/packages/gmpm/status`);
    assert.equal(gmpmRes.status, 200);
    const gmpmJson = await gmpmRes.json();
    assert.equal(gmpmJson.ok, true);
    assert.ok(Array.isArray(gmpmJson.sources) && gmpmJson.sources.length >= 1);
  } finally {
    apiServer.close();
  }

  console.log("ALL PACKAGE MANAGER FORMAT & INTEGRATION TESTS PASSED!");
} finally {
  if (mockServer) mockServer.close();
  if (prevDataDir === undefined) delete process.env.GMA_DATA_DIR;
  else process.env.GMA_DATA_DIR = prevDataDir;
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
}
