import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { TabActivity } from "./tabActivity";

type Save = (mode?: "manual") => void | boolean | Promise<boolean | void>;
type Status = "idle" | "saved" | "dirty" | "saving" | "error";
type Entry = { save: Save; status: Status };
// Floating child editors (including split event panes) belong to the shell's
// aggregate save handle, never to the underlying active GMA workspace tab.
export const FloatingEditorRoot = createContext<{ current: HTMLElement | null } | null>(null);
const activeSaves = new Set<Entry>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(fn => fn());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function currentStatus(): Status {
  for (const status of ["error", "saving", "dirty", "saved"] as const) {
    for (const entry of activeSaves) if (entry.status === status) return status;
  }
  return "idle";
}
export function useSaveStatus() {
  return useSyncExternalStore(subscribe, currentStatus);
}

export function workspaceDirty() {
  return ["saving", "dirty", "error"].includes(currentStatus());
}

// Only mounted editors in the active workspace may intercept a navigation.
// A tab can own multiple documents (e.g. extension metadata and source).
export function useWorkspaceSave(save: Save, status: Status, standalone = false) {
  const floating = useContext(FloatingEditorRoot);
  const active = useContext(TabActivity) && !standalone && !floating;
  const ref = useRef<Entry>({ save, status });
  useLayoutEffect(() => {
    ref.current.save = save;
    if (ref.current.status !== status) {
      ref.current.status = status;
      if (active) notify();
    }
  });
  useLayoutEffect(() => {
    if (!active) return;
    const entry = ref.current;
    activeSaves.add(entry);
    notify();
    return () => { activeSaves.delete(entry); notify(); };
  }, [active]);
}

export async function flushWorkspace(mode?: "manual") {
  for (const entry of Array.from(activeSaves)) {
    if (!activeSaves.has(entry)) return false;
    try {
      if (await entry.save(mode) === false) return false;
    } catch (error) {
      console.error("[Save]", error);
      return false;
    }
  }
  return true;
}

let navigation = 0;
export async function beforeChange() {
  const id = ++navigation;
  return await flushWorkspace() && id === navigation;
}

// A close dialog must stop the debounce until the user chooses save or discard.
export const AutoSavePaused = createContext(false);

type Options = {
  // The floating shell owns navigation and unload for all its mounted tabs.
  standalone?: boolean;
  enabled?: boolean;
  intervalSec?: number;
  active?: boolean;
  resourceKey: string;
  revision: unknown;
  isDirty: boolean;
  save: () => void | boolean | Promise<boolean | void>;
  checkAutoSave?: (signal: AbortSignal) => string | null | Promise<string | null>;
  keepaliveSave?: () => boolean | void;
  onError?: (message: string) => void;
};

export function useAutoSaveResource(options: Options) {
  const { resourceKey, revision, isDirty, enabled = true, intervalSec = 0.7, active = true } = options;
  const paused = useContext(AutoSavePaused);
  const floating = useContext(FloatingEditorRoot);
  const latest = useRef(options);
  const pending = useRef<Promise<boolean> | null>(null);
  const pendingKey = useRef<string>("");
  const checking = useRef<AbortController | null>(null);
  const [blocked, setBlocked] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const [state, setState] = useState<Status>("idle");
  useLayoutEffect(() => { latest.current = options; });
  useLayoutEffect(() => setState("idle"), [resourceKey]);
  useLayoutEffect(() => {
    setBlocked("");
    return () => checking.current?.abort();
  }, [resourceKey, revision, enabled]);
  useLayoutEffect(() => {
    if (paused) checking.current?.abort();
  }, [paused]);

  const flush = useCallback((mode?: "manual"): Promise<boolean> => {
    window.clearTimeout(timer.current);
    const { resourceKey: key, revision: requestedRevision } = latest.current;
    if (pending.current) {
      if (mode === "manual" && checking.current) {
        checking.current.abort();
        return pending.current.then(() => latest.current.resourceKey === key &&
          Object.is(latest.current.revision, requestedRevision) && flush("manual"));
      }
      if (pendingKey.current === key) return pending.current;
      return pending.current.catch(() => false).then(() => flush(mode));
    }
    if (!latest.current.isDirty || !key) return Promise.resolve(true);
    const write = async () => {
      try {
        while (latest.current.resourceKey === key) {
          const snapshot = latest.current;
          if (!snapshot.isDirty) return true;
          const manual = mode === "manual" && Object.is(snapshot.revision, requestedRevision);
          if (snapshot.checkAutoSave && !manual) {
            const controller = checking.current = new AbortController();
            let reason: string | null;
            try {
              reason = await snapshot.checkAutoSave(controller.signal);
            } catch {
              reason = "코드 진단을 완료하지 못했습니다.";
            } finally {
              checking.current = null;
            }
            // The writer may read live refs. Never authorize a later edit with
            // diagnostics for the previous text, even during a queued write.
            if (controller.signal.aborted || latest.current.resourceKey !== key ||
                !Object.is(latest.current.revision, snapshot.revision)) {
              setState("idle");
              return false;
            }
            if (reason) {
              setBlocked(reason);
              setState("idle");
              return false;
            }
          }
          setBlocked("");
          setState("saving");
          if (await snapshot.save() === false) {
            setState("error");
            return false;
          }
          // React may batch the clean flag with the next edit. Compare the
          // actual document revision, never the callback or render count.
          if (latest.current.resourceKey !== key) return false;
          if (!Object.is(latest.current.revision, snapshot.revision) && !latest.current.isDirty) {
            // Undo may have returned to the pre-write baseline while saving.
            // Wait for the editor to publish the newly persisted baseline.
            await new Promise(resolve => window.setTimeout(resolve, 0));
          }
          if (!latest.current.isDirty || Object.is(latest.current.revision, snapshot.revision)) {
            setState("saved");
            return true;
          }
          window.clearTimeout(timer.current);
        }
        return false;
      } catch (error) {
        setState("error");
        latest.current.onError?.(error instanceof Error ? error.message : "저장 실패");
        return false;
      } finally {
        pending.current = null;
        pendingKey.current = "";
      }
    };
    pendingKey.current = key;
    pending.current = Promise.resolve().then(write);
    return pending.current;
  }, []);

  const status: Status = !resourceKey ? "idle" : state === "saving" ? state :
    isDirty ? (state === "error" ? "error" : "dirty") : "saved";
  useWorkspaceSave(flush, status, options.standalone);
  useLayoutEffect(() => {
    if (paused || !active || !resourceKey || !isDirty || !enabled) return;
    timer.current = window.setTimeout(flush, intervalSec * 1000);
    return () => window.clearTimeout(timer.current);
  }, [paused, active, enabled, resourceKey, revision, intervalSec, isDirty, flush]);

  useEffect(() => {
    if (floating || options.standalone) return;
    function unload(event: BeforeUnloadEvent) {
      const doc = latest.current;
      if (!doc.isDirty) return;
      // beforeunload cannot wait for a diagnostic response. Keep the native
      // leave/stay prompt instead of sending an unchecked keepalive write.
      if (!pending.current && doc.keepaliveSave && !doc.checkAutoSave) {
        if (doc.keepaliveSave() === false) event.preventDefault();
      } else {
        event.preventDefault();
      }
    }
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [options.standalone, floating]);
  return { status, flush, blocked: isDirty && enabled ? blocked : "" };
}
