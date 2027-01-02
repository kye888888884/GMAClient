import assert from "node:assert/strict";

const line = parent => parent.locator(".cm-content:visible .cm-line").first();
const floating = page => line(page.locator(".resource-shell"));
async function size(target, pixels) {
  await target.waitFor();
  const handle = await target.elementHandle();
  await target.page().waitForFunction(({ node, pixels }) =>
    getComputedStyle(node).fontSize === pixels + "px", { node: handle, pixels });
  await handle.dispose();
}

async function zoom(target, deltaY, pixels) {
  const page = target.page();
  const before = await target.innerText();
  const ratio = await page.evaluate(() => devicePixelRatio);
  await target.hover();
  await page.keyboard.down("Control");
  try { await page.mouse.wheel(0, deltaY); }
  finally { await page.keyboard.up("Control"); }
  await size(target, pixels);
  assert.equal(await target.innerText(), before);
  assert.equal(await page.evaluate(() => devicePixelRatio), ratio);
}

export async function checkEditorFonts({ gma, studio, origin, open, float }) {
  const embedded = line(gma.locator("main"));
  await size(embedded, 13);
  await zoom(embedded, -120, 14);
  await float.click();
  await size(floating(gma), 14);
  await zoom(floating(gma), 120, 13);
  await gma.locator(".resource-shell").getByTitle("전체 닫기", { exact: true }).click();
  console.log("GMA embedded and floating Ctrl+wheel, no page zoom or text changes PASS");

  await studio.goto(origin + "/avoidance/");
  const inline = line(studio.locator(".gm-editor"));
  await size(inline, 13);
  const gear = studio.getByTitle("탄막 스튜디오 설정", { exact: true });
  const dialog = studio.locator(".studio-appearance");
  await gear.click();
  const weight = dialog.getByLabel("폰트 굵기");
  await weight.selectOption("700");
  await dialog.getByRole("button", { name: "2칸" }).click();
  await dialog.getByLabel(/폰트 합자/).uncheck();
  await dialog.getByLabel(/자동 줄 바꿈/).check();
  const slider = dialog.getByRole("slider", { name: "폰트 크기" });
  await slider.press("ArrowRight");
  await size(inline, 14);
  await size(embedded, 14);
  const settings = await inline.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.fontWeight, style.fontVariantLigatures, style.tabSize,
      el.closest(".cm-content").classList.contains("cm-lineWrapping")];
  });
  assert.deepEqual(settings, ["700", "none", "2", true]);
  const sample = dialog.locator("pre");
  await sample.evaluate(el => el.scrollIntoView({ block: "center" }));
  await zoom(sample, -120, 15);
  assert.equal(await slider.inputValue(), "15");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await zoom(inline, -120, 16);
  await size(embedded, 16);
  await inline.click();
  await studio.keyboard.press("Alt+KeyZ");
  await studio.locator(".gm-editor .cm-lineWrapping").waitFor({ state: "detached" });
  await open("shader", "shShell", "vsh");
  await size(floating(studio), 16);
  await zoom(floating(studio), 120, 15);
  await size(inline, 15);
  await studio.getByRole("button", { name: "GLSL 변환", exact: true }).click();
  const converter = studio.getByRole("dialog", { name: "Shadertoy 변환" });
  await zoom(converter.locator("textarea").first(), -120, 16);
  await zoom(converter.locator("textarea").last(), 120, 15);
  await converter.getByRole("button", { name: "닫기" }).click();
  await studio.locator(".resource-shell").getByTitle("전체 닫기", { exact: true }).click();
  await studio.reload();
  await size(inline, 15);
  console.log("Shared settings, Studio inline and floating GLSL, live preview, storage and Alt+Z PASS");

  // Dispatch cancelable events at the limits to check browser zoom stays blocked.
  const testWheel = (node, ctrlKey, deltaY, count = 1) => node.evaluate((el, args) => {
    for (let i = 0; i < args.count; i++) {
      const wheel = new WheelEvent("wheel", { ...args, bubbles: true, cancelable: true });
      el.dispatchEvent(wheel);
      if (wheel.defaultPrevented !== args.ctrlKey) return false;
    }
    return true;
  }, { ctrlKey, deltaY, count });
  assert.ok(await testWheel(inline, false, 120));
  await size(inline, 15);
  assert.ok(await testWheel(inline, true, -120, 12));
  await size(inline, 24);
  assert.ok(await testWheel(inline, true, 120, 16));
  await size(inline, 10);
  await gear.click();
  await dialog.getByRole("button", { name: "기본값으로 초기화" }).click();
  await size(inline, 13);
  await size(embedded, 13);
  assert.equal(await weight.inputValue(), "400");
  console.log("Regular scrolling, 10–24px limits and cross-tab reset PASS");
}
