import { Worker } from "node:worker_threads";
import path from "node:path";
import { canonical, isIncludedModel } from "./files.js";
import { excludedFromPreview } from "./gmlive.js";
import { modelName } from "../models3d/model.js";

const content = /^(?:objects|scripts|rooms|shaders|sprites|sounds|fonts|particles|animcurves|tilesets|paths|sequences|timelines|notes|extensions|datafiles|options|configs|includedfiles)(?:\/|$)/i;
const code = /^(?:(?:scripts|objects)\/\w+\/\w+\.gml|timelines\/\w+\/moment_\d+\.gml|shaders\/\w+\/\w+\.(?:vsh|fsh))$/i;
const ignored = /(?:^|\/)(?:\.|_gm_client(?:\/|$)|node_modules(?:\/|$))|(?:~|\.tmp(?:[.-].*)?|\.bak(?:-.*)?|\.stage-[0-9a-f]+)$/i;
const fail = (status, message) => Object.assign(new Error(message),{status});
const retry = () => fail(409,"프로젝트가 변경되었습니다. 최신 상태를 다시 읽습니다.");
const maxPaths = 128;

export function classifyChange(paths) {
  if (!paths || paths.some(s=>/\.(?:yyp|resource_order)$/i.test(s) || /^options\//i.test(s))) return "project";
  return paths.every(s=>code.test(s)) ? "code" : "resources";
}

export function registerLiveProject(app, {project,workspaceId,writeLock,roomInfo,notifyEditors,studioOpen}) {
  const clients = new Set(), pending = new Map(), history = [];
  const dirty = new Map();
  let revision=0, next=0, timer, maximum, idle, thread;
  let disposed=false, full=false, ready=false, interrupted=false;
  const route="/api/local/live";
  const send=(res,data)=>{
    if (res.destroyed || res.writableEnded) return clients.delete(res);
    // A reconnect starts with a new revision handshake. Don't buffer unlimited
    // diffs behind a throttled browser tab.
    if (res.writableNeedDrain) { clients.delete(res); res.destroy(); return; }
    try { res.write("id: "+revision+"\ndata: "+JSON.stringify({workspaceId,revision,...data})+"\n\n"); }
    catch { clients.delete(res); res.destroy(); }
  };
  const heartbeat=setInterval(()=>{
    for (const res of clients) send(res,{kind:"heartbeat"});
  },15000);
  heartbeat.unref();
  function release() {
    clearTimeout(idle);
    if (disposed || clients.size || !thread) return;
    idle=setTimeout(()=>{
      if (clients.size || pending.size || studioOpen?.()) { release(); return; }
      const old=thread;
      thread=undefined;
      void old?.terminate();
      reset();
    },45000);
    idle.unref();
  }
  function stop(reason) {
    const old=thread;
    thread=undefined;
    for (const request of pending.values()) request.finish(reason);
    void old?.terminate();
  }
  function ensureWorker() {
    if (thread) return thread;
    const worker=new Worker(new URL("./worker.js",import.meta.url),{
      workerData:{project:{rootPath:project.rootPath,yypPath:project.yypPath},revision,trackEarly:!ready},
      resourceLimits:{maxOldGenerationSizeMb:384}
    });
    thread=worker;
    worker.on("message",msg=>{
      if (thread!==worker) return;
      if (msg.op==="verified") {
        if (!msg.paths) reset();
        else for (const file of msg.paths) change(path.resolve(project.rootPath,file));
        return;
      }
      const task=pending.get(msg.id);
      if (task) task.finish(msg.error ? fail(msg.status,msg.error) : null,msg);
    });
    const lost=()=>{
      if (thread!==worker || disposed) return;
      stop(fail(503,"라이브 프로젝트 인덱스를 다시 준비합니다."));
      reset();
    };
    worker.on("error",lost);
    worker.on("exit",lost);
    return worker;
  }
  function query(input,res) {
    if (pending.size>=48) throw fail(503,"먼저 요청한 리소스를 읽는 중입니다.");
    clearTimeout(idle);
    const worker=ensureWorker();
    const id=++next;
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{
        if (thread!==worker) return;
        stop(fail(503,"라이브 프로젝트 읽기 시간이 초과됐습니다."));
        reset();
      },30000);
      const abort=()=>finish(retry());
      function finish(error,msg) {
        clearTimeout(timeout);
        res.off("close",abort);
        pending.delete(id);
        release();
        if (error) reject(error);
        else resolve(msg);
      }
      pending.set(id,{finish});
      res.once("close",abort);
      try { worker.postMessage({...input,id}); } catch (error) { finish(error); }
    });
  }
  function publish() {
    clearTimeout(timer);
    clearTimeout(maximum);
    timer=maximum=undefined;
    if (disposed || (!full&&!dirty.size)) return;
    const paths=full?null:[...dirty.values()];
    full=false;
    dirty.clear();
    revision++;
    const event={kind:classifyChange(paths),paths};
    notifyEditors?.({kind:"files",revision,paths});
    thread?.postMessage({op:"invalidate",revision,paths});
    history.push({revision,...event});
    if (history.length>64) history.shift();
    for (const client of clients) send(client,event);
  }
  function reset() { if (!disposed) { full=true; publish(); } }
  function change(file,event="change") {
    if (disposed) return;
    const relative=path.relative(project.rootPath,file).replaceAll("\\","/");
    if (!relative || ignored.test(relative) || (!content.test(relative) && !/^[^/]+\.(?:yyp|resource_order)$/i.test(relative))) return;
    const [folder,name]=relative.split("/",2);
    if (excludedFromPreview(folder.toLowerCase(),name)) return;
    if (event==="unlinkDir" || event==="addDir" || relative.length>480 || dirty.size>=maxPaths) full=true;
    if (!full) dirty.set(canonical(relative),relative);
    clearTimeout(timer);
    timer=setTimeout(publish,35);
    maximum??=setTimeout(publish,140);
  }
  function deltas(since) {
    if (!Number.isSafeInteger(since) || since<0 || since>=revision || since<revision-history.length) return;
    const paths=new Set();
    for (const item of history) if (item.revision>since) {
      if (item.kind==="project" || !item.paths) return;
      for (const file of item.paths) paths.add(file);
      if (paths.size>maxPaths) return;
    }
    return [...paths];
  }
  app.use(route,(req,res,nextHandler)=>{
    res.set({"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
    const key=req.get("X-GMA-Workspace") || (req.path==="/events" ? req.query.workspace : null);
    if (disposed || !key || key!==workspaceId) return res.status(409).json({error:"선택한 프로젝트가 변경되었습니다."});
    nextHandler();
  });
  app.get(route+"/events",(req,res)=>{
    clearTimeout(idle);
    res.set({"Content-Type":"text/event-stream","Connection":"keep-alive","X-Accel-Buffering":"no"});
    res.flushHeaders();
    const end=()=>{ clients.delete(res); release(); };
    res.once("close",end);
    res.once("error",end);
    clients.add(res);
    send(res,{kind:"hello",ready,interrupted});
  });

  // Invalidate even cached YY text and media stamps after a missed OS event.
  // All viewers see the same revision. No files are written by this endpoint.
  app.post(route+"/rescan",(_req,res)=>{
    reset();
    res.json({revision});
  });

  for (const op of ["snapshot","studio","room","images","sound","model"]) app.get(route+"/"+op,async (req,res)=>{
    try {
      if (writeLock?.locked) await writeLock.run(()=>{});
      if (disposed || res.destroyed) return res.destroy();
      if (full || dirty.size) publish();
      const start=revision;
      const {name,room,ids,since}=req.query;
      if (op!=="snapshot" && op!=="studio" && req.query.revision!==String(revision)) throw retry();
      const request={op};
      if (op==="snapshot" || op==="studio") {
        request.room=typeof room==="string"?room:"";
        request.paths=deltas(Number(since));
        // The hub already knows room sizes. Reading every room here just for
        // room_get_width/height would defeat on-demand loading.
        if (roomInfo && classifyChange(request.paths)!=="code") request.sizes=roomInfo();
      } else if (op==="images") {
        if (typeof ids!=="string" || !/^\d{1,6}(?:,\d{1,6}){0,47}$/.test(ids)) throw fail(400,"잘못된 이미지 요청입니다.");
        request.ids=ids.split(",").map(Number);
      } else if (op==="model") {
        request.name=isIncludedModel(name) ? name : modelName(name);
      } else {
        if (typeof name!=="string" || !/^\w{1,96}$/.test(name)) throw fail(400,"잘못된 리소스 이름입니다.");
        request.name=name;
      }
      const result=await query(request,res);
      if (disposed || revision!==start || full || dirty.size) throw retry();
      res.set("X-GMA-Live-Revision",String(start));
      res.set("Content-Type",result.json?"application/json; charset=utf-8":"application/octet-stream");
      res.end(Buffer.from(result.body));
    } catch (error) {
      if (!res.destroyed && !res.headersSent) res.status(error.status??503).json({
        error:error.status?error.message:"라이브 미리보기를 준비할 수 없습니다."
      });
    }
  });
  return {
    change, reset,
    interrupted() {
      ready=false;
      interrupted=true;
      for (const client of clients) send(client,{kind:"interrupted"});
    },
    ready(recovered) {
      ready=true;
      interrupted=false;
      if (recovered) reset();
      else if (full || dirty.size) publish();
      thread?.postMessage({op:"verifyEarly"});
      for (const client of clients) send(client,{kind:"ready"});
    },
    close() {
      disposed=true;
      clearTimeout(idle);
      clearTimeout(timer);
      clearTimeout(maximum);
      clearInterval(heartbeat);
      for (const res of clients) {
        send(res,{kind:"closed"});
        res.end();
      }
      clients.clear();
      stop(retry());
    }
  };
}
