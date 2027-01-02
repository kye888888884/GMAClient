import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  ALL_EXTENSION_TARGET_MASK,
  EXTENSION_TARGETS,
  isExtensionTargetEnabled,
  normalizeCopyToTargets,
  setExtensionTargetEnabled
} from "../src/utils/extensionTargets.ts";

const clientRoot = path.resolve(import.meta.dirname, "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gm-extension-smoke-"));
const projectYyp = path.join(tempRoot, "Smoke.yyp");
const projectOrder = path.join(tempRoot, "Smoke.resource_order");
const port = 4999;
const baseUrl = `http://127.0.0.1:${port}`;

fs.writeFileSync(projectYyp, `${JSON.stringify({
  "$GMProject": "v1",
  "%Name": "Smoke",
  resources: [],
  Folders: [],
  resourceType: "GMProject",
  resourceVersion: "2.0"
}, null, 2)}\n`, "utf8");
fs.writeFileSync(projectOrder, `${JSON.stringify({
  FolderOrderSettings: [],
  ResourceOrderSettings: []
}, null, 2)}\n`, "utf8");

async function request(route, options = {}) {
  const response = await fetch(baseUrl + route, options);
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { rawText: text }; }
  if (!response.ok) throw new Error(`${options.method || "GET"} ${route}: ${data.error || response.status}`);
  return data;
}

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    try {
      await request("/local/extensions");
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("Temporary extension server did not become ready");
}

function findDuplicateJsonKeys(text) {
  let index = 0;
  const duplicates = [];

  function skipWhitespace() {
    while (index < text.length && /\s/.test(text[index])) index += 1;
  }

  function parseString() {
    skipWhitespace();
    const start = index;
    index += 1;
    let escaped = false;
    while (index < text.length) {
      const char = text[index];
      index += 1;
      if (!escaped && char === '"') break;
      if (!escaped && char === "\\") escaped = true;
      else escaped = false;
    }
    return JSON.parse(text.slice(start, index));
  }

  function parseValue() {
    skipWhitespace();
    if (text[index] === "{") return parseObject();
    if (text[index] === "[") return parseArray();
    if (text[index] === '"') return parseString();
    const start = index;
    while (index < text.length && !/[,\]\}]/.test(text[index])) index += 1;
    return text.slice(start, index).trim();
  }

  function parseArray() {
    index += 1;
    while (true) {
      skipWhitespace();
      if (text[index] === "]") { index += 1; return; }
      parseValue();
      skipWhitespace();
      if (text[index] === ",") { index += 1; continue; }
      if (text[index] === "]") continue;
    }
  }

  function parseObject() {
    index += 1;
    const emittedKeys = new Set();
    while (true) {
      skipWhitespace();
      if (text[index] === "}") { index += 1; return; }
      const key = parseString();
      skipWhitespace();
      if (text[index] === ":") index += 1;
      if (emittedKeys.has(key)) duplicates.push(key);
      else emittedKeys.add(key);
      parseValue();
      skipWhitespace();
      if (text[index] === ",") { index += 1; continue; }
      if (text[index] === "}") continue;
    }
  }

  parseValue();
  return duplicates;
}

