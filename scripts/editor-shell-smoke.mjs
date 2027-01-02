import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { withSmokeBridge } from "./local-bridge-smoke.mjs";
import { registry, parseGmaLink } from "../src/editor-shell/registry.ts";
import { tabKey } from "../src/editor-shell/types.ts";
import { addMediaFixtures, checkMediaPanes, checkMediaTabs } from "./editor-media-smoke.mjs";
import { addGraphicsFixtures, checkGraphicsPanes, checkGraphicsTabs } from "./editor-graphics-smoke.mjs";
import { checkResourceSync, folderFixture } from "./resource-sync-smoke.mjs";
import { checkStudioExplorer, panes } from "./studio-explorer-smoke.mjs";

const { chromium } = createRequire(new URL("../package.json", import.meta.url))("playwright-core");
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
  if (process.argv.includes("--quick-open")) {
    for (let i = 1; i <= 45; i++) {
      const id = "scrSample" + i;
      resource("scripts", id, { resourceType: "GMScript" });
      put("scripts/" + id + "/" + id + ".gml", "function " + id + "() {}");
    }
  }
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
    eventList: (process.argv.includes("--object-split") ? [0, 3, 8] : [0, 3])
      .map(eventType => ({ eventType, eventNum: 0, unknown: "preserve" })) });
  if (process.argv.includes("--object-split")) put("objects/objShell/Draw_0.gml", "draw_self();");
  put("objects/objShell/Create_0.gml", "created = 1;");
  put("objects/objShell/Step_0.gml", process.argv.includes("--event-menu") ? "\uFEFFstepped = 1;\r\n" : "stepped = 1;");
  resource("timelines", "tlShell", { resourceType: "GMTimeline", custom: { keep: 55 },
    momentList: [0, 12].map(moment => ({ moment, extra: moment, evnt: { eventNum: moment, eventType: 0, other: "keep" } })) });
  put("timelines/tlShell/moment_0.gml", "started = 1;");
  put("timelines/tlShell/moment_12.gml", "later = 1;");
  const roomCode = process.argv.includes("--studio-resources") ? "rooms/rmShell/RoomCreationCode.gml" : "";
  if (roomCode) put(roomCode, "global.room_test = 1;");
  resource("rooms", "rmShell", { resourceType: "GMRoom", ...(roomCode && { creationCodeFile:roomCode }), roomSettings: { Width: 800, Height: 608 },
    layers: [{ name: "World", resourceType: "GMRInstanceLayer", depth: 0, visible: true, instances: [] }] });
  put(name + ".yyp", { name, resourceType: "GMProject", resourceVersion: "2.0", resources,
    configs: { name: "Default", children: [] }, MetaData: { IDEVersion: "2024.11.0.179" },
    RoomOrderNodes: [{ roomId: { name: "rmShell" } }] });
  return dir;
}

assert.equal(tabKey({ type: "shader", name: "shShell", subTarget: "vsh" }), "shader:shShell:vsh");
assert.equal(tabKey({ type: "script", name: "scrShell" }), "script:scrShell");

for (const [type, subTarget] of [["object", "Step_0.gml"], ["timeline", "0"]]) {
  const ref = { type, name: "example", subTarget };
  assert.equal(tabKey(ref), type + ":example");
  assert.deepEqual(parseGmaLink(new URL(registry[type].buildGmaUrl(ref), "http://localhost")), ref);
}
assert.equal(Object.keys(registry).length, 14);
assert.deepEqual(Object.values(registry).filter(item => item.loadPane).map(item => item.type),
  ["sprite", "shader", "script", "object", "timeline", "animcurve", "particle", "font", "path", "sound"]);
assert.deepEqual(Object.values(registry).filter(item => item.presentation === "gma-only").map(item => item.type),
  ["room", "tileset", "sequence", "extension"]);
for (const item of Object.values(registry)) {
  const ref = { type: item.type, name: "테스트 & #1" };
  assert.deepEqual(parseGmaLink(new URL(item.buildGmaUrl(ref), "http://localhost")), ref);
}

