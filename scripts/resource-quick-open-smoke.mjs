import assert from "node:assert/strict";
import { panes, external, studioPanes, studioExternal } from "./studio-explorer-smoke.mjs";
import { indexResources, projectEntries, searchResources } from "../src/editor-shell/resourceSearch.ts";
import { registry } from "../src/editor-shell/registry.ts";

function checkLargeIndex() {
  const scripts = Array.from({ length: 10000 }, (_, i) => ({ name: "scrTest" + i }));
  const favorite = { type: "script", name: "scrTest99" };
  const recent = { type: "script", name: "scrTest80" };
  const resources = { scripts, notes: [{ name: "ignore" }], fonts: [{ name: "fntUI", path: "fonts/ui/fntUI.yy" }] };
  const index = indexResources([...projectEntries(resources), favorite], [favorite], [recent]);
  assert.equal(index.length, 10001);
  assert.deepEqual(searchResources(index, "").slice(0, 2).map(item => item.ref), [favorite, recent]);
  assert.equal(searchResources(index, "scrTEST9")[0].ref.name, "scrTest9");
  assert.equal(searchResources(index, "스크립트 Test9999")[0].ref.name, "scrTest9999");
  assert.equal(searchResources(index, "fonts\\ui")[0].ref.name, "fntUI");
  console.log("10,001 resources, duplicate removal, priority, Korean types and stored paths PASS");
}

const picker = page => page.getByRole("dialog", { name: "리소스 빠른 열기" });
const input = page => picker(page).getByRole("combobox");
const results = page => picker(page).getByRole("option");
const current = page => picker(page).getByRole("option", { selected: true });
const shell = page => page.locator(".resource-shell");
const selected = (page, name) => page.locator("main button[aria-selected=true]:visible").filter({ hasText: name });
const hotkey = async page => {
  await page.keyboard.press("Control+p");
  await input(page).waitFor();
  assert.ok(await input(page).evaluate(node => node === document.activeElement));
};
async function choose(page, name, query = name) {
  await hotkey(page);
  await input(page).fill(query);
  await current(page).filter({ hasText: name }).waitFor();
  await input(page).press("Enter");
  await picker(page).waitFor({ state: "detached" });
}
async function floating(page, entries = panes) {
  let count = 0;
  for (const [type, name, selector] of entries) {
    await choose(page, name, registry[type].label + " " + name);
    await shell(page).getByRole("tab", { selected: true, name: new RegExp(name) }).waitFor();
    await shell(page).getByRole("tabpanel").locator(selector).first().waitFor();
    assert.equal(await shell(page).getByRole("tab").count(), ++count);
  }
  await shell(page).getByTitle("최소화", { exact: true }).click();
  await choose(page, "scrShell", "SCRIPTS\\scrshell");
  await shell(page).getByRole("tabpanel").locator(".cm-content").waitFor();
  assert.equal(await shell(page).getByRole("tab").count(), count);
  await shell(page).getByTitle("전체 닫기", { exact: true }).click();
  await shell(page).waitFor({ state: "detached" });
}

