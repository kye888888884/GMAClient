import { useLayoutEffect, useRef } from "react";
import { LiveSession } from "./LiveSession.js";
import "./screen.css";

// A workspace editor can supply its existing asset feed so that unsaved
// changes and the disk watcher never race a second read of the same project.
export function useLiveSession(stage, workspaceId, onUpdate, provider, yypPath) {
  const session = useRef(null);
  const listener = useRef(onUpdate);
  useLayoutEffect(() => { listener.current = onUpdate; });
  useLayoutEffect(() => {
    const player = new LiveSession(stage.current, workspaceId, delta => listener.current(delta), provider, yypPath);
    session.current = player;
    return () => { player.dispose(); session.current = null; };
  }, [stage, workspaceId, provider, yypPath]);
  return session;
}

export function LiveScreen({ stage }) {
  return <div className="gma-live-screen" ref={stage} />;
}
