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
export const studioPanes = [...panes, ["room", "rmShell", "canvas"]];
export const studioExternal = external.filter(([type])=>type!=="room");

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
  const editor = page.locator(".gm-editor");
  const object = entry("objShell");
  const floatObject = tree.getByRole("button", {name:"objShell 플로팅 창으로 열기",exact:true});
  await editor.getByRole("button",{name:"편집기 접기"}).click();
  await object.click();
  assert.equal(await object.getAttribute("aria-current"),"true");
  assert.equal(await shell.count(),0);
  const inlineObject = tree.getByRole("button",{name:"objShell Studio 코드 편집기에서 열기"});
  await inlineObject.click();
  await editor.locator('.cm-content[aria-label="objects/objShell/Step_0.gml"]').waitFor();
  assert.equal(await shell.count(),0);
  await editor.getByRole("button",{name:"Create",exact:true}).click();
  await editor.getByRole("button",{name:"편집기 접기"}).click();
  await inlineObject.press("Enter");
  await editor.locator('.cm-content[aria-label="objects/objShell/Create_0.gml"]').waitFor();
  assert.equal(await shell.count(),0);
  await floatObject.click();
  await active.locator(".cm-content").filter({hasText:"created ="}).first().waitFor();
  await shell.getByTitle("전체 닫기",{exact:true}).click();
  await shell.waitFor({state:"detached"});
  console.log("Object code button opens the right panel, retains the event and floats only on request PASS");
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
  await entry("scrShell").dblclick();
  await page.locator(".local-banner").filter({ hasText: "Studio save blocked" }).waitFor();
  assert.equal(await shell.count(), 0);
  assert.equal(await inline.textContent(), draft);
  await page.unroute(endpoint);
  await entry("scrShell").press("Enter");
  const floatingCode = active.locator(".cm-content");
  await floatingCode.filter({ hasText: "from Studio" }).waitFor();
  await floatingCode.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(originalCode);
  const saved = page.waitForResponse(response => response.url().endsWith("/local/scripts/save"));
  await page.keyboard.press("Control+s");
  assert.ok((await saved).ok());
  await page.waitForFunction(text => document.querySelector(".gm-editor .cm-content")?.textContent === text, originalCode);
  console.log("Studio inline draft, failed save guard, Enter retry, shell Ctrl+S and inline refresh PASS");

  let count = 0;
  for (const [type, name, selector] of studioPanes) {
    const row = entry(name);
    assert.equal(await row.getAttribute("data-resource-type"), type);
    if (type==="object") {
      await floatObject.click();
      await inline.waitFor();
    } else await row.dblclick();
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
  assert.equal(await shell.getByRole("tab").count(), studioPanes.length);
  const region = shell.getByRole("region", { name: "리소스 편집기" });
  assert.equal(await region.count(), 1);
  // A native undo on the shell background must not reach the last input.
  await region.focus();
  for (const shortcut of ["Control+z", "Control+y"]) {
    await page.keyboard.press(shortcut);
    assert.equal(await search.inputValue(), "Shell");
    assert.ok(await region.evaluate(node => node.contains(document.activeElement)));
  }
  console.log("Studio explorer search, inline GML, eleven floating panes, keyboard restore and deduplication PASS");

  for (const [type, name] of studioExternal) {
    assert.equal(await entry(name).getAttribute("data-resource-type"), type);
    const url = origin + registry[type].buildGmaUrl({ name });
    const opened = context.waitForEvent("page");
    const requested = context.waitForEvent("request", request => request.isNavigationRequest() && request.url() === url);
    await entry(name).dblclick();
    const [popup] = await Promise.all([opened, requested]);
    try {
      await popup.locator('main button[aria-selected=true]').filter({ hasText: name }).waitFor();
      await popup.waitForURL(origin + "/");
      assert.equal(await popup.evaluate(() => window.opener === null), true);
    } finally { await popup.close(); }
    assert.equal(await shell.getByRole("tab").count(), studioPanes.length);
    assert.equal(page.url(), original);
  }
  await shell.getByTitle("전체 닫기", { exact: true }).click();
  await shell.waitFor({ state: "detached" });
  await search.fill("");
  console.log("Studio explorer tileset, sequence and extension GMA URLs and selected resources PASS");
}
