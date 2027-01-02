import assert from "node:assert/strict";

const shell = page => page.locator(".resource-shell");
const tabs = page => shell(page).getByRole("tab");
const active = page => shell(page).getByRole("tabpanel");
const button = (page,title) => shell(page).getByTitle(title,{exact:true});
const read = page => page.evaluate(() => {
  const key = Object.keys(sessionStorage).find(k=>k.startsWith("gm.resourceEditor.session.v1.") && k.includes("ShellFirst"));
  return key && { key, saved:JSON.parse(sessionStorage.getItem(key)) };
});

async function checkFontPreference(page) {
  for (const fontSize of [18,13]) {
    await page.evaluate(fontSize => {
      const detail = {fontFamily:"",fontSize,fontWeight:fontSize === 18 ? 700 : 400,ligatures:fontSize === 13};
      window.dispatchEvent(new CustomEvent("gm-code-editor-settings-change",{detail}));
    },fontSize);
    await page.waitForFunction(fontSize => {
      const text = document.querySelector('.resource-shell [role=tabpanel]:not([hidden]) .cm-content');
      if (!text) return false;
      const style = getComputedStyle(text);
      return style.fontSize === fontSize+"px" && style.fontWeight === (fontSize === 18 ? "700" : "400")
        && style.fontVariantLigatures === (fontSize === 18 ? "none" : "normal");
    },fontSize);
  }
}