export async function checkQuickOpen({ gma, studio, origin, edit, read, next, selectProject }) {
  checkLargeIndex();
  const original = read();
  const inline = gma.locator("main .cm-content:visible").first();
  await inline.click();
  await hotkey(gma);
  await input(gma).fill("scrSample");
  await current(gma).filter({ hasText: "scrSample1" }).waitFor();
  assert.equal(await current(gma).getAttribute("aria-setsize"), "45");
  assert.ok(await results(gma).count() <= 20);
  await input(gma).press("ArrowUp");
  await current(gma).filter({ hasText: "scrSample45" }).waitFor();
  await input(gma).press("PageUp");
  assert.ok(Number(await current(gma).getAttribute("aria-posinset")) < 45);
  await input(gma).fill("missingResource");
  await picker(gma).getByText("일치하는 리소스가 없습니다.").waitFor();
  await input(gma).fill("SHELL");
  assert.equal(await results(gma).count(), 14);
  await input(gma).dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await input(gma).press("Escape");
  await picker(gma).waitFor({ state: "detached" });
  assert.ok(await inline.evaluate(node => node === document.activeElement));
  // Let the explorer finish scrolling before opening its scroll-dismissed menu.
  await selected(gma, "scrShell").scrollIntoViewIfNeeded();
  await gma.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await selected(gma, "scrShell").click({ button: "right" });
  await gma.getByRole("button", { name: "즐겨찾기에 추가", exact: true }).click();
  await gma.getByRole("button", { name: "리소스 빠른 열기" }).click();
  await current(gma).filter({ hasText: "scrShell" }).waitFor();
  await input(gma).press("Escape");
  console.log("CodeMirror shortcut, focus, IME, virtual list, page navigation, 14 kinds and favorites PASS");

  await floating(gma);
  for (const [, name] of external) {
    await choose(gma, name);
    await selected(gma, name).waitFor();
  }
  console.log("GMA ten floating panes, minimize/restore, deduplication and four embedded destinations PASS");

  await studio.addInitScript(() => localStorage.setItem("gm_code_editor_settings", JSON.stringify({ autoSave: false })));
  await studio.goto(origin + "/avoidance/");
  const search = studio.getByLabel("리소스 검색");
  await search.fill("does-not-match");
  await studio.getByRole("button", { name: "리소스 빠른 열기" }).click();
  await input(studio).fill("Tools/Native");
  await current(studio).filter({ hasText: "extShell" }).waitFor();
  await input(studio).press("Escape");
  assert.equal(await search.inputValue(), "does-not-match");
  await studio.getByRole("button",{name:"편집기 접기",exact:true}).click();
  await choose(studio,"objShell");
  await studio.locator('.gm-editor .cm-content[aria-label="objects/objShell/Step_0.gml"]').waitFor();
  assert.equal(await shell(studio).count(),0);
  await floating(studio,studioPanes.filter(([type])=>type!=="object"));
  for (const [type, name] of studioExternal) {
    const opened = studio.context().waitForEvent("page");
    const url = origin + registry[type].buildGmaUrl({ name });
    const navigation = studio.context().waitForEvent("request", r => r.isNavigationRequest() && r.url() === url);
    await choose(studio, name);
    const [popup] = await Promise.all([opened, navigation]);
    try {
      await selected(popup, name).waitFor();
      assert.equal(await popup.evaluate(() => window.opener === null), true);
    } finally { await popup.close(); }
  }
  console.log("Studio independent tree filter, inline object, ten floating panes and three safe GMA links PASS");

  await choose(studio, "scrShell");
  const draft = "function scrShell() { return 88; }";
  await edit(studio, draft);
  const endpoint = "**/local/scripts/save";
  await studio.route(endpoint, route => route.fulfill({ status: 409, json: { error: "blocked" } }));
  await choose(studio, "fntShell");
  await shell(studio).getByRole("alert").waitFor();
  assert.equal(await shell(studio).getByRole("tab").count(), 1);
  assert.equal(await shell(studio).locator(".cm-content").textContent(), draft);
  assert.equal(read(), original);
  await studio.unroute(endpoint);
  await shell(studio).getByTitle("전체 닫기", { exact: true }).click();
  const guard = studio.getByRole("dialog", { name: "변경사항 저장" });
  await guard.dispatchEvent("keydown", { code: "KeyP", key: "p", ctrlKey: true, bubbles: true });
  assert.equal(await picker(studio).count(), 0);
  await guard.getByText("저장 안 함").click();
  await shell(studio).waitFor({ state: "detached" });

  await hotkey(gma);
  const duplicate = await gma.evaluate(async () => (await fetch("/local/particles/duplicate", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceName: "psShell", newName: "psQuick" })
  })).status);
  assert.equal(duplicate, 201);
  await input(gma).fill("psQuick");
  await current(gma).filter({ hasText: "psQuick" }).waitFor();
  await input(gma).press("Escape");
  await gma.locator('header button[title*="프로젝트 전환"]').first().click();
  await selectProject(next);
  await studio.locator(".shared-toolbar .project-select").filter({ hasText: "ShellNext" }).waitFor();
  await hotkey(studio);
  await input(studio).fill("psQuick");
  await picker(studio).getByText("일치하는 리소스가 없습니다.").waitFor();
  console.log("Failed save, modal isolation, live catalog refresh and project switch PASS");
}
