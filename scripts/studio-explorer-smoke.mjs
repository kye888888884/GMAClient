import assert from "node:assert/strict";
import { registry } from "../src/editor-shell/registry.ts";

export const panes = [
  ["script", "scrShell", ".cm-content"],
  ["shader", "shShell", "canvas"],
  ["object", "objShell", ".object-inspector"],
  ["timeline", "tlShell", ".pane-inspector"],
  ["animcurve", "acShell", ".curve-pane canvas"],
  ["particle", "psShell", ".particle-pane canvas"],
  ["font", "fntShell", ".font-pane textarea"],
  ["path", "pthShell", ".path-pane svg[viewBox][width='100%']"],
  ["sound", "sndShell", ".sound-pane canvas"],
  ["sprite", "sprShell", ".sprite-editor-viewport canvas"]
];
export const external = [["room", "rmShell"], ["tileset", "tsShell"], ["sequence", "seqShell"], ["extension", "extShell"]];

// Exercise the visible explorer, without the gma:open-editor test event.
export async function checkStudioExplorer(page, origin) {
  const context = page.context();
  const tree = page.locator(".gm-resource-list");
  const shell = page.locator(".resource-shell");
  const search = page.getByLabel("리소스 검색");
  const entry = name => tree.locator('.gm-resource[title="' + name + '"]');
  const active = shell.getByRole("tabpanel");
  const original = page.url();
  const pages = context.pages().length;
  await search.fill("tools/native");
  await entry("extShell").waitFor();
  assert.equal(await tree.locator(".gm-resource").count(), 1);
  await search.fill("Shell");
  assert.equal(await tree.locator(".gm-resource").count(), 14);
  await tree.getByRole("button", { name: "scrShell Studio 코드 편집기에서 열기" }).click();
  const inline = page.locator(".gm-editor .cm-content").filter({ hasText: "function scrShell" });
  await inline.waitFor();
  assert.equal(await shell.count(), 0);
  await page.evaluate(() => localStorage.setItem("gm.resourceEditor.geometry.v1",
    JSON.stringify({ x: 400, y: 110, width: 1020, height: 690 })));

  // Do not open an older on-disk script over a failed inline save.
  const originalCode = await inline.textContent();
  const draft = originalCode + " // from Studio";
  await inline.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(draft);
  await page.locator('.shared-toolbar [data-state="변경 있음"]').waitFor();
  const endpoint = "**/api/local/avoidance/save";
  await page.route(endpoint, route => route.fulfill({ status: 409, json: { error: "Studio save blocked" } }));
  await entry("scrShell").click();
  await page.locator(".local-banner").filter({ hasText: "Studio save blocked" }).waitFor();
  assert.equal(await shell.count(), 0);
  assert.equal(await inline.textContent(), draft);
  await page.unroute(endpoint);
  await entry("scrShell").press("Space");
  const floatingCode = active.locator(".cm-content");
  await floatingCode.filter({ hasText: "from Studio" }).waitFor();
  await floatingCode.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(originalCode);
  const saved = page.waitForResponse(response => response.url().endsWith("/local/scripts/save"));
  await page.keyboard.press("Control+s");
  assert.ok((await saved).ok());
  await page.waitForFunction(text => document.querySelector(".gm-editor .cm-content")?.textContent === text, originalCode);
  console.log("Studio inline draft, failed save guard, Space retry, shell Ctrl+S and inline refresh PASS");

  let count = 0;
  for (const [type, name, selector] of panes) {
    const row = entry(name);
    assert.equal(await row.getAttribute("data-resource-type"), type);
    await row.click();
    await shell.getByRole("tab", { selected: true, name: new RegExp(name) }).waitFor();
    await active.locator(selector).first().waitFor();
    assert.equal(await shell.getByRole("tab").count(), ++count);
    assert.equal(await shell.getByRole("tabpanel").count(), 1);
    assert.equal(context.pages().length, pages);
    assert.equal(page.url(), original);
  }
  await shell.getByTitle("최소화", { exact: true }).click();
  await entry("scrShell").press("Enter");
  await active.locator(".cm-content").filter({ hasText: "function scrShell" }).waitFor();
  assert.equal(await shell.getByRole("tab").count(), 10);
  const region = shell.getByRole("region", { name: "리소스 편집기" });
  assert.equal(await region.count(), 1);
  // A native undo on the shell background must not reach the last input.
  await region.focus();
  for (const shortcut of ["Control+z", "Control+y"]) {
    await page.keyboard.press(shortcut);
    assert.equal(await search.inputValue(), "Shell");
    assert.ok(await region.evaluate(node => node.contains(document.activeElement)));
  }
  console.log("Studio explorer search, inline GML, ten floating panes, keyboard restore and deduplication PASS");

  for (const [type, name] of external) {
    assert.equal(await entry(name).getAttribute("data-resource-type"), type);
    const url = origin + registry[type].buildGmaUrl({ name });
    const opened = context.waitForEvent("page");
    const requested = context.waitForEvent("request", request => request.isNavigationRequest() && request.url() === url);
    await entry(name).click();
    const [popup] = await Promise.all([opened, requested]);
    try {
      await popup.locator('main button[aria-selected=true]').filter({ hasText: name }).waitFor();
      await popup.waitForURL(origin + "/");
      assert.equal(await popup.evaluate(() => window.opener === null), true);
    } finally { await popup.close(); }
    assert.equal(await shell.getByRole("tab").count(), 10);
    assert.equal(page.url(), original);
  }
  await shell.getByTitle("전체 닫기", { exact: true }).click();
  await shell.waitFor({ state: "detached" });
  await search.fill("");
  console.log("Studio explorer room, tileset, sequence and extension GMA URLs and selected resources PASS");
}
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PNG } from "pngjs";
import { spriteSequence } from "../project/spriteIntegrity.js";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";
import { chromium } from "playwright-core";
export function addGraphicsFixtures(resource, put) {
  resource("particles", "psShell", {
    $GMParticleSystem: "", "%Name": "psShell", resourceType: "GMParticleSystem", unknown: 17,
    backdropHeight: 768, backdropWidth: 1366, xorigin: 0, yorigin: 0, showBackdrop: true,
    emitters: [{ $GMPSEmitter: "", "%Name": "Emitter", name: "Emitter", resourceType: "GMPSEmitter",
      regionW: 120, regionH: 38, colourStart: 0x88443322, unknown: 42, enabled: true }]
  });
  for (const name of ["sprShell", "sprSecond"]) {
    const frame = randomUUID(), layer = randomUUID();
    const blank = PNG.sync.write(new PNG({ width: 16, height: 16 }));
    resource("sprites", name, {
      $GMSprite: "v2", "%Name": name, resourceType: "GMSprite", width: 16, height: 16, type: 0, unknown: 31,
      origin: 0, bboxMode: 0, bbox_left: 0, bbox_right: 15, bbox_top: 0, bbox_bottom: 15, collisionKind: 0,
      textureGroupId: { name: "Default", path: "texturegroups/Default" }, sequence: spriteSequence(),
      frames: [{ $GMSpriteFrame: "v1", "%Name": frame, name: frame, resourceType: "GMSpriteFrame", resourceVersion: "2.0" }],
      layers: [{ $GMImageLayer: "", "%Name": layer, name: layer, resourceType: "GMImageLayer", resourceVersion: "2.0",
        displayName: "default", visible: true, opacity: 100, isLocked: false, blendMode: 0 }]
    });
    put("sprites/" + name + "/" + frame + ".png", blank);
    put("sprites/" + name + "/layers/" + frame + "/" + layer + ".png", blank);
  }
}
export function addMediaFixtures(resource, put) {
  resource("animcurves", "acShell", {
    $GMAnimCurve: "", resourceType: "GMAnimCurve", function: 2, unknown: "preserve",
    channels: [{ "%Name": "main", name: "main", visible: true, colour: 0x88443322, custom: 51,
      points: [0, 0.5, 1].map((x, i) => ({ x, y: 0, th0: -0.12, tv0: 0.25, th1: i ? 0 : 0.1, tv1: 0, extra: i })) }]
  });
  resource("paths", "pthShell", { resourceType: "GMPath", kind: 0, closed: false, precision: 4,
    points: [0, 128].map(x => ({ x, y: 7, speed: 100 })) });
  resource("fonts", "fntShell", { resourceType: "GMFont", fontName: "Arial", size: 16, sampleText: "test",
    parent: { name: "UI", path: "folders/UI.yy" }, textureGroupId: { name: "Default", path: "texturegroups/Default" },
    glyphs: { "65": { character: 65, w: 10 } }, kerningPairs: [{ first: 65, second: 86, amount: -1 }],
    ranges: [{ lower: 32, upper: 127 }] });
  resource("sounds", "sndShell", { resourceType: "GMSound", soundFile: "sndShell.wav",
    volume: 0.25, sampleRate: 44100, preload: false, audioGroupId: { name: "audiogroup_default", path: "audiogroups/audiogroup_default" } });
  const wav = Buffer.alloc(44 + 44100 * 4);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(Math.round(512 * Math.sin(i / 32)), i);
  put("sounds/sndShell/sndShell.wav", wav);
}
const script = "scripts/scrShell/scrShell.gml";
const fragment = "shaders/shShell/shShell.fsh";
const source = "function scrShell() { return 1; }";
const shader = "void main() { gl_FragColor = vec4(1.0); }";