export async function checkEditorSession({ gma, studio, origin, open, selectProject, dir, next }) {
  await gma.getByRole("button",{name:"플로팅 창으로 열기",exact:true}).click();
  await active(gma).locator(".cm-content").waitFor();
  await checkFontPreference(gma);
  const frame = shell(gma).getByRole("region");
  const original = await frame.boundingBox();
  await button(gma,"최대화").click();
  await gma.reload();
  await active(gma).locator(".cm-content").filter({hasText:"return 1"}).waitFor();
  assert.equal((await frame.boundingBox()).width,gma.viewportSize().width);
  await button(gma,"복원").click();
  assert.deepEqual(await frame.boundingBox(),original);
  await gma.goto(origin+"/?tab=rooms&open=rmShell");
  await gma.locator("main button[aria-selected=true]").filter({hasText:"rmShell"}).waitFor();
  await button(gma,"리소스 편집기 복원").waitFor();
  await button(gma,"리소스 편집기 복원").click();
  await button(gma,"전체 닫기").click();
  await shell(gma).waitFor({state:"detached"});
  assert.equal(await read(gma),undefined);
  console.log("GMA restore, maximize, original bounds, explicit deep link precedence and close-all PASS");

  await studio.goto(origin+"/avoidance/");
  await studio.locator(".shared-toolbar").waitFor();
  await open("sound","sndShell");
  await active(studio).locator(".sound-pane canvas").waitFor();
  await open("sprite","sprShell");
  await active(studio).locator(".sprite-editor-viewport canvas").first().waitFor();
  await open("timeline","tlShell",12);
  await active(studio).locator(".cm-content").filter({hasText:"later = 1"}).waitFor();
  await open("object","objShell","Step_0");
  const code = active(studio).locator(".cm-content").filter({hasText:"stepped = 1"});
  await code.waitFor();
  await open("shader","shShell");
  await active(studio).getByText(".vsh (Vertex)",{exact:true}).click();
  await tabs(studio).filter({hasText:"objShell"}).click();
  const {key,saved} = await read(studio);
  assert.equal(saved.tabs.length,5);
  assert.ok(key.includes(".studio:"));
  assert.ok(!/stepped|dirty|handle|originalCode|undo|playing/.test(JSON.stringify(saved)));
  await button(studio,"최소화").click();
  const requests = [];
  const track = request => {
    const name = new URL(request.url()).pathname;
    if (/\/local\/(sprites\/sprShell\/editor-layers|sounds\/sndShell\/audio|timelines\/tlShell)$/.test(name)) requests.push(name);
  };
  studio.on("request",track);
  await studio.setViewportSize({width:830,height:540});
  await studio.reload();
  await button(studio,"리소스 편집기 복원").waitFor();
  assert.equal(await shell(studio).locator("[role=tabpanel]").count(),0);
  await button(studio,"리소스 편집기 복원").click();
  await code.waitFor();
  assert.deepEqual(requests,[]);
  studio.off("request",track);
  assert.equal(await tabs(studio).count(),5);
  assert.equal(await shell(studio).locator("[role=tabpanel]").count(),1);
  const rect = await shell(studio).getByRole("region").boundingBox();
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 830 && rect.y + rect.height <= 540);
  await studio.setViewportSize({width:1540,height:940});
  await tabs(studio).filter({hasText:"tlShell"}).click();
  await active(studio).locator(".cm-content").filter({hasText:"later = 1"}).waitFor();
  await tabs(studio).filter({hasText:"shShell"}).click();
  await active(studio).locator(".cm-content").filter({hasText:"gl_Position"}).waitFor();
  await checkFontPreference(studio);
  console.log("Studio tab order, minimize, viewport clamp, deferred loads, event, moment, shader stage and live code font settings PASS");

  await studio.evaluate(({key,saved}) => {
    saved.tabs.push(saved.tabs[0], null, {type:"__proto__",name:"bad"}, {type:"font",name:"missing"},
      {type:"tileset",name:"tsShell"});
    saved.bounds = { width:"bad" };
    sessionStorage.setItem(key,JSON.stringify(saved));
  },{key,saved});
  await studio.reload();
  await code.waitFor();
  assert.deepEqual((await read(studio)).saved.tabs.map(item=>item.name),saved.tabs.map(item=>item.name));
  assert.equal(await tabs(studio).count(),5);
  await gma.locator('header button[title*="프로젝트 전환"]').first().click();
  await selectProject(next);
  const project = name => studio.locator(".shared-toolbar .project-select").filter({hasText:name});
  await project("ShellNext").waitFor();
  assert.equal(await shell(studio).count(),0);
  await gma.locator('header button[title*="프로젝트 전환"]').first().click();
  await selectProject(dir);
  await project("ShellFirst").waitFor();
  await code.waitFor();
  assert.equal(await tabs(studio).count(),5);
  await button(studio,"전체 닫기").click();
  await shell(studio).waitFor({state:"detached"});
  await studio.reload();
  await project("ShellFirst").waitFor();
  assert.equal(await shell(studio).count(),0);
  assert.equal(await read(studio),undefined);
  console.log("Filtered invalid, deleted, duplicate and GMA-only tabs, project switch roundtrip and no reopen after close PASS");

  // A slow catalog must not replace a user's new editor or resurrect closed tabs.
  await studio.evaluate(({key,saved}) => {
    sessionStorage.setItem(key,JSON.stringify(saved));
    localStorage.setItem("gm_code_editor_settings", JSON.stringify({autoSave:false}));
  },{key,saved});
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const route = "**/api/local/project";
  await studio.route(route, async request => { await held; await request.continue(); });
  const catalog = studio.waitForResponse(response => response.url().endsWith("/api/local/project"));
  await studio.reload({waitUntil:"domcontentloaded"});
  await project("ShellFirst").waitFor();
  await open("script","scrShell");
  const script = active(studio).locator(".cm-content");
  await script.click();
  await studio.keyboard.press("Control+a");
  await studio.keyboard.insertText("draft_only_in_memory");
  await tabs(studio).filter({hasText:"*"}).waitFor();
  release();
  await catalog;
  await studio.unroute(route);
  assert.equal(await tabs(studio).count(),1);
  assert.equal(await script.textContent(),"draft_only_in_memory");
  const snapshot = (await read(studio)).saved;
  assert.deepEqual(snapshot.tabs,[{type:"script",name:"scrShell"}]);
  assert.ok(!JSON.stringify(snapshot).includes("draft_only_in_memory"));
  assert.equal(await studio.evaluate(() => window.dispatchEvent(new Event("beforeunload",{cancelable:true}))),false);
  await button(studio,"전체 닫기").click();
  await shell(studio).getByText("저장 안 함",{exact:true}).click();
  await shell(studio).waitFor({state:"detached"});
  await studio.evaluate(key => sessionStorage.setItem(key,"invalid json"),key);
  await studio.reload();
  await project("ShellFirst").waitFor();
  assert.equal(await shell(studio).count(),0);
  await open("script","scrShell");
  await script.filter({hasText:"return 1"}).waitFor();
  console.log("Slow restore race, draft exclusion, unload guard, discard and corrupt storage recovery PASS");
}