await withSmokeBridge({ cwd: process.env.GMA_SMOKE_CLIENT || path.resolve(import.meta.dirname, "..") }, async (port, temp) => {
  const dir = fixture(temp, "ShellFirst");
  if (process.argv.includes("--sync") || process.argv.includes("--shortcuts")) folderFixture(dir);
  const next = fixture(temp, "ShellNext");
  const read = file => fs.readFileSync(path.join(dir, file), "utf8");
  const metadata = ["ShellFirst.yyp", "shaders/shShell/shShell.yy", "scripts/scrShell/scrShell.yy"];
  const originals = metadata.map(read);
  const origin = "http://127.0.0.1:" + port;
  const browser = await chromium.launch({ channel: process.env.GML_BROWSER_PATH ? undefined : "chrome",
    executablePath: process.env.GML_BROWSER_PATH, args: ["--enable-unsafe-swiftshader"] });
  const context = await browser.newContext({ viewport: { width: 1540, height: 940 } });
  context.setDefaultTimeout(10000);
  const errors = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  const gma = await context.newPage(), studio = await context.newPage();
  const shell = page => page.locator(".resource-shell");
  const text = (page, label) => shell(page).getByText(label, { exact: true });
  const button = (page, title) => shell(page).getByTitle(title, { exact: true });
  const code = page => shell(page).locator(".cm-content:visible").first();
  const edit = async (page, value) => {
    await code(page).click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(value);
    await shell(page).locator('[role="tab"]').filter({ hasText: "*" }).waitFor();
  };
  const checkDivider = async (scope, name) => {
    const handle = scope.getByRole("separator", { name, exact: true });
    await handle.dblclick(); // Start at the default, away from min/max constraints.
    const { x, y, width, height } = await handle.boundingBox();
    const expectOffset = async delta => {
      const actual = (await handle.boundingBox()).x - x;
      assert.ok(Math.abs(actual - delta) < 1, `${name}: expected ${delta}px, moved ${actual}px`);
    };
    await gma.mouse.move(x + width / 2, y + height / 2);
    await gma.mouse.down();
    for (const delta of [20, -16]) {
      await gma.mouse.move(x + width / 2 + delta, y + height / 2, { steps: 3 });
      await expectOffset(delta);
    }
    await gma.mouse.up();
    await handle.press("ArrowLeft");
    await expectOffset(-24);
    await handle.press("Shift+ArrowRight");
    await expectOffset(0);
    console.log(name, "drag and keyboard PASS");
  };
  const checkCanvas = page => page.waitForFunction(() => {
    const canvas = document.querySelector(".resource-shell canvas");
    return canvas && canvas.width > 0 && canvas.height > 0 && canvas.width !== 300 && canvas.clientWidth > 0;
  });
  const open = (type, name, subTarget) => studio.evaluate(detail =>
    window.dispatchEvent(new CustomEvent("gma:open-editor", { detail })), { type, name, subTarget });
  const selectProject = async dir => {
    const form = gma.locator(".project-hub form").first();
    await form.locator("input").fill(dir);
    await form.locator(".hub-action").click();
  };
  try {
    await gma.goto(origin + "/?tab=scripts&open=scrShell&keep=1");
    await selectProject(dir);
    await gma.waitForURL(origin + "/?keep=1");
    const float = gma.getByRole("button", { name: "플로팅 창으로 열기", exact: true });
    if (process.argv.includes("--floating-buttons")) {
      for (const [type, name] of panes) {
        await gma.goto(origin + registry[type].buildGmaUrl({ type, name }));
        await gma.waitForURL(origin + "/");
        await float.waitFor();
        assert.equal(await float.textContent(), "");
        assert.equal(await float.locator("svg").count(), 1);
        assert.equal(await float.getAttribute("title"), "플로팅 창으로 열기");
        const bounds = await float.boundingBox();
        assert.equal(bounds.width, bounds.height, type);
        await float.click();
        await shell(gma).getByRole("tab", { name: new RegExp(name), selected: true }).waitFor();
        await button(gma, "전체 닫기").click();
        await shell(gma).waitFor({ state: "detached" });
        console.log(type, "icon, tooltip and floating tab PASS");
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--studio-resources")) {
      const { checkStudioResources } = await import("./studio-resources-smoke.mjs");
      await checkStudioResources({ studio, origin, read, dir });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--event-menu")) {
      const { checkEventMenu } = await import("./event-menu-smoke.mjs");
      await gma.goto(origin + registry.object.buildGmaUrl({ type: "object", name: "objShell", subTarget: "Create_0.gml" }));
      await checkEventMenu({ gma, studio, origin, read, dir });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--object-split")) {
      const { checkObjectSplit } = await import("./object-split-smoke.mjs");
      await gma.goto(origin + registry.object.buildGmaUrl({ type: "object", name: "objShell", subTarget: "Create_0.gml" }));
      await checkObjectSplit(gma, read);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--fonts")) {
      const { checkEditorFonts } = await import("./editor-fonts-smoke.mjs");
      await checkEditorFonts({ gma, studio, origin, open, float });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--themes")) {
      const { checkThemes, checkStudioThemes } = await import("./theme-smoke.mjs");
      await checkThemes(gma);
      if (fs.existsSync(path.join(import.meta.dirname, "../dist/avoidance/index.html"))) {
        await checkStudioThemes(gma, studio, origin);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--quick-open")) {
      const { checkQuickOpen } = await import("./resource-quick-open-smoke.mjs");
      await checkQuickOpen({ gma, studio, origin, edit, read: () => read(script), next, selectProject });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--tabs")) {
      const { checkEditorTabs } = await import("./editor-tabs-smoke.mjs");
      await checkEditorTabs({ gma, studio, origin, open, edit, read: () => read(script) });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--shortcuts")) {
      const { checkResourceShortcuts } = await import("./resource-shortcuts-smoke.mjs");
      await studio.goto(origin + "/avoidance/");
      await studio.locator(".shared-toolbar").waitFor();
      await checkResourceShortcuts({ studio, gma, selectProject, dir, next });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--session")) {
      const { checkEditorSession } = await import("./editor-session-smoke.mjs");
      await checkEditorSession({ gma, studio, origin, open, selectProject, dir, next });
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--stress")) {
      const { stressEditors } = await import("./editor-stress-smoke.mjs");
      await studio.goto(origin + "/avoidance/");
      await studio.locator(".shared-toolbar").waitFor();
      await stressEditors(studio, open);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--sync")) {
      await studio.goto(origin + "/avoidance/");
      await studio.locator(".shared-toolbar").waitFor();
      await checkResourceSync(studio, gma, dir);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--explorer")) {
      await studio.goto(origin + "/avoidance/");
      await studio.locator(".shared-toolbar").waitFor();
      await checkStudioExplorer(studio, origin);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--graphics")) {
      await checkGraphicsPanes(gma, origin, dir, float);
      await studio.goto(origin + "/avoidance/");
      await studio.locator(".shared-toolbar").waitFor();
      await checkGraphicsTabs(studio, open, dir);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes("--media-tabs")) {
      await studio.goto(origin + "/avoidance/", { waitUntil: "domcontentloaded" });
      await studio.locator(".shared-toolbar").waitFor();
      await checkMediaTabs(studio, open, read);
      assert.deepEqual(errors, []);
      return;
    }
    await float.click();
    await code(gma).filter({ hasText: "return 1" }).waitFor();
    const frame = shell(gma).getByRole("region", { name: "리소스 편집기" });
    const drag = async (x, y, dx, dy) => {
      await gma.mouse.move(x, y);
      await gma.mouse.down();
      await gma.mouse.move(x + dx, y + dy, { steps: 4 });
      await gma.mouse.up();
    };
    const initial = await frame.boundingBox();
    await drag(initial.x + 180, initial.y + 16, -400, -300);
    const moved = await frame.boundingBox();
    assert.equal(moved.x, 0);
    assert.equal(moved.y, 0);
    await drag(moved.width - 3, moved.height - 3, -600, -400);
    assert.equal((await frame.boundingBox()).width, registry.script.minSize.width);
    await button(gma, "최대화").click();
    assert.equal((await frame.boundingBox()).width, gma.viewportSize().width);
    await button(gma, "복원").click();
    await edit(gma, source.replace("1", "99"));
    // Trigger immediately, without waiting for Playwright animation settling during the debounce.
    await button(gma, "scrShell 닫기").evaluate(button => button.click());
    await text(gma, "저장 안 함").waitFor();
    await gma.waitForTimeout(900);
    assert.equal(read(script), source);
    assert.equal(await gma.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("gm.resourceEditor.geometry.v1"));
      return Object.keys(saved).sort().join(",");
    }), "height,width,x,y");
    await text(gma, "저장 안 함").click();
    await float.click();
    await code(gma).filter({ hasText: "return 1" }).waitFor();
    assert.equal((await frame.boundingBox()).width, registry.script.minSize.width);
    console.log("Viewport clamp, resize minimum, maximize, discard during debounce and geometry restore PASS");
    const held = text(gma, "자동 저장 보류");
    await edit(gma, "function scrShell() { return ( ; }");
    await held.waitFor();
    assert.match(await held.getAttribute("title"), /Expected an expression/);
    assert.equal(read(script), source);
    await edit(gma, "function scrShell() { return neverDeclaredFoo; }");
    await held.waitFor();
    assert.match(await held.getAttribute("title"), /neverDeclaredFoo/);
    assert.equal(read(script), source);
    console.log("Syntax errors and undeclared variables preserve the last saved script PASS");
    const delayed = source.replace("1", "77");
    await gma.evaluate(delayed => {
      const original = window.fetch;
      const gate = new Promise(resolve => { window.releaseLint = () => { window.fetch = original; resolve(); }; });
      window.fetch = async (url, init) => {
        if (String(url).endsWith("/local/gml/diagnostics") && JSON.parse(init.body).code === delayed) {
          await gate;
        }
        return original(url, init);
      };
    }, delayed);
    await edit(gma, delayed);
    await gma.waitForTimeout(1000);
    assert.equal(read(script), source);
    await edit(gma, "function scrShell() { return ( ; }");
    await gma.evaluate(() => window.releaseLint());
    await held.waitFor();
    assert.equal(read(script), source);
    console.log("Delayed diagnostics cannot save unchecked or superseded drafts PASS");
    const manualWrite = gma.waitForResponse(r => r.url().endsWith("/scripts/save"));
    await gma.keyboard.press("Control+s");
    assert.ok((await manualWrite).ok());
    assert.equal(read(script), "function scrShell() { return ( ; }");
    await gma.locator("main .cm-content").filter({ hasText: "return ( ;" }).waitFor();
    const auto = source.replace("1", "2");
    const written = gma.waitForResponse(r => r.url().endsWith("/scripts/save"));
    const start = Date.now();
    await edit(gma, auto);
    assert.ok((await written).ok());
    assert.ok(Date.now() - start >= 550);
    assert.equal(read(script), auto);
    await gma.locator("main .cm-content").filter({ hasText: "return 2" }).waitFor();
    await button(gma, "최소화").click();
    await gma.locator('button[title="셰이더"]').first().click();
    await gma.getByText("shShell", { exact: true }).first().click();
    await float.click();
    await checkCanvas(gma);
    const initialShader = await code(gma).innerText();
    await edit(gma, "void main() { broken = ; }");
    await held.waitFor();
    assert.equal(read(fragment), shader);
    await code(gma).click();
    await gma.keyboard.press("Control+a");
    await gma.keyboard.insertText(initialShader);
    await held.waitFor({ state: "hidden" });
    await button(gma, "최소화").click();
    await button(gma, "리소스 편집기 복원").waitFor();
    assert.equal(await shell(gma).locator("canvas").count(), 0);
    await button(gma, "리소스 편집기 복원").click();
    await checkCanvas(gma);
    await text(gma, "scrShell").first().click();
    await code(gma).filter({ hasText: "return 2" }).waitFor();
    assert.equal(await shell(gma).locator("canvas").count(), 0);
    await text(gma, "GMA에서 열기").click();
    await button(gma, "리소스 편집기 복원").waitFor();
    await gma.locator("main .cm-content:visible").filter({ hasText: "return 2" }).waitFor();
    console.log("GMA hub link, autosave, shared panes, WebGL suspend/resume PASS");

    await gma.locator("nav").getByTitle("익스텐션", { exact: true }).click();
    await checkDivider(gma, "익스텐션 속성 인스펙터 너비 조절");

    const embedded = gma.locator("main .compound-pane .cm-content:visible").first();
    for (const [type, name, subTarget, match] of [["object", "objShell", "Step_0.gml", "stepped"], ["timeline", "tlShell", "12", "later"]]) {
      await gma.goto(origin + registry[type].buildGmaUrl({ type, name, subTarget }));
      await gma.waitForURL(origin + "/");
      await embedded.filter({ hasText: match }).waitFor();
      const inspector = type === "object" ? "오브젝트 인스펙터 너비 조절" : "타임라인 모멘트 인스펙터 너비 조절";
      await checkDivider(gma, inspector);
      await float.click();
      await code(gma).filter({ hasText: match }).waitFor();
      await button(gma, "인스펙터 접기").click();
      await shell(gma).locator(".pane-inspector").waitFor({state:"hidden"});
      await button(gma, "인스펙터 펼치기").click();
      // The restored minimum-size window caps the inspector at 42% of the pane.
      await button(gma, "최대화").click();
      await checkDivider(shell(gma), inspector);
      await button(gma, "복원").click();
      await edit(gma, match + " = ;");
      await held.waitFor();
      assert.equal(read(type === "object" ? "objects/objShell/Step_0.gml" : "timelines/tlShell/moment_12.gml"), match + " = 1;");
      const changed = match + " = 2;";
      const written = gma.waitForResponse(r => r.request().method() === (type === "object" ? "POST" : "PUT") &&
        r.url().endsWith(type === "object" ? "/event/save" : "/timelines/tlShell"));
      await edit(gma, changed);
      assert.ok((await written).ok());
      await embedded.filter({ hasText: changed }).waitFor();
      await button(gma, "전체 닫기").click();
      await shell(gma).waitFor({ state: "detached" });
      if (type === "timeline") {
        await gma.locator("main .pane-inspector").getByTitle("더블클릭하여 설명 입력").first().dblclick();
        await gma.getByLabel("모멘트 0 설명", { exact: true }).fill("Opening");
        const inline = gma.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/timelines/tlShell"));
        await gma.keyboard.press("Control+s");
        assert.ok((await inline).ok());
        assert.match(read("timelines/tlShell/moment_0.gml"), /Opening/);
      }
      console.log(type, "deep link, embedded + floating, collapse, autosave and peer refresh PASS");
    }

    await checkMediaPanes(gma, origin, read, float);
    await checkGraphicsPanes(gma, origin, dir, float);
    await studio.addInitScript(() => localStorage.setItem("gm_code_editor_settings", JSON.stringify({ autoSave: false })));
    await studio.goto(origin + "/avoidance/");
    await studio.locator(".shared-toolbar").waitFor();
    await checkMediaTabs(studio, open, read);
    await checkGraphicsTabs(studio, open, dir);
    await checkStudioExplorer(studio, origin);
    await open("script", "scrShell");
    await code(studio).filter({ hasText: "return 2" }).waitFor();
    await open("script", "scrShell");
    assert.equal(await shell(studio).getByRole("tab").count(), 1);
    await studio.evaluate(() => {
      window.leaks = [];
      window.addEventListener("keydown", event => window.leaks.push(event.code));
    });
    await shell(studio).locator("[tabindex='-1']").first().focus();
    for (const key of ["Space","r","ArrowLeft","Shift","z","Control+z","Control+y","Delete","Backspace"])
      await studio.keyboard.press(key);
    assert.deepEqual(await studio.evaluate(() => window.leaks), []);
    const discard = source.replace("1", "3");
    await edit(studio, discard);
    assert.equal(await studio.evaluate(() => window.dispatchEvent(
      new Event("beforeunload", { cancelable: true }))), false);
    await button(studio, "scrShell 닫기").click();
    await text(studio, "취소").click();
    await code(studio).filter({ hasText: "return 3" }).waitFor();
    await button(studio, "전체 닫기").click();
    await text(studio, "저장 안 함").click();
    await shell(studio).waitFor({ state: "detached" });
    assert.equal(read(script), auto);
    await open("shader", "shShell");
    await checkCanvas(studio);
    const change = shader + " // changed";
    await edit(studio, change);
    const saved = studio.waitForResponse(r => r.url().endsWith("/shaders/save"));
    await studio.keyboard.press("Control+s");
    assert.ok((await saved).ok());
    assert.equal(read(fragment), change);
    await open("room", "rmShell");
    await shell(studio).getByRole("tabpanel").getByRole("group",{name:"룸 보기"}).waitFor();
    const popup = context.waitForEvent("page");
    await shell(studio).getByRole("button",{name:"GMA에서 열기",exact:true}).click();
    const room = await popup;
    await room.locator('main button[aria-selected=true]').filter({ hasText: "rmShell" }).waitFor();
    await room.waitForURL(origin + "/");
    await room.close();
    await shell(studio).getByTitle(/rmShell 닫기$/).click();
    console.log("Studio shortcuts, duplicate, cancel/discard, Ctrl+S, room link PASS");

    const objectFile = "objects/objShell/objShell.yy";
    const timelineFile = "timelines/tlShell/tlShell.yy";
    const yy = file => JSON.parse(read(file).replace(/,\s*([}\]])/g, "$1"));
    const objectBefore = yy(objectFile), timelineBefore = yy(timelineFile);
    await open("object", "objShell", "Step_0");
    await code(studio).filter({ hasText: "stepped = 2" }).waitFor();
    await studio.evaluate(() => { window.leaks = []; });
    await shell(studio).locator(".pane-inspector:visible button[aria-haspopup=listbox]").first().click();
    await shell(studio).getByRole("listbox").locator("input").press("Escape");
    await shell(studio).getByRole("listbox").waitFor({ state: "hidden" });
    await edit(studio, "stepped = 3;");
    await studio.keyboard.press("Control+z");
    await code(studio).filter({ hasText: "stepped = 2" }).waitFor();
    await edit(studio, "stepped = 3;");
    await shell(studio).getByText("Solid", { exact: true }).click();
    const properties = studio.waitForResponse(r => r.url().endsWith("/objShell/properties"));
    await studio.keyboard.press("Control+s");
    assert.ok((await properties).ok());
    assert.equal(read("objects/objShell/Step_0.gml"), "stepped = 3;");
    assert.equal(JSON.stringify(yy(objectFile)), JSON.stringify({ ...objectBefore, solid: true }));
    await open("object", "objShell", "Create_0.gml");
    await code(studio).filter({ hasText: "created = 1" }).waitFor();
    assert.equal(await shell(studio).getByRole("tab").count(), 2);
    await edit(studio, "created = 2;");
    await button(studio, "objShell / Create_0.gml 닫기").click();
    await text(studio, "취소").click();
    await open("timeline", "tlShell", 0);
    await code(studio).filter({ hasText: "started = 1" }).waitFor();
    assert.equal(read("objects/objShell/Create_0.gml"), "created = 2;");
    assert.equal(JSON.stringify(yy(objectFile)), JSON.stringify({ ...objectBefore, solid: true }));
    await open("timeline", "tlShell", 12);
    await code(studio).filter({ hasText: "later = 2" }).waitFor();
    assert.equal(await shell(studio).getByRole("tab").count(), 3);
    await shell(studio).locator(".pane-inspector:visible").getByText("12", { exact: true }).dblclick();
    await shell(studio).getByLabel("모멘트 12 번호", {exact:true}).fill("17");
    const renamed = studio.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/timelines/tlShell"));
    await studio.keyboard.press("Control+s");
    assert.ok((await renamed).ok());
    assert.equal(read("timelines/tlShell/moment_17.gml"), "later = 2;");
    assert.ok(!fs.existsSync(path.join(dir,"timelines/tlShell/moment_12.gml")));
    timelineBefore.momentList[1].moment = timelineBefore.momentList[1].evnt.eventNum = 17;
    assert.equal(JSON.stringify(yy(timelineFile)), JSON.stringify(timelineBefore));
    await edit(studio, "later = 3;");
    await button(studio, "tlShell / 17 닫기").click();
    await text(studio, "저장 안 함").click();
    assert.equal(read("timelines/tlShell/moment_17.gml"), "later = 2;");
    assert.deepEqual(await studio.evaluate(() => window.leaks), []);
    const conflict = async (route, method, body) => {
      const status = await studio.evaluate(async ({ route, method, body }) => {
        const response = await fetch(route, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        return response.status;
      }, { route, method, body });
      assert.equal(status, 409, route);
    };
    await conflict("/local/objects/objShell/properties", "POST",
      { spriteName: "sprOther", expectedProperties: { spriteName: "sprPrevious" } });
    await conflict("/local/objects/objShell/variables", "PUT",
      { properties: [], expectedProperties: [{ name: "removed_variable" }] });
    await conflict("/local/objects/objShell/event/save", "POST",
      { fileName: "Step_0.gml", expected: "stepped = 2;", code: "stepped = 4;" });
    await conflict("/local/timelines/tlShell", "PUT",
      { expectedMoments: [{ moment: 12, code: "later = 2;" }], moments: [] });
    assert.equal(read("objects/objShell/Step_0.gml"), "stepped = 3;");
    assert.equal(JSON.stringify(yy(objectFile)), JSON.stringify({ ...objectBefore, solid: true }));
    assert.equal(JSON.stringify(yy(timelineFile)), JSON.stringify(timelineBefore));
    assert.equal(read("timelines/tlShell/moment_17.gml"), "later = 2;");
    console.log("Stale property, event and timeline writes blocked PASS");
    console.log("Compound tabs, subTargets, shortcut isolation, flush, close guards, YY and GML roundtrip PASS");

    await open("script", "scrShell");
    await edit(studio, discard);
    await studio.route("**/local/scripts/save", route => route.fulfill({ status: 409, json: { error: "conflict" } }));
    await button(studio, "전체 닫기").click();
    await text(studio, "저장 후 닫기").click();
    await shell(studio).getByRole("alert").waitFor();
    assert.equal(read(script), auto);
    await studio.unroute("**/local/scripts/save");
    await button(studio, "전체 닫기").click();
    await text(studio, "저장 후 닫기").click();
    await shell(studio).waitFor({ state: "detached" });
    assert.equal(read(script), discard);
    await open("script", "scrShell");
    await code(studio).filter({ hasText: "return 3" }).waitFor();
    await edit(studio, source.replace("1", "4"));
    await gma.locator('header button[title*="프로젝트 전환"]').first().click();
    await selectProject(next);
    await studio.locator(".shared-toolbar .project-select").filter({ hasText: "ShellNext" }).waitFor();
    assert.equal(read(script), source.replace("1", "4"));
    assert.equal(fs.readFileSync(path.join(next, script), "utf8"), source);
    assert.deepEqual(metadata.map(read), originals);
    assert.equal(await shell(studio).count(), 0);
    assert.deepEqual(errors, []);
    console.log("Failed save recovery, save and close, workspace isolation and metadata PASS");
  } catch (error) {
    console.log(errors.slice(0, 5));
    console.log((await gma.locator("main").innerText({ timeout: 500 }).catch(() => "")).slice(-450));
    for (const page of [gma, studio]) console.log((await shell(page).innerText({ timeout: 500 }).catch(() => "")).slice(0, 300));
    throw error;
  } finally { await browser.close(); }
});
