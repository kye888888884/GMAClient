import assert from "node:assert/strict";

export async function checkPlaybackKeys({page,button,field,frame,step,canvas,save}) {
  const keys = page.keyboard;
  const ctrl = key => keys.press("Control+"+key);
  const at = async n => {
    await frame.filter({hasText:String(n).padStart(5,"0")}).waitFor();
    await page.locator(".gm-state.ready").waitFor();
  };
  const focused = async () => assert.ok(await canvas.evaluate(c=>document.activeElement===c));
  const markerCount = n => page.locator(".timeline-footer").filter({hasText:"MARKERS "+n}).waitFor();
  const number = page.getByLabel("마커 프레임",{exact:true});
  for (const [from,to] of [[1,60],[61,360]]) {
    await step(from);
    await ctrl("KeyM");
    await number.fill(String(to));
    await number.press("Enter");
    await at(to);
  }
  // The inspector still selects frame 360, but the playhead is in the previous segment.
  await button("한 프레임 전").click();
  await at(359);
  assert.equal(await number.inputValue(),"360");
  await canvas.focus();
  await ctrl("Period");
  await at(360);
  await step(361);
  await canvas.focus();
  await ctrl("Period");
  await at(361);
  await ctrl("Comma");
  await at(60); // Previous segment, not the start of the current segment.
  await ctrl("Comma");
  await at(0);
  await ctrl("Comma");
  await at(0);
  await ctrl("Period");
  await at(60);
  await ctrl("Period");
  await at(360);
  await focused();
  console.log("Ctrl+, and Ctrl+. navigate by current frame and respect both ends PASS");

  await page.locator(".track").hover();
  await ctrl("Space");
  await button("일시정지").waitFor();
  await ctrl("Comma");
  await page.waitForFunction(()=>Number(document.querySelector(".transport-frame-readout").textContent.split(" ")[1])<120);
  await page.waitForFunction(()=>Number(document.querySelector(".transport-frame-readout").textContent.split(" ")[1])>=150);
  await ctrl("KeyR");
  await page.waitForFunction(()=>Number(document.querySelector(".transport-frame-readout").textContent.split(" ")[1])<120);
  await keys.down("Control");
  await keys.down("Space");
  await keys.down("Space");
  await keys.up("Control");
  await keys.up("Space");
  await button("재생").waitFor();
  await focused();
  assert.ok(Number((await frame.innerText()).split(" ")[1])>=60);
  await ctrl("KeyR");
  await button("일시정지").waitFor();
  await focused();
  console.log("Ctrl+R restarts playback, Ctrl+Space toggles once over the waveform and preserves game focus PASS");

  // Let the playhead leave the existing marker before adding one.
  await page.waitForFunction(()=>Number(document.querySelector(".transport-frame-readout").textContent.split(" ")[1])>=75);
  await keys.down("Control");
  await keys.down("KeyM");
  await markerCount(4);
  await keys.down("KeyM");
  await keys.up("Control");
  await keys.up("KeyM");
  await keys.press("Home");
  await field("shield",1);
  await keys.press("KeyM");
  await field("shield",2);
  await markerCount(4);
  await ctrl("Space");
  await button("재생").waitFor();
  await focused();
  await ctrl("Period");
  await at(360);
  await step(361);
  await canvas.focus();
  await ctrl("KeyM");
  await ctrl("KeyM");
  await markerCount(5);
  await focused();
  await keys.press("Escape");
  await button("게임 입력").waitFor();
  const name = page.getByLabel("마커 이름",{exact:true});
  await name.focus();
  await ctrl("Comma");
  await at(361);
  await page.locator(".preview-wrap").focus();
  const saved = await save();
  const positions = saved.roomTimelines.find(t=>t.room==="rInit").markers.map(m=>Math.round(m.timeSec*60));
  assert.equal(positions.length,5);
  assert.deepEqual(positions.filter((_,i)=>i!==2),[0,60,360,361]);
  assert.ok(positions[2]>60 && positions[2]<360);
  console.log("Ctrl+M during play and pause, duplicate guard, plain game input, text isolation and saved frames PASS");
}