const server = spawn(process.execPath, ["localServer.js"], {
  cwd: clientRoot,
  env: {
    ...process.env, PORT: String(port),
    GM_PROJECT_DIR: "", GM_PROJECT_PATH: projectYyp, GMA_DATA_DIR: path.join(tempRoot, ".test-data")
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true
});

let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

try {
  await waitForServer();

  const created = await request("/local/extensions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "TempExtension", folderPath: "" })
  });
  if (!created.extension || created.extension.name !== "TempExtension") throw new Error("Temporary extension was not created");

  const extensionDir = path.join(tempRoot, "extensions", "TempExtension");
  const yyPath = path.join(extensionDir, "TempExtension.yy");
  if (!fs.existsSync(yyPath)) throw new Error("Temporary extension .yy is missing");

  const placeholder = await request("/local/extensions/TempExtension/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: "tempCode.gml", kind: 2 })
  });
  if (placeholder.filename !== "tempCode.gml") throw new Error("GML placeholder filename mismatch");

  await request("/local/extensions/TempExtension/files/tempCode.gml/content", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "function extension_smoke() {\n    return 42;\n}\n" })
  });

  const multipart = new FormData();
  multipart.append("filename", "native.dll");
  multipart.append("file", new Blob([Buffer.from("smoke-native")]), "native.dll");
  const uploadedResponse = await fetch(`${baseUrl}/local/extensions/TempExtension/files`, {
    method: "POST",
    body: multipart
  });
  const uploadedText = await uploadedResponse.text();
  const uploaded = JSON.parse(uploadedText);
  if (!uploadedResponse.ok) throw new Error(`Multipart upload failed: ${uploaded.error || uploadedResponse.status}`);
  if (uploaded.filename !== "native.dll") throw new Error("Multipart upload filename mismatch");
  if (!fs.existsSync(path.join(extensionDir, "native.dll"))) throw new Error("Multipart upload actual file missing");

  await request("/local/extensions/TempExtension", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      extensionVersion: "1.2.3",
      copyToTargets: "1",
      author: "Smoke",
      license: "MIT",
      description: "SMOKE",
      exportToGame: true,
      androidProps: true,
      iosProps: true,
      html5Props: true,
      macProps: true,
      tvosProps: true,
      gradleinject: "implementation 'smoke:test'",
      IncludedResources: ["smoke.json"],
      optionsFile: "options.json",
      packageId: "com.smoke.extension",
      productId: "smoke-product",
      sourcedir: "src",
      supportedTargets: "-1",
      options: [{
        "$GMExtensionOption": "",
        "%Name": "smoke_option",
        defaultValue: "hello",
        description: "Smoke option",
        displayName: "Smoke option",
        exportToINI: false,
        extensionId: null,
        guid: "00000000-0000-4000-8000-000000000001",
        hidden: false,
        listItems: [],
        name: "smoke_option",
        optType: 0,
        resourceType: "GMExtensionOption",
        resourceVersion: "2.0"
      }],
      files: [{
        "$GMExtensionFile": "v1",
        "%Name": "",
        constants: [{
          "$GMExtensionConstant": "",
          "%Name": "",
          hidden: false,
          name: "SMOKE_CONSTANT",
          value: "42"
        }],
        copyToTargets: "-1",
        filename: "tempCode.gml",
        final: "extension_final",
        functions: [{
          "$GMExtensionFunction": "",
          "%Name": "",
          argCount: 1,
          args: ["double"],
          externalName: "extension_smoke",
          help: "Smoke function",
          hidden: false,
          name: "extension_smoke",
          returnType: 2
        }],
        init: "extension_init",
        kind: 2,
        name: "",
        origname: "",
        ProxyFiles: [],
        resourceType: "GMExtensionFile",
        resourceVersion: "2.0",
        uncompress: false,
        usesRunnerInterface: true
      }, {
        "$GMExtensionFile": "v1",
        "%Name": "",
        constants: [],
        copyToTargets: "-1",
        filename: "native.dll",
        final: "",
        functions: [],
        init: "",
        kind: 1,
        name: "",
        origname: "",
        ProxyFiles: [],
        resourceType: "GMExtensionFile",
        resourceVersion: "2.0",
        uncompress: false,
        usesRunnerInterface: false
      }]
    })
  });

  let yyText = fs.readFileSync(yyPath, "utf8");
  const tempDuplicateKeys = findDuplicateJsonKeys(yyText);
  if (tempDuplicateKeys.length) {
    throw new Error(`Duplicate serialized GMExtension keys: ${tempDuplicateKeys.join(", ")}`);
  }
  const yyJson = JSON.parse(yyText.replace(/,\s*([}\]])/g, "$1"));
  if (yyJson.resourceType !== "GMExtension" || yyJson.resourceVersion !== "2.0") throw new Error("GMExtension resource fields were not preserved");
  if (yyJson["$GMExtension"] !== "v1" || yyJson.extensionVersion !== "1.2.3") throw new Error("GMExtension template fields mismatch");
  if (yyJson.copyToTargets !== 1) throw new Error("copyToTargets integer serialization mismatch");
  if (!Array.isArray(yyJson.options) || yyJson.options.length !== 1) throw new Error("Extension options were not serialized");
  const smokeOption = yyJson.options[0];
  if (smokeOption["$GMExtensionOption"] !== "") throw new Error("GMExtensionOption version must be empty");
  if (smokeOption.resourceVersion !== "2.0") throw new Error("GMExtensionOption resourceVersion mismatch");
  for (const key of ["$GMExtensionOption", "%Name", "defaultValue", "description", "displayName", "exportToINI", "extensionId", "guid", "hidden", "listItems", "name", "optType", "resourceType", "resourceVersion"]) {
    if (!Object.hasOwn(smokeOption, key)) throw new Error(`Missing GMExtensionOption field: ${key}`);
  }
  if (!Array.isArray(yyJson.files) || yyJson.files.length !== 2) throw new Error("Extension files were not serialized");
  if (yyJson.files[0].functions?.[0]?.name !== "extension_smoke") throw new Error("Extension function was not serialized");
  if (yyJson.files[0].constants?.[0]?.name !== "SMOKE_CONSTANT") throw new Error("Extension constant was not serialized");
  for (const key of ["androidProps", "iosProps", "html5Props", "macProps", "tvosProps", "gradleinject", "IncludedResources", "optionsFile", "packageId", "productId", "sourcedir", "supportedTargets"]) {
    if (!Object.hasOwn(yyJson, key)) throw new Error(`Missing platform/template field: ${key}`);
  }
  for (const key of ["androidProps", "iosProps", "html5Props", "macProps", "tvosProps"]) {
    if (typeof yyJson[key] !== "boolean") throw new Error(`${key} must be boolean`);
  }
  if (!Array.isArray(yyJson.IncludedResources)) throw new Error("IncludedResources must be an array");
  if (!yyJson.files.every((file) => file["$GMExtensionFile"] === "v1")) throw new Error("GMExtensionFile version mismatch");
  for (const key of ["date", "version", "iosdelegatemethods", "iossourcedir", "tvossourcedir", "androidcodeinject", "ioscodeinject", "tvoscodeinject", "tvoscompilerflags", "tvoslinkerflags"]) {
    if (Object.hasOwn(yyJson, key)) throw new Error(`Obsolete GMExtension field found: ${key}`);
  }
  const originalKeyOrder = [
    "$GMExtension",
    "%Name",
    "androidactivityinject",
    "androidclassname",
    "androidcodeinjection",
    "androidinject",
    "androidmanifestinject",
    "androidPermissions",
    "androidProps",
    "androidsourcedir",
    "author",
    "classname",
    "copyToTargets",
    "description",
    "exportToGame",
    "extensionVersion",
    "files",
    "gradleinject",
    "hasConvertedCodeInjection",
    "helpfile",
    "HTML5CodeInjection",
    "html5Props",
    "IncludedResources",
    "installdir",
    "iosCocoaPodDependencies",
    "iosCocoaPods",
    "ioscodeinjection",
    "iosdelegatename",
    "iosplistinject",
    "iosProps",
    "iosSystemFrameworkEntries",
    "iosThirdPartyFrameworkEntries",
    "license",
    "maccodeinjection",
    "maccompilerflags",
    "maclinkerflags",
    "macProps",
    "macsourcedir",
    "name",
    "options",
    "optionsFile",
    "packageId",
    "parent",
    "productId",
    "resourceType",
    "resourceVersion",
    "sourcedir",
    "supportedTargets",
    "tvosclassname",
    "tvosCocoaPodDependencies",
    "tvosCocoaPods",
    "tvoscodeinjection",
    "tvosdelegatename",
    "tvosmaccompilerflags",
    "tvosmaclinkerflags",
    "tvosplistinject",
    "tvosProps",
    "tvosSystemFrameworkEntries",
    "tvosThirdPartyFrameworkEntries"
  ];
  const yyKeyIndex = Object.keys(yyJson);
  if (yyText.split(/\r?\n/, 5)[3]?.trim() !== '"androidactivityinject": null,') {
    throw new Error("The fourth GMExtension line is not androidactivityinject");
  }
  if (yyKeyIndex.length !== originalKeyOrder.length
      || yyKeyIndex.some((key, index) => key !== originalKeyOrder[index])) {
    throw new Error("GMExtension top-level keys do not match the GameMaker 2024.x schema");
  }

  const windows = EXTENSION_TARGETS.find((target) => target.id === "windows");
  let mask = ALL_EXTENSION_TARGET_MASK;
  mask = setExtensionTargetEnabled(mask, windows.bit, false);
  if (isExtensionTargetEnabled(mask, windows.bit)) throw new Error("Windows target was not cleared");
  mask = setExtensionTargetEnabled(mask, windows.bit, true);
  if (normalizeCopyToTargets(mask) !== -1n) throw new Error("All targets did not normalize to -1");

  const unknownBit = 1n << 48n;
  const unknownMask = ALL_EXTENSION_TARGET_MASK | unknownBit;
  if (normalizeCopyToTargets(unknownMask).toString() !== unknownMask.toString()) throw new Error("Unknown upper target bit was lost");

  await request("/local/extensions/duplicate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceName: "TempExtension", newName: "CopiedExtension" })
  });
  const copiedDir = path.join(tempRoot, "extensions", "CopiedExtension");
  const copiedYy = path.join(copiedDir, "CopiedExtension.yy");
  if (!fs.existsSync(copiedDir) || !fs.existsSync(copiedYy)) throw new Error("Extension duplicate did not copy folder/.yy");

  await request("/local/extensions/CopiedExtension/files/tempCode.gml", { method: "DELETE" });
  if (fs.existsSync(path.join(copiedDir, "tempCode.gml"))) throw new Error("Copied extension file deletion left actual file behind");
  const copiedText = fs.readFileSync(copiedYy, "utf8");
  if (copiedText.includes('"tempCode.gml"')) throw new Error("Copied extension file deletion left .yy registration");

  await request("/local/extensions/CopiedExtension", { method: "DELETE" });
  if (fs.existsSync(copiedDir)) throw new Error("Copied extension directory was not deleted");
  const yypText = fs.readFileSync(projectYyp, "utf8");
  if (yypText.includes("extensions/CopiedExtension/CopiedExtension.yy")) throw new Error("Copied extension remained registered in .yyp");

  await request("/local/extensions/TempExtension/files/tempCode.gml", { method: "DELETE" });
  if (fs.existsSync(path.join(extensionDir, "tempCode.gml"))) throw new Error("Temporary extension file deletion left actual file behind");

  await request("/local/extensions/TempExtension/files/native.dll", { method: "DELETE" });
  if (fs.existsSync(path.join(extensionDir, "native.dll"))) throw new Error("Multipart uploaded file deletion left actual file behind");

  await request("/local/extensions/TempExtension", { method: "DELETE" });
  if (fs.existsSync(extensionDir)) throw new Error("Temporary extension directory was not deleted");
  const finalYypText = fs.readFileSync(projectYyp, "utf8");
  if (finalYypText.includes("extensions/TempExtension/TempExtension.yy")) throw new Error("Temporary extension remained registered in .yyp");

  console.log(JSON.stringify({
    ok: true,
    checks: {
      gmExtensionSchema: true,
      bigIntTargets: true,
      duplicateDeleteCleanup: true
    }
  }, null, 2));
} catch (error) {
  console.error(error.stack || error.message);
  if (serverOutput) console.error(serverOutput.slice(-4000));
  process.exitCode = 1;
} finally {
  if (server && server.pid) {
    try { server.kill("SIGTERM"); } catch {}
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
