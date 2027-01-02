import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PNG } from "pngjs";
import { spriteSequence } from "../project/spriteIntegrity.js";
import { parseGmJson } from "../project/gmYySchema.js";
import { registry } from "../src/editor-shell/registry.ts";

export function addGraphicsFixtures(resource, put) {
  resource("particles", "psShell", {
    $GMParticleSystem: "", "%Name": "psShell", resourceType: "GMParticleSystem", unknown: 17,
    backdropHeight: 768, backdropWidth: 1366, xorigin: 0, yorigin: 0, showBackdrop: true,
    emitters: [{ $GMPSEmitter: "", "%Name": "Emitter", name: "Emitter", resourceType: "GMPSEmitter",
      regionW: 120, regionH: 38, colourStart: 0x88443322, unknown: 42, enabled: true }]
  });
  for (const name of ["sprShell", "sprSecond"]) {
    const frame = randomUUID(), layer = randomUUID();
    const blank = PNG.sync.write(new PNG({ width: 16, height: 16 }));
    resource("sprites", name, {
      $GMSprite: "v2", "%Name": name, resourceType: "GMSprite", width: 16, height: 16, type: 0, unknown: 31,
      origin: 0, bboxMode: 0, bbox_left: 0, bbox_right: 15, bbox_top: 0, bbox_bottom: 15, collisionKind: 0,
      textureGroupId: { name: "Default", path: "texturegroups/Default" }, sequence: spriteSequence(),
      frames: [{ $GMSpriteFrame: "v1", "%Name": frame, name: frame, resourceType: "GMSpriteFrame", resourceVersion: "2.0" }],
      layers: [{ $GMImageLayer: "", "%Name": layer, name: layer, resourceType: "GMImageLayer", resourceVersion: "2.0",
        displayName: "default", visible: true, opacity: 100, isLocked: false, blendMode: 0 }]
    });
    put("sprites/" + name + "/" + frame + ".png", blank);
    put("sprites/" + name + "/layers/" + frame + "/" + layer + ".png", blank);
  }
}

const read = (dir, name = "sprShell") => parseGmJson(fs.readFileSync(path.join(dir,
  name.startsWith("spr") ? "sprites" : "particles", name, name + ".yy"), "utf8"));
const waitPut = (page, suffix) => page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith(suffix));
const editorLayers = dir => JSON.parse(fs.readFileSync(path.join(dir,
  ".gm_cache/sprite_layers/sprShell/layers.json"), "utf8")).frames[read(dir).frames[0].name];
const spritePath = "/sprites/sprShell/frames";
const particlePath = "/particles/psShell";
const shell = page => page.locator(".resource-shell");
const button = (page, title) => shell(page).getByTitle(title, { exact: true });
const layerCount = page => shell(page).locator('.sprite-pane:visible [title="레이어 숨기기"]').count();
const bitmap = page => shell(page).locator(".sprite-pane:visible .sprite-editor-viewport canvas:not([aria-hidden])");
async function save(page, suffix) {
  const response = waitPut(page, suffix);
  await page.keyboard.press("Control+s");
  const result = await response;
  assert.ok(result.ok(), await result.text());
}
async function close(page) {
  await button(page, "전체 닫기").click();
  await shell(page).waitFor({ state: "detached" });
}

