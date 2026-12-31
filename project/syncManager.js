import chokidarModule from "chokidar";

export const chokidar = chokidarModule;

// The editor and live preview share one OS watcher per workspace. A failed
// generation cannot deliver late events into its replacement or another hub.
export function startProjectWatcher(create, { onFile, onReady, onFailure }) {
  let active, retry, stable, closed=false, failures=0, token=0;
  const closing=new Set();
  function retire() {
    const watcher=active;
    active=undefined;
    clearTimeout(stable);
    if (!watcher) return;
    const done=Promise.resolve().then(()=>watcher.close()).catch(()=>{}).finally(()=>closing.delete(done));
    closing.add(done);
  }
  function subscribe() {
    if (closed) return;
    const id=++token;
    const failed=error=>{
      if (closed || id!==token) return;
      ++token;
      retire();
      const delay=Math.min(30000,500*2**Math.min(failures++,6));
      retry=setTimeout(subscribe,delay);
      retry.unref();
      onFailure(error);
    };
    try {
      active=create();
      active.on("error",failed);
      active.on("all",(event,file)=>{ if (!closed && id===token) onFile(event,file); });
      active.once("ready",()=>{
        if (closed || id!==token) return;
        stable=setTimeout(()=>{ failures=0; },15000);
        stable.unref();
        onReady(failures>0);
      });
    } catch (error) { failed(error); }
  }
  subscribe();
  return {
    close() {
      closed=true;
      clearTimeout(retry);
      retire();
      return Promise.all(closing);
    }
  };
}
