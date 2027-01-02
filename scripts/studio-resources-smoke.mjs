import assert from "node:assert/strict";
import { registry, gmaTabs } from "../src/editor-shell/registry.ts";
import { parseGmJson } from "../project/gmYySchema.js";

export async function checkStudioResources({studio: page, origin, read}) {
  const button = name => page.getByRole("button", { name, exact:true });
  const menu = name => page.getByRole("menuitem", { name, exact:true });
  const row = name => page.locator('.gm-resource[title="' + name + '"]');
  const folder = name => page.locator('.gm-folder[title="' + name + '"]');
  const input = page.locator(".studio-name-input");
  const rename = async name => {
    await input.fill(name);
    await input.press("Enter");
  };
  page.on("pageerror", error => console.error(error.message));
  page.on("response", async response => {
    if (response.status() >= 400 && response.url().startsWith(origin + "/local/"))
      console.log(response.url(), (await response.text().catch(()=>"")).slice(0,280));
  });
  await page.goto(origin + "/avoidance/");
  await page.locator(".shared-toolbar").waitFor();
  try {
    await button("폴더 추가").click();
    await rename("시험");
    await folder("시험").waitFor();
    for (const { type, label } of Object.values(registry)) {
      await button("리소스 추가").click();
      assert.equal(await page.getByRole("menuitem").count(), 14);
      await menu(label).click();
      await input.waitFor();
      assert.ok(await input.evaluate(node => node === document.activeElement && node.selectionEnd === node.value.length));
      const initial = await input.inputValue();
      const name = "test_" + type;
      await rename(name);
      await row(name).waitFor();
      const yy = id => parseGmJson(read(gmaTabs[type] + "/" + id + "/" + id + ".yy"));
      assert.equal(yy(name).parent.path, "folders/시험.yy");
      await row(name).click({ button:"right" });
      await menu("리소스 복제").click();
      await input.waitFor();
      const copy = await input.inputValue();
      await input.press("Escape");
      await row(copy).waitFor();
      assert.equal(yy(copy).name, copy);
      assert.equal(yy(copy).parent.path, "folders/시험.yy");
      const data = parseGmJson(read("ShellFirst.yyp"));
      for (const id of [name,copy]) assert.ok(data.resources.some(r => r.id.name === id));
      assert.ok(!data.resources.some(r => r.id.name === initial));
      console.log(type, "creation, rename and duplicate PASS");
    }
    await row("test_object").click();
    assert.equal(await page.locator(".resource-shell").count(),0);
    const requests = [];
    page.on("request", request => { if (request.url().endsWith("/rename")) requests.push(request.url()); });
    await page.keyboard.press("F2");
    await input.fill("invalid name!");
    await input.press("Escape");
    assert.equal(requests.length, 0);
    await page.keyboard.press("F2");
    await rename("scrShell");
    await row("test_object").waitFor();
    await page.locator(".gm-tree-add:enabled").waitFor();
    assert.equal(requests.length, 1);
    assert.ok(await row("test_object").evaluate(node => document.activeElement === node));
    assert.equal(parseGmJson(read("objects/test_object/test_object.yy")).name, "test_object");
    assert.match(read("scripts/test_script_copy1/test_script_copy1.gml"), /function test_script_copy1\(/);
    for (const id of ["test_script","test_script_copy1"]) {
      await row(id).click({button:"right"});
      await menu("스크립트 제거").click();
      if (id === "test_script") {
        await page.getByLabel("다시 표시 안 함").check();
        await button("제거").click();
      }
      await row(id).waitFor({state:"detached"});
    }
    await folder("시험").click({button:"right"});
    await menu("폴더 제거").click();
    await page.getByRole("dialog",{name:"폴더 제거"}).waitFor();
    await button("제거").click();
    await folder("시험").waitFor({state:"detached"});
    await row("test_object").waitFor();
    assert.equal(parseGmJson(read("objects/test_object/test_object.yy")).parent.path, "ShellFirst.yyp");
    console.log("F2 conflict, removal preference, folder warning and reparenting PASS");
    for (const {type, label} of Object.values(registry)) {
      if (type === "script") continue;
      const id = "test_" + type + "_copy1";
      await row(id).click({button:"right"});
      await menu(label + " 제거").click();
      await row(id).waitFor({state:"detached"});
      assert.ok(!parseGmJson(read("ShellFirst.yyp")).resources.some(r => r.id.name === id));
    }
    await button("폴더 추가").click();
    await rename("mixed");
    await folder("mixed").waitFor();
    for (const kind of ["script","object"]) {
      await button("리소스 추가").click();
      await menu(registry[kind].label).click();
      await rename("temp_" + kind);
      await row("temp_" + kind).waitFor();
    }
    await folder("mixed").press("F2");
    await rename("mixed2");
    await folder("mixed2").waitFor();
    assert.equal(parseGmJson(read("objects/temp_object/temp_object.yy")).parent.path, "folders/mixed2.yy");
    await folder("mixed2").click({button:"right"});
    await menu("폴더 제거").click();
    await page.getByLabel("내부 리소스도 모두 삭제").check();
    await button("제거").click();
    await folder("mixed2").waitFor({state:"detached"});
    assert.ok(!parseGmJson(read("ShellFirst.yyp")).resources.some(r => r.id.name.startsWith("temp_")));
    await page.getByLabel("리소스 검색").fill("sprShell");
    await row("sprShell").press("F2");
    await rename("sprLinked");
    await row("sprLinked").waitFor();
    assert.deepEqual(parseGmJson(read("tilesets/tsShell/tsShell.yy")).spriteId,
      {name:"sprLinked", path:"sprites/sprLinked/sprLinked.yy"});
    await row("sprLinked").press("Escape");
    for (let i = 1; i <= 2; i++) {
      await button("리소스 추가").click();
      await menu("스크립트").click();
      const id = "scrPattern" + i;
      assert.equal(await input.inputValue(), id);
      await input.press("Escape");
      assert.equal(parseGmJson(read("scripts/" + id + "/" + id + ".yy")).parent.path, "ShellFirst.yyp");
    }
    await page.getByLabel("리소스 검색").fill("rmShell");
    await row("rmShell").press("F2");
    await rename("rmRenamed");
    await row("rmRenamed").waitFor();
    const roomCode = parseGmJson(read("rooms/rmRenamed/rmRenamed.yy")).creationCodeFile;
    assert.equal(roomCode, "rooms/rmRenamed/RoomCreationCode.gml");
    assert.equal(read(roomCode), "global.room_test = 1;");
    assert.equal(parseGmJson(read("ShellFirst.yyp")).RoomOrderNodes[0].roomId.name, "rmRenamed");
    console.log("All individual removals, mixed folder deletion, room code and YY references PASS");
  } catch (e) {
    console.log((await page.locator("body").innerText()).slice(0,1100));
    throw e;
  }
}