export async function checkGraphicsPanes(page, origin, dir, float) {
  for (const [type, name] of [["particle", "psShell"], ["sprite", "sprShell"]]) {
    await page.goto(origin + registry[type].buildGmaUrl({ name }), { waitUntil: "domcontentloaded" });
    await page.waitForURL(origin + "/");
    await float.waitFor();
    await page.evaluate(size => localStorage.setItem("gm.resourceEditor.geometry.v1",
      JSON.stringify({ ...size, x: 350, y: 150 })), registry[type].minSize);
    if (type === "particle") {
      const embedded = page.locator("main .particle-pane");
      await embedded.getByText("Emitters (1)").waitFor();
      await embedded.getByTitle("Pause").evaluate(node => node.click());
      const added = waitPut(page, particlePath);
      await embedded.getByText("Add", { exact: true }).click();
      assert.ok((await added).ok());
      assert.equal(read(dir, name).emitters.length, 2);
    }
    await float.click();
    const pane = shell(page).locator("." + type + "-pane");
    await pane.waitFor();
    assert.equal((await shell(page).getByRole("region", { name: "리소스 편집기" }).boundingBox()).width, registry[type].minSize.width);
    const checkWidth = async selector => {
      const overflow = await pane.locator(selector).evaluateAll(nodes => nodes.filter(element =>
        element.scrollWidth > element.clientWidth + 1).map(element => [element.className, element.scrollWidth, element.clientWidth]));
      assert.deepEqual(overflow, []);
    };
    if (type === "particle") {
      await pane.getByText("Emitters (2)").waitFor();
      await checkWidth(".gm-particle-editor, .particle-preview > header");
      await pane.getByTitle("Pause").evaluate(node => node.click());
      await page.waitForFunction(() => {
        const canvas = document.querySelector(".resource-shell .particle-pane canvas");
        return canvas && canvas.width > 100 && Math.abs(canvas.width - canvas.clientWidth * devicePixelRatio) <= 1;
      });
      await pane.locator('input[inputmode="decimal"]').first().fill("1777");
      await save(page, particlePath);
      const raw = read(dir, name);
      assert.equal(raw.backdropWidth, 1777);
      assert.equal(raw.unknown, 17);
      assert.equal(raw.emitters[0].unknown, 42);
      assert.equal(raw.emitters[0].colourStart, 0x88443322);
      await pane.getByText("에미터", { exact: true }).click();
      await pane.getByText("시스템", { exact: true }).click();
      // Trigger before the 700 ms debounce even on slow software WebGL.
      await pane.getByText("Add", { exact: true }).evaluate(node => node.click());
      await button(page, "전체 닫기").evaluate(node => node.click());
      await shell(page).getByText("저장 안 함").click();
      await shell(page).waitFor({ state: "detached" });
      assert.equal(read(dir, name).emitters.length, 2);
    } else {
      await bitmap(page).waitFor();
      await checkWidth(".sprite-commands, [aria-label='프레임 타임라인'] + div");
      const preview = pane.getByLabel("현재 프레임 미리보기");
      const scales = pane.getByRole("group", { name: "미리보기 배율" });
      for (const scale of [1, 2, 4, 8]) {
        await scales.getByRole("button", { name: scale + "x" }).click();
        const size = await preview.boundingBox();
        assert.deepEqual([size.width, size.height], [16 * scale, 16 * scale]);
      }
      await scales.getByRole("button", { name: "Fit" }).click();
      assert.ok(await preview.evaluate(canvas => {
        const viewport = canvas.parentElement;
        return canvas.clientWidth === canvas.clientHeight &&
          canvas.clientWidth === Math.min(viewport.clientWidth, viewport.clientHeight);
      }));
      await button(page, "편집").click();
      await pane.getByRole("menuitem", { name: "캔버스 크기" }).click();
      await pane.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await pane.getByRole("dialog").waitFor({ state: "detached" });
      assert.ok(await button(page, "편집").evaluate(node => node === document.activeElement));
      await bitmap(page).click({ position: { x: 4, y: 4 } });
      await button(page, "레이어 추가").click();
      assert.equal(await layerCount(page), 2);
      await page.keyboard.press("Control+z");
      assert.equal(await layerCount(page), 1);
      await page.keyboard.press("Control+Shift+z");
      assert.equal(await layerCount(page), 2);
      await pane.locator("input[placeholder], input[value=default]").last().focus();
      await page.keyboard.press("Control+z");
      assert.equal(await layerCount(page), 2);
      // Include a pencil stroke that has not yet received pointerup.
      await bitmap(page).hover();
      await page.mouse.down();
      await save(page, spritePath);
      await page.mouse.up();
      const sprite = read(dir);
      assert.equal(sprite.unknown, 31);
      assert.equal(sprite.layers.length, 1);
      assert.equal(editorLayers(dir).length, 2);
      const png = PNG.sync.read(fs.readFileSync(path.join(dir, "sprites", name, sprite.frames[0].name + ".png")));
      assert.equal(png.data.filter((v, i) => i % 4 === 3 && v).length, 2);
      await page.waitForFunction(expected => {
        const canvas = document.querySelector('.resource-shell canvas[aria-label="현재 프레임 미리보기"]');
        const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        return pixels.length === expected.length && pixels.every((value, i) => value === expected[i]);
      }, Array.from(png.data));
      await button(page, "프레임 복제").click();
      await button(page, name + " 닫기").evaluate(node => node.click());
      await shell(page).getByText("취소", { exact: true }).evaluate(node => node.click());
      await button(page, name + " 닫기").evaluate(node => node.click());
      await shell(page).getByText("저장 후 닫기").click();
      await shell(page).waitFor({ state: "detached" });
      assert.equal(read(dir).frames.length, 2);
    }
    console.log(type, "deep link, inspector, floating minimum, Ctrl+S, guard and file integrity PASS");
  }
}

