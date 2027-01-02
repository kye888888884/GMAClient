import assert from "node:assert/strict";

export async function checkResourceShortcuts({ studio, gma, selectProject, dir, next }) {
  const tree = studio.locator(".gm-resource-list");
  const view = name => studio.locator(".studio-explorer-views").getByRole("button", { name, exact: true });
  const entry = name => tree.locator('.gm-resource[title="' + name + '"]');
  const menu = studio.getByRole("menu", { name: "탐색기 작업" });
  const action = name => menu.getByRole("menuitem", { name, exact: true });
  const main = gma.locator("main:visible");
  const shortcut = name => main.getByRole("group", { name: "프로젝트 바로가기", exact: true }).getByRole("button", { name });
  const list = main.getByRole("group", { name: "프로젝트 바로가기 목록" });
  const selected = name => main.locator("button[aria-selected=true]:visible").filter({ hasText: name });
  const api = (path, method, data) => gma.evaluate(async ({ path, method, data }) => {
    const response = await fetch("/local/" + path, { method, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data) });
    return response.status;
  }, { path, method, data });

  await studio.getByLabel("리소스 검색").fill("studio/");
  await entry("extShell").waitFor();
  const folder = tree.locator('.gm-folder[title="Studio"]');
  await folder.click({ button: "right" });
  await action("하위 폴더 모두 접기").click();
  await entry("extShell").waitFor({ state: "detached" });
  await folder.press("Shift+F10");
  await action("하위 폴더 모두 펼치기").click();
  await entry("extShell").waitFor();
  await studio.getByRole("button", { name: "모두 접기", exact: true }).click();
  assert.equal(await tree.locator(".gm-resource").count(), 0);
  await studio.getByRole("button", { name: "모두 펼치기", exact: true }).click();
  await entry("fntShell").press("Shift+F10");
  await menu.waitFor();
  await studio.keyboard.press("ArrowDown");
  assert.ok(await action("즐겨찾기에 추가").evaluate(el => el === document.activeElement));
  await studio.keyboard.press("Escape");
  assert.ok(await entry("fntShell").evaluate(el => el === document.activeElement));
  await entry("fntShell").click({ button: "right" });
  await action("즐겨찾기에 추가").click();
  await view("즐겨찾기").click();
  await entry("fntShell").waitFor();
  assert.equal(await tree.locator(".gm-resource").count(), 1);
  await entry("fntShell").click({ button: "right" });
  const bounds = await menu.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= studio.viewportSize().width &&
    bounds.y + bounds.height <= studio.viewportSize().height);
  await action("트리에서 보기").click();
  await entry("fntShell").waitFor();
  assert.equal(await studio.getByLabel("리소스 검색").inputValue(), "");
  assert.ok(await entry("fntShell").evaluate(el => el === document.activeElement));
  console.log("Studio subtree and global folding, keyboard menu, focus return and reveal PASS");

  await entry("fntShell").press("Shift+F10");
  await action("플로팅 창으로 열기").press("Space");
  await studio.locator(".resource-shell .font-pane textarea").waitFor();
  await studio.locator(".resource-shell").getByTitle("전체 닫기", { exact: true }).click();
  await studio.locator(".resource-shell").waitFor({ state: "detached" });
  await selected("scrShell").click({ button: "right" });
  await main.getByRole("button", { name: "즐겨찾기에 추가", exact: true }).click();
  await view("즐겨찾기").click();
  await entry("scrShell").waitFor();
  await selected("scrShell").click({ button: "right" });
  const context = main.getByRole("button", { name: "즐겨찾기 해제", exact: true }).locator("..");
  await context.getByRole("button", { name: "플로팅 창으로 열기", exact: true }).click();
  await gma.locator(".resource-shell .cm-content").waitFor();
  await gma.locator(".resource-shell").getByTitle("전체 닫기", { exact: true }).click();
  await shortcut("즐겨찾기").click();
  await list.getByRole("button", { name: "폰트 fntShell" }).click();
  await selected("fntShell").waitFor();
  await shortcut("즐겨찾기").click();
  await list.getByRole("button", { name: "scrShell 즐겨찾기 해제" }).click();
  await entry("scrShell").waitFor({ state: "detached" });
  await view("최근 수정").click();
  await tree.getByText("최근 수정한 리소스가 없습니다.").waitFor();
  console.log("GMA context actions, cross-tab navigation and two-way favorites without false edits PASS");

  assert.equal(await gma.evaluate(async () => (await fetch("/local/fonts/fntShell", {
    method: "PUT", headers: { "Content-Type": "application/json", "X-GMA-Revision": "stale" },
    body: JSON.stringify({ sampleText: "Rejected" })
  })).status), 409);
  assert.equal(await tree.locator(".gm-resource").count(), 0);
  assert.equal(await api("fonts/fntShell", "PUT", { sampleText: "Saved sample" }), 200);
  await entry("fntShell").waitFor();
  await shortcut("최근 수정").click();
  await list.getByRole("button", { name: "폰트 fntShell" }).waitFor();
  assert.equal(await api("particles/duplicate", "POST", { sourceName: "psShell", newName: "psTemp" }), 201);
  await entry("psTemp").click({ button: "right" });
  await action("즐겨찾기에 추가").click();
  assert.equal(await api("particles/rename", "POST", { sourceName: "psTemp", newName: "psMoved" }), 200);
  await entry("psMoved").waitFor();
  assert.deepEqual(await tree.locator(".gm-resource").evaluateAll(nodes => nodes.map(node => node.title)), ["psMoved", "fntShell"]);
  await view("즐겨찾기").click();
  await entry("psMoved").waitFor();
  assert.equal(await api("particles/psMoved", "DELETE"), 200);
  await entry("psMoved").waitFor({ state: "detached" });
  await list.getByRole("button", { name: "파티클 psMoved" }).waitFor({ state: "detached" });
  await view("최근 수정").click();
  await entry("fntShell").waitFor();
  await studio.getByRole("button", { name: "최근 수정 목록 지우기" }).click();
  await list.getByText("최근 수정한 리소스가 없습니다.").waitFor();
  console.log("Recent saves, create, rename, delete and synchronized history clearing PASS");

  for (const [project, name] of [[next, "ShellNext"], [dir, "ShellFirst"]]) {
    await gma.locator('header button[title*="프로젝트 전환"]').first().click();
    await selectProject(project);
    await studio.locator(".shared-toolbar .project-select").filter({ hasText: name }).waitFor();
    await view("즐겨찾기").click();
    if (project === next) await tree.getByText(/리소스를 우클릭/).waitFor();
    else await entry("fntShell").waitFor();
  }
  console.log("Separate projects with identically named resources and restored favorites PASS");
}
