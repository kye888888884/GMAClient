import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useStableHandlers } from "../utils/useStableHandlers";
import { useAgentResource } from "../utils/agentChanges";
import { usePaneSave } from "./usePane";
import "./resourcePane.css";

const saved = "gma:resource-pane-saved";

export function usePaneNotice(props) {
  const [notice, show] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => show(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  return { notice, showNotice: props.showNotice ?? show };
}

// Both hosts mount a fresh pane per name. Only refresh a clean peer, and
// cancel any previous read before accepting a new snapshot.
export function usePaneFile(props, dir, pending, accept) {
  const { resourceName: name, showNotice, reload: list } = props;
  const url = "/local/" + dir + "/" + encodeURIComponent(name);
  const request = useRef(null);
  const version = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const handlers = useStableHandlers({
    async reload() {
      if (pending) {
        showNotice?.("다른 편집기의 변경사항이 있습니다. 편집 중인 초안을 유지합니다.");
        return;
      }
      request.current?.abort();
      const controller = request.current = new AbortController();
      setLoading(true);
      setError("");
      try {
        const response = await fetch(url, { cache: "no-store", signal:controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "리소스를 읽지 못했습니다.");
        if (!controller.signal.aborted) await accept(data, controller.signal);
        if (!controller.signal.aborted) version.current = response.headers.get("X-GMA-Revision");
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    async write(target, options) {
      const headers = new Headers(options.headers);
      if (version.current) headers.set("X-GMA-Revision", version.current);
      const response = await fetch(target, { ...options, headers });
      if (response.ok) version.current = response.headers.get("X-GMA-Revision");
      return response;
    },
    publish() {
      window.dispatchEvent(new CustomEvent(saved, { detail: { url, sender: request } }));
      void list?.({ silent: true });
    }
  });
  const revision = useAgentResource(dir, name, () => {}, () => pending, showNotice);
  useLayoutEffect(() => {
    // A user edit can race a slow peer refresh (including path grid metadata).
    if (pending && loading) {
      request.current?.abort();
      setLoading(false);
    }
  }, [pending, loading]);
  useEffect(() => {
    void handlers.reload();
    return () => request.current?.abort();
  }, [handlers, revision, url]);
  useEffect(() => {
    function sync({ detail }) {
      if (detail.url !== url || detail.sender === request) return;
      void list?.({ silent: true });
      void handlers.reload();
    }
    window.addEventListener(saved, sync);
    return () => window.removeEventListener(saved, sync);
  }, [url, handlers, list]);
  return { ...handlers, url, loading, error };
}

export function usePaneDocument(props, dir, signature, read) {
  const [draft, setDraft] = useState(null);
  const [baseline, setBaseline] = useState("");
  const draftRef = useRef(null);
  const snapshot = useMemo(() => draft ? signature(draft) : "", [draft, signature]);
  const dirty = snapshot !== baseline;
  const file = usePaneFile(props, dir, dirty, async (data, signal) => {
    const next = await read(data, signal);
    if (signal.aborted) return;
    draftRef.current = next;
    setDraft(next);
    setBaseline(signature(next));
  });
  useLayoutEffect(() => { draftRef.current = draft; }, [draft]);
  function write(keepalive = false) {
    return file.write(file.url, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: snapshot, keepalive
    });
  }
  const { status, flush } = useAutoSaveResource({
    resourceKey: draft ? file.url : "", revision: snapshot, isDirty: dirty,
    active: props.isActive, standalone: props.hostMode === "floating",
    onError: props.showNotice,
    keepaliveSave: () => { void write(true).catch(() => {}); },
    async save() {
      const response = await write();
      if (!response.ok) throw new Error((await response.json()).error || "저장 실패");
      setBaseline(snapshot);
      file.publish();
    }
  });
  usePaneSave(props, dirty, status, flush, file.reload);
  return { ...file, draft, draftRef, setDraft, setBaseline, autoSaveStatus: status, saveNow: flush };
}
