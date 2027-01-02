import assert from "node:assert/strict";
import { traceAudio } from "./editor-media-smoke.mjs";

const panes = [
  ["script","scrShell",".cm-content"],
  ["object","objShell",".object-inspector"],
  ["timeline","tlShell",".pane-inspector"],
  ["shader","shShell","canvas"],
  ["sprite","sprShell",".sprite-editor-viewport canvas"],
  ["particle","psShell",".particle-pane canvas"],
  ["path","pthShell",".path-pane svg[viewBox]"],
  ["font","fntShell",".font-pane textarea"],
  ["sound","sndShell",".sound-pane canvas"],
  ["animcurve","acShell",".curve-pane canvas"]
];

// Weak references avoid keeping a canvas or GPU context alive for measurement.
function traceGraphics() {
  const gpu = new Set(), canvases = new Set(), tracked = new WeakSet();
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
    const result = get.call(this,kind,...args);
    if (result && this.closest(".resource-shell") && !tracked.has(this)) {
      tracked.add(this);
      canvases.add(new WeakRef(this));
      if (kind.includes("webgl")) gpu.add(new WeakRef(result));
    }
    return result;
  };
  function count(set, live) {
    for (const ref of set) if (!ref.deref() || !live(ref.deref())) set.delete(ref);
    return set.size;
  }
  window.graphics = () => ({
    gpu: count(gpu, ctx => !ctx.isContextLost()),
    canvases: count(canvases, () => true),
    fonts: [...document.fonts].filter(face => face.family.startsWith("sys-preview-")).length
  });
}

export async function stressEditors(page, open) {
  const cycles = Number(process.env.GMA_STRESS_CYCLES ?? 20);
  assert.ok(Number.isSafeInteger(cycles) && cycles >= 1);
  const cdp = await page.context().newCDPSession(page);
  const errors = [];
  page.on("response", r => { if (r.status() >= 400) errors.push([r.status(), new URL(r.url()).pathname]); });
  await page.evaluate(traceAudio);
  await page.evaluate(traceGraphics);
  const shell = page.locator(".resource-shell");
  const visible = shell.getByRole("tabpanel");
  const click = locator => locator.evaluate(button => button.click());
  const sample = async round => {
    await page.waitForTimeout(400);
    await cdp.send("HeapProfiler.collectGarbage");
    const { usedSize, embedderHeapUsedSize = 0, backingStorageSize = 0 } = await cdp.send("Runtime.getHeapUsage");
    const { nodes, jsEventListeners } = await cdp.send("Memory.getDOMCounters");
    const mem = { round, heapMiB: Math.round((usedSize+embedderHeapUsedSize+backingStorageSize)/1048576),
      nodes, jsEventListeners, ...await page.evaluate(() => ({
        ...window.graphics(),
        cssRules: [...document.styleSheets].filter(sheet => !sheet.href).reduce((n,sheet) => n + sheet.cssRules.length,0)
      })) };
    console.log("Post-GC", JSON.stringify(mem));
    return mem;
  };
  const start = Date.now();
  let baseline;
  try {
    // Warm up all lazy imports, CodeMirror grammars, shaders and font metadata.
    for (let round = -1; round <= cycles; round++) {
      for (const [type,name,selector] of panes) {
        await open(type,name);
        await page.waitForFunction(({selector,name}) => {
          const root = document.querySelector(".resource-shell");
          return root?.querySelector('[role=tab][aria-selected=true]')?.textContent.includes(name) &&
            !!root.querySelector('[role=tabpanel]:not([hidden]) ' + selector);
        },{selector,name},{polling:25});
        if (type === "shader") await page.waitForFunction(() => window.graphics().gpu === 1);
        if (type === "font" && round % 5 === 0) {
          await click(visible.getByText("PC 설치 폰트에서 가져오기"));
          await page.getByRole("dialog",{name:"PC 설치 폰트 가져오기"}).waitFor();
          await page.waitForFunction(() => window.graphics().fonts > 0 || document.body.innerText.includes("스캔된 폰트가 없습니다."));
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => window.graphics().fonts === 0);
        }
        if (type === "sound") {
          const play = visible.getByTitle("0.90x ~ 1.10x 랜덤 피치");
          // Return a boolean, never a remote DOM handle retaining the entire detached shell.
          await page.waitForFunction(() => !!document.querySelector('.resource-shell [title*="랜덤 피치"]:enabled'));
          await click(play);
          await page.waitForFunction(() => window.audioCounts()[1] === 1);
        }
      }
      await click(visible.getByText("재생",{exact:true}));
      await page.waitForFunction(() => window.audioCounts()[1] === 0);
      assert.equal(await shell.getByRole("tab").count(),10);
      await click(shell.getByTitle("최소화",{exact:true}));
      await click(shell.getByTitle("리소스 편집기 복원"));
      await visible.getByText("재생",{exact:true}).waitFor();
      await click(shell.getByTitle("전체 닫기",{exact:true}));
      await shell.waitFor({ state:"detached" });
      await page.waitForFunction(() => window.audioCounts().every(n=>!n) && !window.graphics().gpu && !window.graphics().fonts);
      if (round === 0) baseline = await sample(0);
      if (round > 0 && (round % Math.max(5, Math.ceil(cycles / 10)) === 0 || round === cycles)) {
        const now = await sample(round);
        // Allow asynchronous browser cleanup and bounded code/lint caches.
        assert.ok(now.heapMiB <= baseline.heapMiB + 32, "post-GC heap growth");
        assert.equal(now.cssRules, baseline.cssRules, "retained CodeMirror CSS rules");
        assert.ok(now.nodes <= baseline.nodes + 1500, "retained DOM nodes");
        assert.ok(now.jsEventListeners <= baseline.jsEventListeners + 80, "retained event listeners");
        assert.equal(now.canvases, 0, "retained editor canvases");
      }
    }
    assert.deepEqual(errors, []);
    console.log(cycles + " cycles x 10 editors (" + Math.round((Date.now()-start)/1000) + "s), audio, GPU, fonts and memory PASS");
  } finally { await cdp.detach(); }
}
