import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { TabActivity } from "./tabActivity";

type Save = () => void | boolean | Promise<boolean | void>;
type Status = "idle" | "saved" | "dirty" | "saving" | "error";
type Entry = { save: Save; status: Status };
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

// Only mounted editors in the active workspace may intercept a navigation.
// A tab can own multiple documents (e.g. extension metadata and source).
export function useWorkspaceSave(save: Save, status: Status) {
  const active = useContext(TabActivity);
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

export async function flushWorkspace() {
  for (const entry of Array.from(activeSaves)) {
    if (!activeSaves.has(entry)) return false;
    try {
      if (await entry.save() === false) return false;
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

type Options = {
  enabled?: boolean;
  intervalSec?: number;
  active?: boolean;
  resourceKey: string;
  revision: unknown;
  isDirty: boolean;
  save: Save;
  keepaliveSave?: () => void;
  onError?: (message: string) => void;
};

export function useAutoSaveResource(options: Options) {
  const { resourceKey, revision, isDirty, enabled = true, intervalSec = 0.7, active = true } = options;
  const latest = useRef(options);
  const pending = useRef<Promise<boolean> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [state, setState] = useState<Status>("idle");
  useLayoutEffect(() => { latest.current = options; });
  useLayoutEffect(() => setState("idle"), [resourceKey]);

  const flush = useCallback((): Promise<boolean> => {
    window.clearTimeout(timer.current);
    if (pending.current) return pending.current;
    if (!latest.current.isDirty || !latest.current.resourceKey) return Promise.resolve(true);
    const key = latest.current.resourceKey;
    const write = async () => {
      setState("saving");
      try {
        while (latest.current.resourceKey === key) {
          const snapshot = latest.current;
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
      }
    };
    pending.current = Promise.resolve().then(write);
    return pending.current;
  }, []);

  const status = !resourceKey ? "idle" : state === "saving" ? state :
    isDirty ? (state === "error" ? "error" : "dirty") : "saved";
  useWorkspaceSave(flush, status);
  useEffect(() => {
    if (!active || !resourceKey || !isDirty || !enabled) return;
    timer.current = window.setTimeout(flush, intervalSec * 1000);
    return () => window.clearTimeout(timer.current);
  }, [active, enabled, resourceKey, revision, intervalSec, isDirty, flush]);

  useEffect(() => {
    function unload(event: BeforeUnloadEvent) {
      const doc = latest.current;
      if (doc.active === false || !doc.isDirty) return;
      if (!pending.current && doc.keepaliveSave) doc.keepaliveSave();
      else event.preventDefault();
    }
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, []);
  return { status, flush };
}
