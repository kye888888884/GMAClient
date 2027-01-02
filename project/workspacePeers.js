import { randomUUID } from "node:crypto";
import { fail } from "./projectPath.js";

// This stream outlives the individual project routers. It stays connected
// while a tab is hidden, unlike the optional live rendering subscription.
export function workspacePeers(router, generation) {
  const clients = new Map();
  let attempt;
  function send(res, event) {
    if (res.destroyed || res.writableEnded || res.writableNeedDrain) {
      res.destroy();
      return;
    }
    res.write("data: " + JSON.stringify({workspaceId:generation(), ...event}) + "\n\n");
  }
  function publish(event) {
    for (const res of clients.values()) send(res,event);
  }
  const pulse=setInterval(()=>publish({kind:"heartbeat"}),15000);
  pulse.unref();
  router.get("/events",(req,res)=>{
    res.set({"Content-Type":"text/event-stream","Cache-Control":"no-store","X-Accel-Buffering":"no"});
    const key=randomUUID();
    res.studio = req.query.studio === "1";
    clients.set(key,res);
    const leave=()=>{
      clients.delete(key);
      if (attempt?.waiting.has(key)) attempt.cancel("다른 편집기의 연결이 끊어졌습니다. 다시 시도하세요.");
    };
    res.once("close",leave);
    res.once("error",leave);
    send(res,{kind:"status",pending:!!attempt});
    if (attempt) {
      // New documents must not start editing halfway through a switch.
      send(res,{kind:"hold",id:attempt.id});
    }
  });
  router.post("/ready",(req,res)=>{
    const {id,key,ok}=req.body??{};
    if (!attempt || attempt.id!==id || req.get("X-GMA-Workspace")!==generation() ||
        !attempt.waiting.delete(key)) return res.sendStatus(409);
    res.json({ok:true});
    if (ok!==true) attempt.cancel("다른 편집기의 변경사항을 저장하지 못했습니다. 충돌이나 미저장 내용을 먼저 확인하세요.");
    else if (!attempt.waiting.size) attempt.ready();
  });
  return {
    publish,
    studioOpen: () => [...clients.values()].some(res=>res.studio),
    get pending() { return !!attempt; },
    async prepare() {
      if (attempt) fail("이미 프로젝트를 전환하고 있습니다.",409);
      const id=randomUUID(),waiting=new Set(clients.keys());
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>attempt?.id===id && attempt.cancel("다른 편집기의 저장 확인이 지연되어 전환을 취소했습니다."),12000);
        attempt={id,waiting,ready(){clearTimeout(timer); resolve();},
          cancel(error){clearTimeout(timer); reject(Object.assign(new Error(error),{status:409}));}};
        if (!waiting.size) return attempt.ready();
        for (const [key,res] of clients) send(res,{kind:"prepare",id,key});
      });
    },
    finish() {
      attempt=undefined;
      publish({kind:"settled"});
    },
    close() {
      clearInterval(pulse);
      attempt?.cancel("브리지가 종료되었습니다.");
      for (const res of clients.values()) res.end();
      clients.clear();
    }
  };
}
