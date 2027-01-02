import assert from "node:assert/strict";
import { registry } from "../src/editor-shell/registry.ts";

export function addMediaFixtures(resource, put) {
  resource("animcurves", "acShell", {
    $GMAnimCurve: "", resourceType: "GMAnimCurve", function: 2, unknown: "preserve",
    channels: [{ "%Name": "main", name: "main", visible: true, colour: 0x88443322, custom: 51,
      points: [0, 0.5, 1].map((x, i) => ({ x, y: 0, th0: -0.12, tv0: 0.25, th1: i ? 0 : 0.1, tv1: 0, extra: i })) }]
  });
  resource("paths", "pthShell", { resourceType: "GMPath", kind: 0, closed: false, precision: 4,
    points: [0, 128].map(x => ({ x, y: 7, speed: 100 })) });
  resource("fonts", "fntShell", { resourceType: "GMFont", fontName: "Arial", size: 16, sampleText: "test",
    parent: { name: "UI", path: "folders/UI.yy" }, textureGroupId: { name: "Default", path: "texturegroups/Default" },
    glyphs: { "65": { character: 65, w: 10 } }, kerningPairs: [{ first: 65, second: 86, amount: -1 }],
    ranges: [{ lower: 32, upper: 127 }] });
  resource("sounds", "sndShell", { resourceType: "GMSound", soundFile: "sndShell.wav",
    volume: 0.25, sampleRate: 44100, preload: false, audioGroupId: { name: "audiogroup_default", path: "audiogroups/audiogroup_default" } });
  const wav = Buffer.alloc(44 + 44100 * 4);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(Math.round(512 * Math.sin(i / 32)), i);
  put("sounds/sndShell/sndShell.wav", wav);
}

export function traceAudio() {
  const contexts = new Set(), sources = new Set();
  window.audioCounts = () => [contexts.size, sources.size];
  window.AudioContext = class extends AudioContext {
    constructor(...args) { super(...args); contexts.add(this); }
    async close() { await super.close(); contexts.delete(this); }
    createBufferSource() {
      const node = super.createBufferSource();
      const start = node.start.bind(node), stop = node.stop.bind(node);
      node.start = (...args) => { start(...args); sources.add(node); };
      node.stop = (...args) => { stop(...args); sources.delete(node); };
      node.addEventListener("ended", () => sources.delete(node));
      return node;
    }
  };
}

