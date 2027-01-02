import { initialProject, studioEventMoves, withProjectInfo } from "./nativeProject.js";
import { documentOf, diff, merge, same, sources } from "../project/studioDocument.js";
import { sharedSource } from "./sharedSource.js";
import { patchCode, WorkspaceAssets } from "../src/live/WorkspaceAssets.js";

function settingsOf(project) {
  return {room:project.gml.room, seed:project.seed, roomTimelines:project.roomTimelines, preview:project.preview};
}

function fromDisk(name, data) {
  // CodeMirror works with LF. The bridge restores the file's BOM and EOL.
  for (const {text,set} of sources(documentOf(data.code.project)).values()) if (text.includes("\r")) set(text.replace(/\r\n?/g,"\n"));
  return initialProject(name,data);
}

export class StudioSession {
  constructor(status, render) {
    this.name = status.activeProject?.name;
    this.provider = new WorkspaceAssets(status.workspaceId,{});
    this.render = render;
    this.queue = Promise.resolve();
  }
  attach = editor => {
    this.editor = editor;
    return () => { if (this.editor===editor) this.editor=null; };
  };
  current = () => this.editor?.read() ?? this.initial;
  dirty = (p=this.current()) => !!p && (!same(settingsOf(p),settingsOf(this.base)) ||
    (p.gml!==this.base.gml && !same(documentOf(p.gml),documentOf(this.base.gml))));

  enqueue(task) {
    const run = this.queue.then(async ()=>{
      if (this.closed) return false;
      try { return await task(); }
      catch (error) { this.error = error.message; return false; }
      finally { if (!this.closed) this.render(); }
    });
    this.queue = run;
    return run;
  }

  // Refresh and save share a single queue. An SSE notification can precede
  // the response to our own save. Never treat that echo as a new edit.
  request = (event={}) => {
    if (!this.name || this.closed) return;
    const files = event.paths;
    if (event.kind==="studioSettings") this.readSettings = true;
    else if (!files || files.some(file=>!/\.(?:gml|vsh|fsh)$/i.test(file))) this.resources = true;
    if (this.scheduled) return;
    this.scheduled = true;
    this.enqueue(async ()=>{
      this.scheduled = false;
      const resources = this.resources;
      const readSettings = this.readSettings;
      this.resources = false;
      this.readSettings = false;
      for (let i=0; ;i++) {
        try {
          const signal = AbortSignal.any([this.abort.signal,AbortSignal.timeout(30000)]);
          const params = !resources && !readSettings && this.snapshot ? {since:this.snapshot.revision} : {};
          const result = await (await this.provider.fetch("studio",params,signal)).json();
          const delta = result.type === "code";
          const data = delta ? {...this.snapshot, revision:result.revision,
            code:patchCode(this.snapshot.code,result.patch)} : result;
          // Saving markers broadcasts a full settings snapshot to all tabs.
          // With no asset changes, replacing the worker would discard input
          // and globals from the current run. Config changes remount separately.
          const reload = !delta && (resources || !readSettings || data.revision!==this.snapshot?.revision);
          if (!this.closed) this.apply(data,reload);
          return true;
        } catch (error) {
          if (this.closed) return false;
          if (![409,422,503].includes(error.status) || i>=3) {
            this.resources ||= resources;
            this.readSettings ||= readSettings;
            throw error;
          }
          await new Promise(resolve=>setTimeout(resolve,100*(i+1)));
        }
      }
    });
  };
  apply(data, resources) {
    const remote = fromDisk(this.name,data);
    let next = remote;
    if (this.base && (data.order.includes(this.current().gml.room) || this.dirty())) {
      const current = this.current();
      const [base,local,fresh] = [this.base,current,remote].map(p=>documentOf(p.gml));
      const timelineChanged = !same(settingsOf(current),settingsOf(this.base));
      const diskTimelineChanged = !same(settingsOf(remote),settingsOf(this.base));
      try {
        const content = merge(base,local,fresh);
        if (timelineChanged && (diskTimelineChanged && !same(settingsOf(current),settingsOf(remote)) ||
            !data.order.includes(current.gml.room))) throw new Error("스튜디오 설정");
        const view = diskTimelineChanged && !timelineChanged ? remote : current;
        next = view===current && same(content,local) && same(current.gml.timelines,remote.gml.timelines)
          ? current : {...view,gml:{...view.gml,...content,timelines:remote.gml.timelines}};
      } catch (error) {
        throw new Error(error.message+" · 동시에 수정했습니다. 초안을 유지하고 있습니다.");
      }
    }
    next = withProjectInfo(next,data.assets.rooms,data.config.fps);
    this.provider.adopt(data);
    this.provider.selected = next.preview.initRoom ?? next.gml.room;
    this.snapshot = data;
    sharedSource.current = this.provider;
    this.order = data.order;
    this.settings = data.settings;
    this.base = remote;
    this.initial = next;
    this.error = "";
    if (this.editor) {
      this.editor.replace(next,resources);
      if (resources) window.dispatchEvent(new Event("gma:studio-assets"));
    }
  }

  save = () => this.enqueue(async ()=>{
    if (!this.dirty()) return true;
    const snapshot = this.current();
    const changes = diff(documentOf(this.base.gml),documentOf(snapshot.gml));
    if (changes.structure) changes.structure.eventMoves = studioEventMoves(this.base.gml, snapshot.gml);
    const after = settingsOf(snapshot);
    if (!same(after,settingsOf(this.base))) changes.settings = {before:this.settings,after};
    this.saving = true;
    this.render();
    try {
      const response = await fetch("/api/local/avoidance/save",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(changes),
        signal:AbortSignal.timeout(30000)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "저장하지 못했습니다.");
      this.base = snapshot;
      if (changes.settings) this.settings = after;
      this.error = "";
      return true;
    } finally { this.saving=false; }
  });
  flush = async () => {
    if (!this.dirty() && !this.saving) return true;
    if (!await this.save()) return false;
    return !this.dirty();
  };
  reload = () => {
    if (this.saving || (this.dirty() && !confirm("저장하지 않은 Studio 초안을 버리고 디스크에서 다시 읽을까요?"))) return;
    this.discard = true;
    location.reload();
  };
  start() {
    this.abort = new AbortController();
    this.request();
  }
  close() {
    this.closed = true;
    this.abort.abort();
    this.provider.close();
    if (sharedSource.current===this.provider) sharedSource.current=null;
  }
}
