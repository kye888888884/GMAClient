import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseGmJson } from "../project/gmYySchema.js";

export function folderFixture(dir) {
  const file = path.join(dir,"ShellFirst.yyp");
  const project = JSON.parse(fs.readFileSync(file,"utf8"));
  const groups = new Set(["Studio","Studio/Empty"]);
  for (const { id } of project.resources) {
    const target = path.join(dir,id.path);
    const yy = JSON.parse(fs.readFileSync(target,"utf8"));
    const group = id.path.split("/")[0];
    groups.add("Studio/" + group);
    yy.parent = { name:group, path:"folders/Studio/" + group + ".yy" };
    fs.writeFileSync(target,JSON.stringify(yy));
  }
  project.Folders = [...groups].map(group => ({ name:group.split("/").at(-1), folderPath:"folders/" + group + ".yy" }));
  fs.writeFileSync(file,JSON.stringify(project,null,2));
}

export async function checkResourceSync(studio, gma, dir) {
  const api = (url, method = "GET", body, version) => gma.evaluate(async args => {
    const r = await fetch("/local/" + args.url, { method:args.method, cache:"no-store",
      headers:{ "Content-Type":"application/json", ...(args.version && { "X-GMA-Revision":args.version }) },
      body:JSON.stringify(args.body) });
    return { status:r.status, version:r.headers.get("X-GMA-Revision"), data:await r.json() };
  }, { url, method, body, version });
  const tree = studio.locator(".gm-resource-list");
  const search = studio.getByLabel("리소스 검색");
  const entry = name => tree.locator('.gm-resource[title="' + name + '"]');
  const shell = studio.locator(".resource-shell");
  await search.fill("studio/");
  await entry("extShell").waitFor();
  assert.equal(await tree.locator(".gm-resource").count(),15);
  await tree.locator('.gm-folder[title="Studio/Empty"]').waitFor();
  console.log("All 14 Studio folder paths and empty nested folder PASS");

  const pathFile = path.join(dir,"paths/pthShell/pthShell.yy");
  const moved = JSON.parse(fs.readFileSync(pathFile,"utf8"));
  moved.parent = { name:"Moved",path:"folders\\Studio\\Moved.yy" };
  fs.writeFileSync(pathFile,JSON.stringify(moved));
  await search.fill("studio/moved");
  await entry("pthShell").waitFor();
  assert.equal(await tree.locator(".gm-resource").count(),1);
  console.log("External parent change and Windows folder separators PASS");

  const particle = "psMirror";
  await search.fill("ps");
  const created = await api("particles/duplicate","POST",{sourceName:"psShell",newName:particle});
  assert.equal(created.status,201,created.data.error);
  await entry(particle).dblclick();
  await gma.goto(new URL("/?tab=particles&open=" + particle,gma.url()).href);
  await gma.locator("main .particle-pane canvas").first().waitFor();
  await shell.locator(".particle-pane canvas").first().waitFor();
  const renamed = await api("particles/rename","POST",{sourceName:particle,newName:"psRenamed"});
  assert.equal(renamed.status,200,renamed.data.error);
  await entry("psRenamed").waitFor();
  await entry(particle).waitFor({state:"detached"});
  await shell.getByRole("tab",{name:"psRenamed"}).waitFor();
  await gma.locator("main [aria-selected=true]").filter({hasText:"psRenamed"}).first().waitFor();
  await shell.locator(".particle-pane canvas").first().waitFor();
  assert.equal((await api("particles/psRenamed","DELETE")).status,200);
  await entry("psRenamed").waitFor({state:"detached"});
  await shell.waitFor({state:"detached"});
  await gma.locator("main .particle-pane").waitFor({state:"detached"});
  console.log("Peer creation, embedded and floating rename retarget and clean deletion PASS");

  const font = "fonts/fntShell";
  const pathOf = key => path.join(dir,key,path.basename(key)+".yy");
  const read = key => parseGmJson(fs.readFileSync(pathOf(key),"utf8"));
  await search.fill("fntShell");
  await entry("fntShell").dblclick();
  const sample = shell.locator(".font-pane textarea");
  await sample.waitFor();
  const current = await api(font);
  assert.ok(current.version);
  const results = await Promise.all(["remote-a","remote-b"].map(sampleText =>
    api(font,"PUT",{sampleText},current.version)));
  assert.deepEqual(results.map(result => result.status).sort(),[200,409]);
  const disk = read(font);
  await studio.waitForFunction(value => document.querySelector(".font-pane textarea")?.value === value,disk.sampleText);
  assert.deepEqual(disk.glyphs,{"65":{character:65,w:10}});
  const remote = await api(font);
  await sample.fill("draft");
  const rejected = studio.waitForResponse(r=>r.url().endsWith(font) && r.request().method()==="PUT" && r.status()===409);
  const changed = await api(font,"PUT",{sampleText:"external"},remote.version);
  assert.equal(changed.status,200);
  await shell.getByText(/다른 편집기에서 변경했습니다/).first().waitFor();
  await sample.press("Control+s");
  await rejected;
  assert.equal(await sample.inputValue(),"draft");
  assert.equal(read(font).sampleText,"external");
  assert.equal((await api(font,"DELETE")).status,200);
  await shell.getByText(/삭제된 리소스/).waitFor();
  assert.equal(await sample.inputValue(),"draft");
  await entry("fntShell").waitFor({state:"detached"});
  await shell.getByTitle("전체 닫기",{exact:true}).click();
  await shell.getByText("저장 안 함",{exact:true}).click();
  await shell.waitFor({state:"detached"});
  assert.ok(!fs.existsSync(pathOf(font)));
  console.log("Concurrent writers, clean refresh, stale Ctrl+S and deleted draft retained PASS");

  for (const [key,method,action] of [["animcurves/acShell","PUT",""],["paths/pthShell","PUT",""],
    ["particles/psShell","PUT",""],["sounds/sndShell","POST","/properties"],["sprites/sprShell","PUT","/frames"]]) {
    const old = await api(key);
    assert.ok(old.version,key);
    const file = pathOf(key);
    const value = { ...read(key), external:123 };
    fs.writeFileSync(file,JSON.stringify(value));
    const stale = await api(key+action,method,{},old.version);
    assert.equal(stale.status,409,key);
    assert.match(stale.data.error,/초안/);
    assert.deepEqual(read(key),value);
  }
  console.log("Stale curve, path, particle, sound and sprite writes after external edits PASS");

  for (const [key,method,action,asset] of [
    ["sounds/sndShell","POST","/upload","sndShell.wav"],
    ["sprites/sprShell","PUT","/frames",read("sprites/sprShell").frames[0].name + ".png"]
  ]) {
    const file = path.join(dir,key,asset);
    const old = await api(key);
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(file,bytes);
    fs.utimesSync(file,new Date(0),new Date(0));
    assert.equal((await api(key+action,method,{},old.version)).status,409,key);
    assert.deepEqual(fs.readFileSync(file),bytes);
  }
  console.log("Same-size audio and sprite file replacements blocked PASS");

  await search.fill("pthShell");
  await entry("pthShell").dblclick();
  await shell.locator(".path-pane svg[viewBox]").first().waitFor();
  const yyp = path.join(dir,"ShellFirst.yyp");
  const project = parseGmJson(fs.readFileSync(yyp,"utf8"));
  project.resources = project.resources.filter(({id}) => id.name !== "pthShell");
  fs.writeFileSync(yyp,JSON.stringify(project));
  await entry("pthShell").waitFor({state:"detached"});
  await shell.waitFor({state:"detached"});
  assert.ok(fs.existsSync(pathOf("paths/pthShell")));
  console.log("External YYP-only unregistration, retained files and clean tab removal PASS");
}