export async function checkGraphicsTabs(page, open, dir) {
  await open("particle", "psShell");
  const preview = shell(page).locator(".particle-pane");
  await preview.getByText("Emitters (2)").waitFor();
  await preview.locator("canvas").evaluate(canvas => {
    const ctx = canvas.getContext("2d");
    const clear = ctx.clearRect.bind(ctx);
    window.particleDraws = 0;
    ctx.clearRect = (...args) => { window.particleDraws++; clear(...args); };
  });
  await page.waitForFunction(() => window.particleDraws > 1);
  await open("sprite", "sprShell");
  await bitmap(page).waitFor();
  const palette = button(page, "전경색을 팔레트에 추가");
  assert.deepEqual(await palette.evaluate(node => {
    const tools = node.closest("aside");
    return {
      labelFits: node.scrollWidth <= node.clientWidth,
      toolsFit: tools.scrollWidth <= tools.clientWidth,
      blendSize: getComputedStyle(tools.querySelector("select")).fontSize
    };
  }), { labelFits: true, toolsFit: true, blendSize: "9px" });
  assert.equal(await shell(page).getByRole("tab", { selected: true }).evaluate(node => getComputedStyle(node).fontSize), "12px");
  const stopped = await page.evaluate(() => window.particleDraws);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+d");
  await button(page, "레이어 추가").click();
  await open("sprite", "sprSecond");
  await shell(page).getByRole("tab", { selected: true, name: "sprSecond" }).waitFor();
  await shell(page).locator(".sprite-pane:visible").getByTitle("레이어 추가", { exact: true }).waitFor();
  assert.equal(editorLayers(dir).length, 3);
  assert.equal(await layerCount(page), 1);
  await page.keyboard.press("Control+z");
  assert.equal(await layerCount(page), 1);
  await page.keyboard.press("Control+v");
  await shell(page).getByRole("tab", { name: /sprSecond.*\*/ }).waitFor();
  await page.keyboard.press("Control+z");
  await shell(page).getByRole("tab", { name: /sprSecond.*\*/ }).waitFor({ state: "detached" });
  await open("sprite", "sprShell");
  await shell(page).getByRole("tab", { selected: true, name: "sprShell" }).waitFor();
  assert.equal(await shell(page).getByRole("tab").count(), 3);
  await page.keyboard.press("Control+z");
  assert.equal(await layerCount(page), 2);
  await page.keyboard.press("Control+y");
  assert.equal(await layerCount(page), 3);
  await shell(page).locator(".sprite-pane:visible").getByTitle("재생 (Enter)").click();
  await button(page, "최소화").click();
  await button(page, "리소스 편집기 복원").click();
  await shell(page).locator(".sprite-pane:visible").getByTitle("재생 (Enter)").waitFor();
  assert.equal(await page.evaluate(() => window.particleDraws), stopped);
  await open("particle", "psShell");
  await preview.getByText("Emitters (2)").waitFor();
  await page.waitForFunction(count => window.particleDraws > count, stopped);
  await close(page);
  execFileSync(process.execPath, [path.join(import.meta.dirname, "gm-sprite-layers-smoke.mjs"), "--project", dir], { stdio: "inherit" });
  console.log("Studio particle/sprite tab changes, isolation, undo after save, minimize PASS");
}
