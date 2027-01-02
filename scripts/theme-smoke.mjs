import assert from "node:assert/strict";
import { themes } from "../src/utils/colorThemes.js";

export async function checkStudioThemes(gma, studio, origin) {
  await gma.getByTitle("Settings", { exact: true }).click();
  await gma.locator('.theme-option:has(input[value="mint"])').click();
  await gma.getByRole("button", { name: "Save settings", exact: true }).click();
  await studio.goto(origin + "/avoidance/");
  const gear = studio.getByRole("button", { name: "탄막 스튜디오 설정", exact: true });
  const dialog = studio.locator(".studio-appearance");
  const choose = id => dialog.locator(`.theme-option:has(input[value="${id}"])`).click();
  const colors = () => studio.evaluate(() => {
    const background = selector => getComputedStyle(document.querySelector(selector)).backgroundColor;
    return {
      id: document.documentElement.dataset.theme,
      library: background(".gm-library"),
      editor: background(".gm-editor .cm-editor"),
      window: background(".resource-shell [data-shell-tools]"),
      floatingCode: background(".resource-shell .cm-editor")
    };
  });
  await gear.waitFor();
  await studio.getByLabel("리소스 검색").fill("scrShell");
  await studio.locator('.gm-resource[title="scrShell"]').dblclick();
  await studio.locator(".resource-shell .cm-editor").first().waitFor();
  await studio.locator(".gm-editor .cm-editor").first().waitFor();
  const initial = await colors();
  assert.equal(initial.id, "default");
  await gear.click();
  assert.equal(await dialog.locator('input[name="colorTheme"]').count(), 11);
  for (const theme of themes.slice(1)) {
    await choose(theme.id);
    const current = await colors();
    assert.equal(current.id, theme.id);
    assert.equal(current.editor, current.floatingCode);
    assert.equal(current.window, current.library);
    assert.notEqual(current.window, initial.window);
    assert.notEqual(current.editor, initial.editor);
  }
  await studio.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await colors(), initial);
  await gear.click();
  await choose("paper");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await studio.reload();
  await studio.locator(".resource-shell .cm-editor").first().waitFor();
  await studio.locator(".gm-editor .cm-editor").first().waitFor();
  assert.equal((await colors()).id, "paper");
  assert.equal((await colors()).floatingCode, "rgb(255, 255, 255)");
  await gma.reload();
  await gma.getByTitle("Settings", { exact: true }).waitFor();
  assert.equal(await gma.locator("html").getAttribute("data-theme"), "mint");
  console.log("Independent Studio themes, live floating editor, Escape and reload PASS");
}

export async function checkThemes(page) {
  const settings = page.getByTitle("Settings", { exact: true });
  const choose = id => page.locator(`.theme-option:has(input[value="${id}"])`).click();
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  const save = page.getByRole("button", { name: "Save settings", exact: true });
  const code = page.locator(".cm-editor:visible").first();
  await code.waitFor();
  const writes = [];
  page.on("request", request => {
    if (request.method() === "PUT") writes.push(new URL(request.url()).pathname);
  });
  const read = () => code.evaluate(editor => {
    const style = selector => getComputedStyle(document.querySelector(selector));
    const header = document.querySelector("#app > div > header");
    const probe = document.createElement("span");
    probe.className = "bg-[#292929]/95";
    document.body.append(probe);
    const translucent = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      id: document.documentElement.dataset.theme,
      scheme: style("html").colorScheme,
      workspace: style("#app > div").backgroundColor,
      text: style("#app > div").color,
      bar: getComputedStyle(header).backgroundColor,
      translucent,
      editor: getComputedStyle(editor).backgroundColor,
      keyword: getComputedStyle(editor.querySelector(".cm-line span")).color,
      height: header.offsetHeight,
      fontSize: getComputedStyle(editor.querySelector(".cm-line")).fontSize
    };
  });
  const original = await read();
  assert.equal(original.id, "default");
  assert.equal(original.workspace, "rgb(27, 27, 27)");
  assert.equal(original.bar, "rgb(34, 34, 34)");
  assert.equal(original.editor, "rgb(29, 29, 29)");
  await settings.click();
  assert.equal(await page.locator('input[name="colorTheme"]').count(), 11);
  const backgrounds = new Set();
  for (const theme of themes.slice(1)) {
    await choose(theme.id);
    const current = await read();
    assert.equal(current.id, theme.id);
    assert.equal(current.scheme, theme.mode);
    assert.equal(current.height, original.height);
    assert.equal(current.fontSize, original.fontSize);
    assert.equal(current.editor, current.workspace);
    assert.notEqual(current.text, original.text);
    assert.notEqual(current.keyword, original.keyword);
    assert.notEqual(current.bar, original.bar);
    assert.notEqual(current.translucent, original.translucent);
    backgrounds.add(current.workspace);
  }
  assert.equal(backgrounds.size, 10);
  await cancel.click();
  assert.deepEqual(await read(), original);
  await settings.click();
  await choose("paper");
  await save.click();
  await save.waitFor({ state: "hidden" });
  await page.reload();
  await settings.click();
  assert.equal(await page.locator('input[name="colorTheme"]:checked').inputValue(), "paper");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "paper");
  await choose("default");
  await save.click();
  await save.waitFor({ state: "hidden" });
  assert.equal(await page.locator("html").getAttribute("data-theme"), "default");
  assert.deepEqual(writes, []);
  console.log("11 themes, live editor colors, unchanged layout, cancel, persistence and local-only save PASS");
}