export async function checkMediaPanes(page, origin, read, float) {
  const shell = page.locator(".resource-shell");
  const region = shell.getByRole("region", { name: "리소스 편집기" });
  const pane = shell.locator(".resource-pane:visible");
  const embedded = page.locator('main .resource-pane[data-host="embedded"]:visible');
  const button = label => shell.getByTitle(label, { exact: true });
  const minimize = () => button("최소화").click();
  const restore = () => button("리소스 편집기 복원").click();
  const audioIdle = () => page.waitForFunction(() => window.audioCounts()[1] === 0, null, { timeout: 500 });
  const play = async () => {
    await region.focus();
    await page.keyboard.press("Space");
    await page.waitForFunction(() => window.audioCounts()[1] === 1);
  };
  await page.addInitScript(traceAudio);
  const cases = [
    ["animcurve", "acShell", 'input[title="채널 색상"]'],
    ["path", "pthShell", "svg[viewBox][width='100%']"],
    ["font", "fntShell", "textarea"],
    ["sound", "sndShell", "canvas"]
  ];
  for (const [type, name, selector] of cases) {
    const url = registry[type].buildGmaUrl({ name });
    const dir = new URL(url, origin).searchParams.get("tab");
    const file = dir + "/" + name + "/" + name + ".yy";
    const parse = () => JSON.parse(read(file).replace(/,\s*([}\]])/g, "$1"));
    const before = parse();
    await page.goto(origin + url, { waitUntil: "domcontentloaded" });
    await page.waitForURL(origin + "/", { waitUntil: "domcontentloaded" });
    await embedded.locator(selector).waitFor();
    await page.evaluate(size => localStorage.setItem("gm.resourceEditor.geometry.v1",
      JSON.stringify({ ...size, x: 260, y: 180 })), registry[type].minSize);
    await float.click();
    await pane.locator(selector).waitFor();
    assert.equal((await region.boundingBox()).width, registry[type].minSize.width);
    const overflow = await pane.evaluate(root => [root, ...root.querySelectorAll(
      'header,.paths-toolbar-controls,.sound-content,.sound-transport,.sound-tools,aside,.font-properties'
    )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth]));
    assert.deepEqual(overflow, [], type + " minSize " + JSON.stringify(overflow));
    if (type === "animcurve" || type === "sound") {
      await page.waitForFunction(() => {
        const canvas = document.querySelector(".resource-shell canvas");
        return canvas && canvas.width > 0 && Math.abs(canvas.width - canvas.clientWidth * devicePixelRatio) < 2 &&
          Math.abs(canvas.height - canvas.clientHeight * devicePixelRatio) < 2;
      });
    }
    if (type === "animcurve") {
      assert.equal(await pane.locator(selector).inputValue(), "#223344");
      await pane.getByText("재생", { exact: true }).click();
      await pane.getByText(/^t: 0\.[1-9]/).waitFor();
      await minimize();
      const time = shell.getByText(/^t: /);
      const paused = await time.textContent();
      await page.waitForTimeout(120);
      assert.equal(await time.textContent(), paused);
      await restore();
      await pane.getByText("재생", { exact: true }).waitFor();
      const canvas = pane.locator("canvas");
      const box = await canvas.boundingBox();
      await canvas.click({ position: { x: box.width / 2, y: box.height / 2 - 4 } });
      const channel = pane.locator('input[type="text"]').first();
      await channel.press("End");
      await channel.press("Delete");
      await pane.getByText("X (0~1)").waitFor();
      await region.focus();
      await page.keyboard.press("Delete");
      await pane.getByText("X (0~1)").waitFor({ state: "hidden" });
      await page.keyboard.press("Control+z");
      await pane.locator(selector).fill("#aabbcc");
    } else if (type === "path") {
      const free = pane.getByText("Snap (자유)", { exact: true });
      await page.keyboard.down("Alt");
      await free.waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      await free.waitFor({ state: "hidden" });
      await page.keyboard.up("Alt");
      await page.keyboard.down("Alt");
      await free.waitFor();
      await minimize();
      await page.keyboard.up("Alt");
      await restore();
      await pane.getByTitle("그리드 스냅", { exact: true }).waitFor();
      const svg = pane.locator(selector);
      const line = svg.locator('polyline[stroke="#75B9F3"]');
      const { x, y } = await line.evaluate(el => {
        const [a, b] = [...el.points];
        return { x: a.x + (b.x - a.x) * 0.55, y: a.y };
      });
      await svg.hover({ position: { x, y: y + 4 } });
      const marker = svg.locator('circle[stroke="#F7D58B"]');
      await marker.waitFor();
      assert.ok(Math.abs(Number(await marker.getAttribute("cy")) - y) < 1);
      await page.mouse.down();
      await page.mouse.up();
      const row = pane.locator('[data-path-point-index="1"]');
      assert.deepEqual(await row.locator("input").evaluateAll(inputs => inputs.map(input => input.value)), ["64","0","100"]);
      await row.locator("input").first().press("Backspace");
      assert.equal(await pane.locator("[data-path-point-index]").count(), 3);
      await region.focus();
      await page.keyboard.press("Backspace");
      await pane.getByText("포인트 (2)").waitFor();
      await pane.getByText("경로 닫기").click();
    } else if (type === "font") {
      await pane.getByText("PC 설치 폰트에서 가져오기").click();
      const modal = page.getByRole("dialog", { name: "PC 설치 폰트 가져오기" });
      await modal.waitFor();
      assert.ok(await modal.evaluate(el => el.matches(":modal") &&
        el.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))));
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      await pane.locator(selector).fill("한글 테스트");
    } else {
      await play();
      await minimize();
      await audioIdle();
      await restore();
      await pane.locator("input[type=range]").first().press("Space");
      await audioIdle();
      await pane.getByText("Preload", { exact: true }).click();
    }

    const close = button(name + " 닫기");
    await close.evaluate(el => el.click());
    await shell.getByText("취소", { exact: true }).click();
    const response = page.waitForResponse(r => ["PUT", "POST"].includes(r.request().method()) &&
      r.url().endsWith("/local/" + dir + "/" + name + (type === "sound" ? "/properties" : "")));
    await region.focus();
    await page.keyboard.press("Control+s");
    assert.ok((await response).ok());
    await shell.locator('[role=tab]').filter({ hasText: "*" }).waitFor({ state: "hidden" });
    const after = parse();
    if (type === "animcurve") {
      before.channels[0].colour = 0x88ccbbaa;
      assert.equal(JSON.stringify(after), JSON.stringify(before));
    } else if (type === "font") {
      for (const key of ["glyphs", "kerningPairs", "parent", "textureGroupId"]) assert.deepEqual(after[key], before[key]);
      assert.equal(after.sampleText, "한글 테스트");
      await page.waitForFunction(() => document.querySelector("main .font-pane textarea").value === "한글 테스트");
    } else if (type === "path") {
      assert.equal(after.closed, true);
      assert.deepEqual(after.points, before.points);
    } else {
      assert.equal(after.preload, true);
      await play();
    }
    await close.click();
    await shell.waitFor({ state: "detached" });
    if (type === "sound") {
      await audioIdle();
      for (let i = 0; i < 3; i++) {
        await float.click();
        await pane.locator(selector).waitFor();
        await play();
        await close.click();
        await shell.waitFor({ state: "detached" });
        await page.waitForFunction(() => window.audioCounts().every(n => n === 0));
      }
    }
    console.log(type, "link, embedded, floating minimum, lifecycle, keys, close guard and save PASS");
  }
}