function fixture(root, name) {
  const dir = path.join(root, name);
  const put = (file, data) => {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  const resources = [];
  function resource(kind, name, data) {
    const file = kind + "/" + name + "/" + name + ".yy";
    resources.push({ id: { name, path: file } });
    put(file, { name, resourceVersion: "2.0", ...data });
  }
  resource("scripts", "scrShell", { resourceType: "GMScript" });
  addMediaFixtures(resource, put);
  addGraphicsFixtures(resource, put);
  resource("tilesets", "tsShell", { resourceType: "GMTileSet", tileWidth: 8, tileHeight: 8,
    spriteId: { name: "sprShell", path: "sprites/sprShell/sprShell.yy" }, tile_count: 4 });
  resource("sequences", "seqShell", { resourceType: "GMSequence", length: 30, playbackSpeed: 30, tracks: [] });
  resource("extensions", "extShell", { resourceType: "GMExtension", files: [], options: [],
    parent: { name: "Native", path: "folders/Tools/Native.yy" } });
  put(script, source);
  resource("shaders", "shShell", { resourceType: "GMShader", type: 1 });
  put(fragment, shader);
  put("shaders/shShell/shShell.vsh", "attribute vec3 in_Position; void main(){gl_Position=vec4(in_Position,1.0);}");
  resource("objects", "objShell", { resourceType: "GMObject", visible: true, solid: false,
    spriteId: null, spriteMaskId: null, parentObjectId: null, custom: { keep: 44 },
    eventList: [0, 3].map(eventType => ({ eventType, eventNum: 0, unknown: "preserve" })) });
  put("objects/objShell/Create_0.gml", "created = 1;");
  put("objects/objShell/Step_0.gml", "stepped = 1;");
  resource("timelines", "tlShell", { resourceType: "GMTimeline", custom: { keep: 55 },
    momentList: [0, 12].map(moment => ({ moment, extra: moment, evnt: { eventNum: moment, eventType: 0, other: "keep" } })) });
  put("timelines/tlShell/moment_0.gml", "started = 1;");
  put("timelines/tlShell/moment_12.gml", "later = 1;");
  resource("rooms", "rmShell", { resourceType: "GMRoom", roomSettings: { Width: 800, Height: 608 },
    layers: [{ name: "World", resourceType: "GMRInstanceLayer", depth: 0, visible: true, instances: [] }] });
  put(name + ".yyp", { name, resourceType: "GMProject", resourceVersion: "2.0", resources,
    configs: { name: "Default", children: [] }, MetaData: { IDEVersion: "2024.11.0.179" },
    RoomOrderNodes: [{ roomId: { name: "rmShell" } }] });
  return dir;
}
const cwd=path.resolve(process.argv.find(arg=>arg.startsWith("--client="))?.slice(9) || path.resolve(import.meta.dirname,".."));
await withSmokeBridge({cwd},async(port,temp)=>{
  const dir=fixture(temp,"ShellFirst");
  const origin="http://127.0.0.1:"+port;
  const browser=await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]});
  try {
    const context=await browser.newContext({viewport:{width:1540,height:940}});
    context.setDefaultTimeout(9000);
    const errors=[];
    context.on("page", page=>page.on("pageerror", e=>errors.push(e.message)));
    const studio=await context.newPage();
    await studio.goto(origin+"/avoidance/");
    const form=studio.locator(".project-hub form").first();
    await form.locator("input").fill(dir);
    await form.locator(".hub-action").click();
    await studio.locator(".shared-toolbar").waitFor();
    await checkStudioExplorer(studio,origin);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
