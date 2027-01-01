import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { gmaTabs } from "./registry";
import { GmaOpenContext } from "./GmaOpenContext";
import { useTabEffect } from "../utils/tabActivity";
import { resourceItems } from "../utils/resourceItems";
import { explorerRequest } from "../components/resourceExplorerApi";
import { EmbeddedHost, useResourceEditor } from "./ResourceEditorContext";

export function usePaneSave({ onDirtyChange, onStatusChange, onRegisterHandle }, dirty, status, flush, reload) {
  useLayoutEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useLayoutEffect(() => {
    onStatusChange?.({ saving: status === "saving", error: status === "error" ? "저장 실패 · 초안을 유지했습니다." : null });
  }, [status, onStatusChange]);
  useLayoutEffect(() => {
    onRegisterHandle?.({ save: flush, reload });
    return () => onRegisterHandle?.(null);
  }, [flush, reload, onRegisterHandle]);
}

// The explorer supplies its list when embedded. A floating pane can also be
// opened directly by name, without mounting or initializing a second tree.
export function usePaneResources(dir, props) {
  const [list, setList] = useState([]);
  const [folders, setFolders] = useState([]);
  const [notice, showNotice] = useState("");
  const request = useRef(null);
  const reload = useCallback(async () => {
    request.current?.abort();
    const controller = request.current = new AbortController();
    try {
      const data = await explorerRequest("/local/" + dir, undefined, controller.signal);
      if (!controller.signal.aborted) {
        setList(resourceItems(data.items));
        setFolders(data.folders ?? data.virtualFolders ?? []);
      }
    } catch (error) {
      if (!controller.signal.aborted) showNotice(error.message);
    }
  }, [dir]);
  useEffect(() => {
    if (props.hostMode === "floating" && props.isActive) void reload();
    return () => request.current?.abort();
  }, [reload, props.hostMode, props.isActive]);
  useTabEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => showNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  const items = props.items ?? list;
  const selected = items.find(item => item.name === props.resourceName)
    ?? (props.resourceName ? { name: props.resourceName } : null);
  return { items, selected, reload: props.reload ?? reload, notice, showNotice,
    folders: props.folders ?? folders, setItems: props.setItems ?? setList };
}

export function useEmbeddedPane(active, type, name, select) {
  const link = useContext(GmaOpenContext)?.request;
  const [request, setRequest] = useState(null);
  useLayoutEffect(() => {
    if (type && link?.type === type && link.name === name) setRequest(link);
    else if (request && request.name !== name) setRequest(null);
  }, [link, type, name, request]);
  const { openResource } = useResourceEditor();
  const [reserve, setReserve] = useState(0);
  const { workspaceId, shellFocused } = useContext(EmbeddedHost);
  const dirty = useRef(false);
  const setDirty = useCallback(value => { dirty.current = value; }, []);
  useEffect(() => {
    if (!select || !name) return;
    const sync = ({ detail }) => {
      const item = detail.find(item => item.dir === gmaTabs[type] && item.name === name);
      if (item?.renamedTo && !dirty.current) select(item.renamedTo);
    };
    window.addEventListener("gma:resource-changes", sync);
    return () => window.removeEventListener("gma:resource-changes", sync);
  }, [select, type, name, dirty]);
  return {
    reserve, dirty,
    pane: {
      hostMode: "embedded", isActive: active, isFocused: active && !shellFocused, workspaceId,
      subTarget: request?.name === name ? request?.subTarget : undefined, targetRequest: request,
      onDirtyChange: setDirty, onReserveWidth: setReserve, onRequestOpenResource: openResource
    }
  };
}