export async function checkMediaTabs(page, open, read) {
  // Studio unlocks its own persistent game SFX context on the first gesture.
  // Establish that host baseline before tracking contexts opened by the panes.
  await page.locator(".shared-toolbar").dispatchEvent("pointerdown");
  await page.evaluate(traceAudio);
  const shell = page.locator(".resource-shell");
  const region = shell.getByRole("region", { name: "리소스 편집기" });
  const active = shell.locator(".resource-pane:visible");
  const tab = name => shell.getByRole("tab", { name });
  const inactive = shell.locator('[role=tabpanel][hidden]');
  await open("sound", "sndShell");
  await active.locator("canvas").waitFor();
  await active.getByRole("button", { name: "AI 효과음 생성" }).click();
  await active.getByLabel("AI 패널 닫기").click();
  await active.getByTitle("루프").click();
  await active.getByTitle("0.90x ~ 1.10x 랜덤 피치").click();
  await page.waitForFunction(() => window.audioCounts()[1] === 1);
  await open("animcurve", "acShell");
  await inactive.locator(".sound-pane").waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => window.audioCounts()[1]), 0);
  await active.getByText("재생", { exact: true }).click();
  await active.getByText(/^t: 0\.[1-9]/).waitFor();
  await open("path", "pthShell");
  await active.getByTitle("그리드 스냅", { exact: true }).waitFor();
  await region.focus();
  await page.keyboard.down("Alt");
  await active.getByText("Snap (자유)").waitFor();
  await open("font", "fntShell");
  await page.keyboard.up("Alt");
  await active.locator("textarea").waitFor();
  await page.keyboard.press("Space");
  assert.equal(await page.evaluate(() => window.audioCounts()[1]), 0);
  await tab("acShell").click();
  await active.getByText("재생", { exact: true }).waitFor();
  await tab("pthShell").click();
  await active.getByTitle("그리드 스냅", { exact: true }).waitFor();
  const field = active.locator('[data-path-point-index="0"] input').last();
  await field.fill("77");
  const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/paths/pthShell"));
  await page.keyboard.press("Control+s");
  assert.ok((await saved).ok());
  assert.match(read("paths/pthShell/pthShell.yy"), /"speed":\s*77/);
  await tab("sndShell").click();
  await active.getByText("-3dB", { exact: true }).click();
  await shell.getByTitle("sndShell 닫기").evaluate(el => el.click());
  await shell.getByText("취소", { exact: true }).click();
  const wav = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/sndShell/upload"));
  await region.focus();
  await page.keyboard.press("Control+s");
  assert.ok((await wav).ok());
  await shell.locator('[role=tab]').filter({ hasText: "*" }).waitFor({ state: "hidden" });
  await tab("fntShell").click();
  const font = read("fonts/fntShell/fntShell.yy");
  await active.locator("textarea").fill("discard");
  await shell.getByTitle("전체 닫기").evaluate(el => el.click());
  await shell.getByText("저장 안 함", { exact: true }).click();
  await shell.waitFor({ state: "detached" });
  await page.waitForTimeout(800);
  assert.equal(read("fonts/fntShell/fntShell.yy"), font);
  assert.deepEqual(await page.evaluate(() => window.audioCounts()), [0, 0]);
  console.log("Studio media switches, deferred input, waveform save and discard PASS");
}
