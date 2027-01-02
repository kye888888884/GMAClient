import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

export async function checkEventMenu({ gma, studio, origin, read, dir }) {
  const folder = "objects/objShell/";
  const code = key => read(folder + key + ".gml");
  const exists = key => fs.existsSync(path.join(dir, folder + key + ".gml"));
  const metadata = () => JSON.parse(read(folder + "objShell.yy").replace(/,\s*([}\]])/g, "$1"));
  const pickerLayout = async picker => {
    await picker.getByPlaceholder("이벤트 이름 또는 카테고리 검색").waitFor();
    assert.ok(await picker.getByRole("button", { name: /Create.*추가됨/ }).isDisabled());
    return picker.evaluate(dialog => {
      const category = dialog.querySelector("aside button");
      const option = dialog.querySelector("main button");
      return [dialog.offsetWidth, dialog.offsetHeight, category.offsetWidth,
        category.offsetHeight, option.offsetWidth, option.offsetHeight,
        ...Array.from(dialog.querySelectorAll("aside button"), button => button.textContent)];
    });
  };
  const choose = async (page, button, remove = false) => {
    await button.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "이벤트 작업" });
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["이벤트 제거", "이벤트 변경"]);
    await menu.getByText(remove ? "이벤트 제거" : "이벤트 변경").click();
    if (remove) return;
    const picker = page.getByRole("dialog", { name: /이벤트 변경/ });
    await picker.waitFor();
    assert.ok(await picker.getByRole("button", { name: /Create.*추가됨/ }).isDisabled());
    return picker;
  };
  const item = name => gma.locator("main .object-inspector").getByRole("button", { name, exact: true });
  const endpoint = "/local/objects/objShell/event/change";
  const original = code("Step_0");
  await gma.locator("main .object-inspector").getByRole("button", { name: /이벤트 추가/ }).click();
  const gmaAdd = gma.getByRole("dialog", { name: /이벤트 추가/ });
  const layout = await pickerLayout(gmaAdd);
  await gma.keyboard.press("Escape");
  await gmaAdd.waitFor({ state: "detached" });
  const pick = await choose(gma, item("Step"));
  await pick.getByRole("button", { name: "Step", exact: true }).click();
  assert.ok(await pick.getByRole("button", { name: /Step.*추가됨/ }).isDisabled());
  const change = gma.waitForResponse(r => r.url().endsWith(endpoint));
  await pick.getByText("Begin Step", { exact: true }).click();
  const response = await change;
  assert.ok(response.ok(), await response.text());
  await gma.locator('main [data-event-pane-file="Step_1.gml"] .cm-content').waitFor();
  assert.equal(exists("Step_0"), false);
  assert.equal(code("Step_1"), original);
  assert.equal(metadata().eventList.find(e => e.eventType === 3 && e.eventNum === 1)?.unknown, "preserve");
  const duplicate = await gma.request.post(origin + endpoint, {
    data: { fileName: "Step_1.gml", eventType: 0, eventNum: 0 }
  });
  assert.equal(duplicate.status(), 409);
  assert.equal(code("Step_1"), original);
  assert.equal(code("Create_0"), "created = 1;");
  await choose(gma, item("Begin Step"), true);
  await gma.getByRole("alertdialog").getByText("취소").click();
  console.log("GMA change, duplicate protection, original code, extra YY fields and cancel PASS");

  await studio.goto(origin + "/avoidance/");
  await studio.getByLabel("리소스 검색").fill("objShell");
  await studio.getByRole("button",{name:"objShell Studio 코드 편집기에서 열기"}).click();
  const tab = key => studio.locator('.gm-events button[title="' + key + '.gml"]');
  const save = async () => {
    const saved = studio.waitForResponse(r => r.url().endsWith("/api/local/avoidance/save"));
    await studio.getByRole("button", { name: "프로젝트 저장", exact: true }).click();
    const response = await saved;
    assert.ok(response.ok(), await response.text());
  };
  const picker = await choose(studio, tab("Step_1"));
  await picker.getByRole("button", { name: "Destroy", exact: true }).click();
  await tab("Destroy_0").waitFor();
  assert.equal(exists("Destroy_0"), false);
  await save();
  assert.equal(code("Destroy_0"), original);
  assert.equal(metadata().eventList.find(e => e.eventType === 1)?.unknown, "preserve");
  assert.equal(exists("Step_1"), false);
  console.log("Studio inline event change, selection and save PASS");
  studio.once("dialog", popup => popup.accept());
  await choose(studio, tab("Destroy_0"), true);
  await tab("Destroy_0").waitFor({ state: "detached" });
  await save();
  assert.equal(exists("Destroy_0"), false);
  assert.equal(code("Create_0"), "created = 1;");
  assert.equal(metadata().eventList.length, 1);
  console.log("Studio remove and save PASS");
  await studio.getByRole("button", { name: "이벤트 추가", exact: true }).click();
  const add = studio.getByRole("dialog", { name: /이벤트 추가/ });
  assert.deepEqual(await pickerLayout(add), layout);
  assert.equal(await studio.locator(".gm-add-event select").count(), 0);
  console.log("GMA and Studio share the event picker layout, categories and disabled events PASS");
  await add.getByText("Destroy", { exact: true }).click();
  await tab("Destroy_0").waitFor();
  const editor = studio.locator('.gm-editor .cm-content[aria-label$="Destroy_0.gml"]');
  await editor.click();
  await studio.keyboard.insertText("edited = 42;");
  const draftPicker = await choose(studio, tab("Destroy_0"));
  await draftPicker.getByPlaceholder("이벤트 이름 또는 카테고리 검색").fill("Alarm 3");
  await draftPicker.getByText("Alarm 3", { exact: true }).click();
  await tab("Alarm_3").waitFor();
  await save();
  assert.equal(code("Alarm_3"), "edited = 42;");
  console.log("Studio add, search and move unsaved code PASS");
  await studio.getByRole("button", { name: "objShell 플로팅 창으로 열기", exact: true }).click();
  const shell = studio.locator(".resource-shell");
  const alarm = shell.locator(".object-inspector").getByRole("button", { name: "Alarm 3", exact: true });
  const floating = await choose(studio, alarm);
  await floating.getByText("Destroy", { exact: true }).click();
  const destroy = shell.locator(".object-inspector").getByRole("button", { name: "Destroy", exact: true });
  await destroy.waitFor();
  assert.equal(code("Destroy_0"), "edited = 42;");
  await choose(studio, destroy, true);
  await shell.getByRole("alertdialog").getByRole("button", { name: "삭제", exact: true }).click();
  await destroy.waitFor({ state: "detached" });
  assert.equal(exists("Destroy_0"), false);
  assert.equal(metadata().eventList.length, 1);
  console.log("Studio floating GMA object editor change and confirmed remove PASS");
}
