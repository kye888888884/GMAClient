import { LiveEngine } from "@gma/live-engine";
import { WorkspaceAssets } from "./WorkspaceAssets.js";
import { LiveAudio } from "./LiveAudio.js";
import { LiveSaves } from "./LiveSaves.js";

// Own a single clock, input surface and project feed across toolbar changes.
// React receives throttled status snapshots; the render loop never calls setState.
export class LiveSession {
  playing = true;
  running = false;
  gameRate = 1;
  position = 0;
  connection = "connecting";
  closed = false;
  rate = 1;
  duration = Infinity;
  constructor(stage, workspaceId, update, provider, yypPath) {
    this.stage = stage;
    this.update = delta => { if (!this.closed) update(delta); };
    this.ownsAssets = !provider;
    this.assets = provider ?? new WorkspaceAssets(workspaceId, {
      connection: state => {
        this.connection = state;
        this.update({ connection: state });
        if (state === "stale") this.dispose();
        else this.syncClock();
      },
      pending: () => {
        this.loading = true;
        this.started = performance.now();
        this.update({ loading: true });
      },
      error: error => {
        this.loading = false;
        this.readError = error;
        this.syncClock();
        this.update({ loading: false, error });
      },
      update: (info, patch, images) => this.apply(info, patch, images)
    });
    this.audio = new LiveAudio(this.assets, audioError => this.update({ audioError }));
    this.yypPath = yypPath;
    if (this.ownsAssets) this.assets.start();
    else {
      this.playing = false;
      this.connection = "online";
    }
  }
  clock = () => {
    const now = performance.now();
    let time = this.position + (this.running ? (now - this.anchor) * this.rate * this.gameRate / 1000 : 0);
    // Keep input responsive when room paging or a heavy Draw stalls the
    // worker. Limit live catch-up without skipping game ticks or studio seeks.
    if (this.running && this.ownsAssets && this.engine?.config.mode === "run") {
      const limit = (this.engine.getGmlStatus().frame + 4) / this.engine.config.fps;
      if (time > limit) {
        this.anchor = now;
        this.position = time = limit;
      }
    }
    const loop = this.loop;
    if (loop && time >= loop.endSec) return loop.startSec + (time-loop.startSec) % (loop.endSec-loop.startSec);
    return Math.min(this.duration,time);
  };
  setRate(rate) {
    this.position = this.clock();
    this.anchor = performance.now();
    this.rate = rate;
  }
  setLoopRange(range) {
    this.position = this.clock();
    this.anchor = performance.now();
    this.loop = range;
    this.engine?.setLoopRange(range);
    if (range && (this.position < range.startSec || this.position >= range.endSec)) this.seek(range.startSec);
  }
  seek(seconds) {
    if (!this.engine || !Number.isFinite(seconds)) return;
    this.position = Math.max(0, Math.min(this.duration, seconds));
    this.anchor = performance.now();
    this.engine.seek(this.position);
  }
  setPlaying(playing) {
    this.playing = playing;
    if (!playing) this.engine?.clearKeys();
    this.syncClock();
  }
  setSuspended(suspended) {
    this.suspended = suspended;
    this.syncClock();
  }
  syncClock() {
    const engine = this.engine;
    if (!engine) return;
    const run = !this.suspended && !this.closed && !this.readError && this.connection !== "hidden" && this.connection !== "stale" && this.playing &&
      engine.getGmlStatus().phase === "ready" && !engine.getGmlStatus().ended;
    if (this.running === run) return;
    this.running = run;
    this.position = engine.getGmlStatus().frame / engine.config.fps;
    this.anchor = performance.now();
    if (!run) {
      // Pause the clock while swapping code or textures without releasing
      // held input. A real pause, losing focus or an error still clears it.
      if (!this.playing || this.suspended || this.readError || this.closed || this.connection === "hidden" || engine.getGmlStatus().phase === "error") {
        engine.clearKeys();
      }
      if (!this.liveEditing || !this.playing || this.suspended || this.closed || engine.getGmlStatus().phase === "error") this.audio.stop();
    }
    engine.setRunning(run);
  }
  attach(canvas, engine) {
    // Enter game input by clicking, never by tabbing through the toolbar.
    canvas.tabIndex = -1;
    canvas.setAttribute("aria-label", this.screenLabel ?? "라이브 게임 화면");
    const signal = this.inputs.signal;
    const capture = { capture: true, signal };
    // The old canvas stays visible until its replacement presents a frame.
    // Scope capture to the focused game surface throughout that handover.
    const key = event => {
      if (this.suspended || document.hidden || !this.stage.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === "Escape" && this.releaseOnEscape) canvas.blur();
      else if (event.type !== "keypress") engine.setKey(event.code, event.type === "keydown");
    };
    for (const type of ["keydown", "keypress", "keyup"]) window.addEventListener(type, key, capture);
    window.addEventListener("pointerdown", event => {
      // Some editor panels prevent the browser's default focus change.
      const focused = document.activeElement;
      if (this.stage.contains(focused) && event.target !== focused && !this.inputToggle?.contains(event.target)) focused.blur();
    }, capture);
    this.stage.addEventListener("focusin", () => this.update({gameInput:true}), { signal });
    this.stage.addEventListener("focusout", () => {
      engine.clearKeys();
      this.update({gameInput:false});
    }, { signal });
    window.addEventListener("blur", () => engine.clearKeys(), { signal });
    const pointer = event => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
      this.pointer = event.type === "pointercancel" || x<0 || x>1 || y<0 || y>1 ? null : {x,y};
      engine.setGmlMouse(x * canvas.width, y * canvas.height, event.type === "pointercancel" ? 0 : event.buttons);
    };
    canvas.addEventListener("pointerdown", e => {
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      pointer(e);
    }, { signal });
    for (const type of ["pointermove","pointerup","pointercancel"]) canvas.addEventListener(type,pointer,{signal});
    canvas.addEventListener("pointerleave", () => { this.pointer = null; }, {signal});
    canvas.addEventListener("contextmenu", e => e.preventDefault(), { signal });
    canvas.addEventListener("wheel", e => {
      if (this.suspended || document.activeElement!==canvas || !e.deltaY) return;
      e.preventDefault();
      engine.setGmlWheel(e.deltaY);
    }, {passive:false,signal});
  }
  movePlayerToPointer() {
    if (!this.pointer || !this.canvas || !this.engine) return false;
    this.engine.movePlayerTo(this.pointer.x*this.canvas.width, this.pointer.y*this.canvas.height);
    return true;
  }
  restartWithCode(code) {
    // Ctrl+Enter already includes the newest draft, even when an earlier
    // edit hasn't finished yet. Don't reapply a queued version on frame zero.
    this.queuedEdit = null;
    this.loading = false;
    this.engine.setCode(code,true);
  }
  apply(info, patch, images) {
    if (!this.loading) this.started = performance.now();
    const { config, code, order, warnings, revision } = info;
    this.readError = "";
    this.loading = false;
    // Studio drafts contain the full source and can share a revision number.
    // Keep the newest one while the previous frame is still being rendered.
    const studioCode = config.studio && patch && !images && !this.imageFailed;
    if ((this.ownsAssets || studioCode) && this.pending && !this.restart) {
      this.queuedEdit = {info,patch,images};
      this.loading = true;
      return;
    }
    this.queuedEdit = null;
    this.applying = info;
    this.liveEditing = false;
    // Never let a newer code-only edit cancel an unfinished texture transaction.
    if (this.pending || this.imageFailed) { images = null; patch = null; }
    this.imageFailed = false;
    this.swappingImages = false;
    this.pending = true;
    const entry = code.project.room;
    this.update({ config, order, warnings, error: "", audioError: "", loading: true });
    this.version = revision;
    const old = this.engine;
    const replace = !old || entry !== this.entry || config.width !== old.config.width ||
      config.height !== old.config.height || config.fps !== old.config.fps || this.restart;
    this.entry = entry;
    this.restart = false;
    if (!replace && this.ownsAssets && config.mode === "run") {
      const edit = this.assets.liveEdit(this.appliedInfo,info);
      if (edit) {
        this.liveEditing = true;
        this.action = edit.rooms ? "상태 유지 · 리소스" : edit.images ? "상태 유지 · 이미지" :
          patch?.some(item=>item.field==="Create_0") ? "상태 유지 · 다음 생성부터 코드" : "상태 유지 · 코드";
        if (old.tryLiveEdit(code,edit)) return;
        this.liveEditing = false;
      }
    }
    if (!replace && images) {
      this.action = patch ? "코드와 이미지" : "이미지";
      this.swappingImages = true;
      if (old.tryRefreshImages(images, patch ? code : undefined)) return;
      this.swappingImages = false;
      patch = null;
    }
    const canPatch = patch?.every(item => item.kind === "scripts" || item.kind === "timelines" ||
      (item.kind === "objects" && /^(Step|Draw|Alarm|Keyboard|KeyPress|KeyRelease|Collision)_/.test(item.field)));
    // Don't spend minutes resimulating a long play session after a structural
    // edit. Safe event replacements continue on the live frame.
    const longReplay = config.mode === "run" && old && old.getGmlStatus().frame > config.fps * 15 && (!canPatch || !this.running);
    this.action = replace ? "시작" : longReplay ? "재시작" : patch ? "코드" : "리소스";
    if (!replace && !longReplay) {
      old.reload({ kind: patch ? "code" : "resources", code });
      return;
    }
    this.inputs?.abort();
    old?.dispose();
    this.engine = undefined;
    this.audio.clear();
    this.inputs = new AbortController();
    this.position = 0;
    this.running = false;
    this.pointer = null;
    this.loop = null;
    const canvas = this.canvas = document.createElement("canvas");
    this.width = config.width;
    this.height = config.height;
    canvas.style.setProperty("--live-aspect", String(config.width / config.height));
    if (this.ownsAssets && this.yypPath) {
      this.assets.saves = new LiveSaves(this.yypPath, saveError => this.update({saveError}));
    }
    this.engine = new LiveEngine(canvas, this.assets, code, this.clock, config);
    this.engine.pauseOnDeath = false;
    this.attach(canvas, this.engine);
    this.engine.onGmlSounds = events => this.audio.sync(events);
    this.engine.onResourcesReloaded = () => this.audio.clear();
    this.engine.onGmlStatus = status => this.present(status, canvas);
    this.present(this.engine.getGmlStatus(), canvas);
  }
  present(status, canvas) {
    if (this.closed) return;
    if (status.phase !== "ready") {
      this.syncClock();
      if (!this.ownsAssets) this.update({status});
      if (status.phase === "error") {
        this.liveEditing = false;
        if (this.swappingImages) this.imageFailed = true;
        this.pending = false;
        const p = status.problem;
        this.update({ loading: this.loading, error: [p?.path, p?.line && (p.line+"행"), p?.message || "실행 오류"].filter(Boolean).join(" · ") });
        this.flushQueuedEdit();
      }
      return;
    }
    if (status.output && (this.width !== status.output.width || this.height !== status.output.height)) {
      this.width = status.output.width;
      this.height = status.output.height;
      canvas.style.setProperty("--live-aspect", String(this.width/this.height));
    }
    if (this.stage.firstChild !== canvas) {
      const focused = this.stage.contains(document.activeElement);
      this.stage.replaceChildren(canvas);
      if (focused && !this.suspended) canvas.focus({ preventScroll: true });
    }
    const data = { status };
    if (this.pending) {
      this.pending = false;
      this.liveEditing = false;
      if (this.ownsAssets && !status.restartRequired) {
        this.assets.presented(this.applying);
        this.appliedInfo = this.applying;
      }
      this.swappingImages = false;
      Object.assign(data, { loading: this.loading, applied: this.version, action: this.action, restartRequired: status.restartRequired,
        elapsed: Math.round(performance.now() - this.started), error: this.readError });
    }
    if (status.ended) { this.playing = false; data.playing = false; }
    const gameRate = status.gameSpeed ? status.gameSpeed / this.engine.config.fps : 1;
    if (this.gameRate !== gameRate) {
      this.position = this.clock();
      this.anchor = performance.now();
      this.gameRate = gameRate;
    }
    if (!this.running) this.position = status.frame / this.engine.config.fps;
    this.update(data);
    this.syncClock();
    this.flushQueuedEdit();
  }

  flushQueuedEdit() {
    const pending = this.queuedEdit;
    if (!pending || this.pending) return;
    queueMicrotask(() => {
      if (this.closed || this.queuedEdit !== pending || this.pending) return;
      this.queuedEdit = null;
      if (!this.ownsAssets || pending.info.revision > this.version) this.apply(pending.info,pending.patch,pending.images);
    });
  }

  toggle() {
    this.playing = !this.playing;
    this.update({playing:this.playing});
    if (this.playing && this.engine?.getGmlStatus().ended) return this.reset();
    this.syncClock();
  }
  step() {
    if (!this.engine || this.pending || this.engine.getGmlStatus().phase !== "ready") return;
    this.playing = false;
    this.update({playing:false});
    this.syncClock();
    this.seek((this.engine.getGmlStatus().frame + 1) / this.engine.config.fps);
  }
  volume = 0;
  async sound(volume = this.volume ? 0 : this.audio.musicVolume) {
    if (this.closed) return;
    this.volume = volume;
    this.update({ volume, audioError: "" });
    // Leave the last non-zero mix intact so the speaker restores it on unmute.
    if (!volume) {
      this.audio.mute();
      return;
    }
    this.audio.setMix(volume, volume, this.audio.rate);
    if (this.audio.enabled || this.unlocking) return;
    this.unlocking = true;
    try {
      await this.audio.unlock();
      // A drag can reach zero while the browser is resuming the audio context.
      if (!this.volume) this.audio.mute();
    } catch (error) {
      this.volume = 0;
      this.update({ volume: 0, audioError: error.message });
    } finally {
      this.unlocking = false;
    }
  }
  goToRoom(name) {
    if (this.ownsAssets && !this.pending) this.engine?.goToRoom(name);
  }
  reset() {
    this.restart = true;
    void this.assets.rescan();
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.inputs?.abort();
    if (this.ownsAssets) this.assets.close();
    this.audio.dispose();
    this.engine?.dispose();
    this.stage.replaceChildren();
  }
}
