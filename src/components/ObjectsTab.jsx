import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, RefreshCw, Save, Settings, SlidersHorizontal, WandSparkles, X } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import ResourceTreePicker from "./ResourceTreePicker";
import GmObjectEventIcon from "./GmObjectEventIcon";
import AddObjectEventModal from "./AddObjectEventModal";
import GmObjectAiPanel from "./GmObjectAiPanel";
import ObjectVariablesPanel from "./ObjectVariablesPanel";
import PanelResizeHandle from "./PanelResizeHandle";
import { GmGmlEditor } from "./GmGmlEditor";
import CodeEditorSettingsPanel from "./CodeEditorSettingsPanel";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { mapGmObjectEvent, sortObjectEvents } from "../utils/gmObjectEvents";

const readObjectFolderContents = (path) => readFolderContents("object", path);

function ObjectExplorerThumbnail({ item }) {
  const [failedSpriteName, setFailedSpriteName] = useState(null);
  const spriteName = item.spriteName || "";
  if (!spriteName || failedSpriteName === spriteName) {
    return <Box size={16} strokeWidth={1.7} aria-hidden="true" className="shrink-0 text-[#BFC6DF]" />;
  }
  return (
    <span className="grid h-[18px] w-[18px] shrink-0 place-items-center overflow-hidden rounded-[2px] border border-[#454545] bg-[#171717]">
      <img
        src={`/local/sprites/${encodeURIComponent(spriteName)}/frame/0`}
        alt=""
        loading="lazy"
        decoding="async"
        className="block h-full w-full"
        style={{ width: 18, height: 18, objectFit: "contain", imageRendering: "pixelated" }}
        onError={() => setFailedSpriteName(spriteName)}
      />
    </span>
  );
}

const renderItemIcon = (item) => <ObjectExplorerThumbnail item={item} />;
const renderItemMeta = (item) => <span className="mr-2 shrink-0 rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 text-[9px] text-[#C3C9DC]">{item.eventCount ?? 0}</span>;

export default function ObjectsTab({ active, openRequest }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [eventLoading, setEventLoading] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [showVariables, setShowVariables] = useState(false);
  const [variableCount, setVariableCount] = useState(null);
  const variablesFlushRef = useRef(null);
  const [code, setCode] = useState("");
  const [originalCode, setOriginalCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [sprites, setSprites] = useState([]);
  const [spriteFolders, setSpriteFolders] = useState([]);
  const [scripts, setScripts] = useState([]);
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addEventModalOpen, setAddEventModalOpen] = useState(false);
  const [pendingDeleteEvent, setPendingDeleteEvent] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [lintRefreshKey, setLintRefreshKey] = useState(0);
  const explorerRef = useRef(null);
  const deleteConfirmRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(null);
  const selectedNameRef = useRef("");
  const selectedEventRef = useRef(null);
  const codeRef = useRef("");
  const eventCodeOverrideRef = useRef(null);
  selectedNameRef.current = selectedName;
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_object_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 260;
    } catch {
      return 260;
    }
  });
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_object_inspector_width"));
      return Number.isFinite(saved) ? Math.min(460, Math.max(260, saved)) : 320;
    } catch {
      return 320;
    }
  });
  const [aiPanelWidth, setAiPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_object_ai_panel_width"));
      return Number.isFinite(saved) ? Math.min(560, Math.max(260, saved)) : 380;
    } catch {
      return 380;
    }
  });
  const codeEditorSettings = useCodeEditorSettings();
  const selected = items.find((item) => item.name === selectedName);
  const dirty = Boolean(selectedEvent) && code !== originalCode;

  useEffect(() => {
    selectedEventRef.current = selectedEvent;
  }, [selectedEvent]);

  useEffect(() => {
    codeRef.current = code;
  }, [code]);

  const showNotice = (message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  };

  const reload = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/objects", undefined, request.signal);
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders);
        setSelectedName((current) => data.items.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    reload();
    const controller = new AbortController();
    const loadScripts = async () => {
      try {
        const response = await fetch("/local/scripts", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("스크립트 목록을 불러오지 못했습니다.");
        const data = await response.json();
        if (!controller.signal.aborted) setScripts(resourceItems(data.items).map((item) => item.name));
      } catch {
        if (!controller.signal.aborted) setScripts([]);
      }
    };
    const loadSprites = async () => {
      const allSprites = [];
      let offset = 0;
      let folders = [];
      try {
        while (true) {
          const response = await fetch(`/local/sprites?offset=${offset}&limit=120`, { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error("스프라이트 목록을 불러오지 못했습니다.");
          const data = await response.json();
          folders = data.virtualFolders ?? data.folders ?? folders;
          allSprites.push(...resourceItems(data.items));
          if (!data.hasMore || !data.items?.length) break;
          offset += data.items.length;
        }
        if (!controller.signal.aborted) {
          setSprites(allSprites);
          setSpriteFolders(folders);
        }
      } catch {
        if (!controller.signal.aborted) {
          setSprites([]);
          setSpriteFolders([]);
        }
      }
    };
    void loadScripts();
    void loadSprites();
    void loadProjectSymbols(true);
    return () => { controller.abort(); };
  }, [active, reload]);

  const agentRevision = useAgentResource("objects", selectedName, reload,
    () => dirty || saving || pendingProperties, showNotice);

  useEffect(() => () => {
    requestRef.current?.abort();
    requestRef.current = null;
    window.clearTimeout(noticeTimer.current);
  }, []);

  useTabEffect(() => {
    if (!pendingDeleteEvent) return;
    window.requestAnimationFrame(() => deleteConfirmRef.current?.focus());
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !deleteBusy) {
        event.preventDefault();
        setPendingDeleteEvent(null);
      } else if (event.key === "Enter" && !deleteBusy) {
        event.preventDefault();
        void deleteEvent(pendingDeleteEvent);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [pendingDeleteEvent, deleteBusy, dirty, selectedEvent, selectedName]);

  useEffect(() => {
    if (!selectedName) {
      setDetailLoading(false);
      setDetail(null);
      setSelectedEvent(null);
      setCode("");
      setOriginalCode("");
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    fetch(`/local/objects/${encodeURIComponent(selectedName)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "오브젝트 정보를 불러오지 못했습니다.");
        if (!controller.signal.aborted) {
          setDetail(data);
          setSelectedEvent((current) => data.eventList?.some((event) => event.fileName === current?.fileName) ? current : null);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setDetail(null);
          showNotice(error.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => { controller.abort(); };
  }, [selectedName, agentRevision]);

  useEffect(() => {
    if (!selectedName || !selectedEvent) {
      setEventLoading(false);
      setCode("");
      setOriginalCode("");
      codeRef.current = "";
      return;
    }
    const controller = new AbortController();
    const override = eventCodeOverrideRef.current;
    if (override?.fileName === selectedEvent.fileName) {
      setEventLoading(false);
      setCode(override.code);
      setOriginalCode(override.code);
      codeRef.current = override.code;
      eventCodeOverrideRef.current = null;
      return () => { controller.abort(); };
    }
    fetch(`/local/objects/${encodeURIComponent(selectedName)}/event?fileName=${encodeURIComponent(selectedEvent.fileName)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "이벤트 코드를 불러오지 못했습니다.");
        if (!controller.signal.aborted) {
          setCode(data.code || "");
          setOriginalCode(data.code || "");
          codeRef.current = data.code || "";
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setCode("");
          setOriginalCode("");
          showNotice(error.message);
        }
      })
      .finally(() => { if (!controller.signal.aborted) setEventLoading(false); });
    return () => { controller.abort(); };
  }, [selectedName, selectedEvent?.fileName, agentRevision]);

  const saveEvent = async ({ silent = false } = {}) => {
    if (!selectedName || !selectedEvent || eventLoading) return false;
    setSaving(true);
    try {
      await explorerRequest(`/local/objects/${encodeURIComponent(selectedName)}/event/save`, {
        fileName: selectedEvent.fileName,
        code
      });
      setOriginalCode(code);
      setLintRefreshKey((current) => current + 1);
      void loadProjectSymbols("updated");
      if (!silent) showNotice(`"${selectedEvent.label}" 이벤트를 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice(error.message);
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const { flush: flushCode } = useAutoSaveResource({
    enabled: codeEditorSettings.autoSave,
    intervalSec: codeEditorSettings.autoSaveIntervalSec,
    active,
    resourceKey: selectedName && selectedEvent ? `${selectedName}:${selectedEvent.fileName}` : "",
    isDirty: dirty && !eventLoading,
    revision: code,
    onError: showNotice,
    save: () => saveEvent({ silent: true }),
    keepaliveSave: () => {
      if (!selectedName || !selectedEvent) return;
      const payload = JSON.stringify({ fileName: selectedEvent.fileName, code });
      const sent = navigator.sendBeacon?.(
        `/local/objects/${encodeURIComponent(selectedName)}/event/save`,
        new Blob([payload], { type: "application/json" })
      );
      if (!sent) {
        void fetch(`/local/objects/${encodeURIComponent(selectedName)}/event/save`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true
        }).catch(() => {});
      }
    }
  });

  const switchObject = async (name) => {
    if (name === selectedName) return true;
    if (!await flushCode()) return false;
    if (variablesFlushRef.current && !await variablesFlushRef.current()) return false;
    setSelectedEvent(null);
    setShowVariables(false);
    setVariableCount(null);
    setSelectedName(name);
    return true;
  };

  const handledOpenNonceRef = useRef(null);
  useEffect(() => {
    if (!openRequest?.name || !openRequest?.nonce) return;
    if (handledOpenNonceRef.current === openRequest.nonce) return;
    if (!items.some((item) => item.name === openRequest.name)) return;
    handledOpenNonceRef.current = openRequest.nonce;
    void switchObject(openRequest.name).then((ok) => {
      if (ok) {
        const target = items.find((item) => item.name === openRequest.name);
        if (target?.folderPath) explorerRef.current?.expandFolderPath(target.folderPath);
      }
    });
  }, [openRequest, items]);

  const switchEvent = async (event) => {
    if (!showVariables && event.fileName === selectedEvent?.fileName) return;
    if (!await flushCode()) return false;
    if (showVariables && variablesFlushRef.current && !await variablesFlushRef.current()) return false;
    setShowVariables(false);
    setEventLoading(true);
    setSelectedEvent(event);
  };

  const openVariables = async () => {
    if (showVariables) return;
    if (!await flushCode()) return false;
    setSelectedEvent(null);
    setShowVariables(true);
  };

  const nameError = create ? resourceNameError(create.name, items, "오브젝트") : "";

  const createObject = async (event) => {
    event.preventDefault();
    if (creating || !create.name || nameError) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/objects/create", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.object.name);
      explorerRef.current?.expandFolderPath(data.object.folderPath);
      void loadProjectSymbols(true);
      showNotice(`"${data.object.name}" 오브젝트를 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateObject = async (item, newName) => {
    if (!await flushCode()) return false;
    const data = await explorerRequest("/local/objects/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.object.name);
    void loadProjectSymbols(true);
    showNotice(`"${data.object.name}" 오브젝트를 복제했습니다.`);
  };

  const deleteObject = async (item) => {
    await explorerRequest("/local/objects/delete", { name: item.name });
    await reload();
    if (selectedName === item.name) setSelectedName("");
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 오브젝트를 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("object", path, deleteContents);
    await reload();
    if (selectedName && selected?.folderPath && (selected.folderPath === path || selected.folderPath.startsWith(`${path}/`))) setSelectedName("");
    void loadProjectSymbols(true);
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) {
      await reload();
      void loadProjectSymbols(true);
    }
    return result;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_object_explorer_width", String(width)); } catch {}
  };

  const changeInspectorWidth = (width) => {
    setInspectorWidth(width);
    try { localStorage.setItem("gm_object_inspector_width", String(width)); } catch {}
  };

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_object_ai_panel_width", String(width)); } catch {}
  };

  const [pendingProperties, setPendingProperties] = useState(null);
  const saveProperty = patch => {
    if (!selectedName || detail?.name !== selectedName) return;
    setDetail(current => current && patchDetailValues(patch, current));
    setPendingProperties(current => ({ ...current, ...patch }));
  };

  useAutoSaveResource({
    active, resourceKey: selectedName, revision: pendingProperties, isDirty: Boolean(pendingProperties),
    onError: showNotice,
    save: async () => {
      const patch = pendingProperties;
      await explorerRequest(`/local/objects/${encodeURIComponent(selectedName)}/properties`, patch);
      setPendingProperties(current => current === patch ? null : current);
      if (Object.hasOwn(patch, "spriteName")) {
        setItems(current => current.map(item => item.name === selectedName
          ? { ...item, spriteName: patch.spriteName || null } : item));
      }
      void loadProjectSymbols(true);
    }
  });

  const patchDetailValues = (patch, current) => {
    const next = { ...current };
    if (Object.hasOwn(patch, "spriteName")) next.spriteId = patch.spriteName ? { name: patch.spriteName, path: `sprites/${patch.spriteName}/${patch.spriteName}.yy` } : null;
    if (Object.hasOwn(patch, "spriteMaskName")) next.spriteMaskId = patch.spriteMaskName ? { name: patch.spriteMaskName, path: `sprites/${patch.spriteMaskName}/${patch.spriteMaskName}.yy` } : null;
    if (Object.hasOwn(patch, "parentObjectName")) next.parentObjectId = patch.parentObjectName ? { name: patch.parentObjectName, path: `objects/${patch.parentObjectName}/${patch.parentObjectName}.yy` } : null;
    for (const key of ["visible", "solid", "persistent", "managed", "physicsObject"]) {
      if (Object.hasOwn(patch, key)) next[key] = Boolean(patch[key]);
    }
    return next;
  };

  const reloadDetail = async (name = selectedName, preferredFileName = null) => {
    if (!name || selectedNameRef.current !== name) return null;
    const response = await fetch(`/local/objects/${encodeURIComponent(name)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "오브젝트 정보를 불러오지 못했습니다.");
    if (selectedNameRef.current !== name) return null;
    setDetail(pendingProperties ? patchDetailValues(pendingProperties, data) : data);
    if (preferredFileName) {
      const matchedEvent = (data.eventList || []).find((event) => event.fileName === preferredFileName);
      if (matchedEvent) setSelectedEvent(matchedEvent);
    }
    return data;
  };

  const syncAppliedObjectChanges = (data, appliedChanges) => {
    if (!selectedNameRef.current) return;
    const name = selectedNameRef.current;
    setLintRefreshKey((current) => current + 1);
    if (Array.isArray(data.eventList)) {
      setDetail((current) => current ? { ...current, eventList: sortObjectEvents(data.eventList) } : current);
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: data.eventList.length }
          : item
      ));
    }

    const currentFileName = selectedEventRef.current?.fileName;
    const affected = appliedChanges.find((change) =>
      change.fileName === currentFileName
    );
    if (affected && affected.action === "delete") {
      setSelectedEvent(null);
      setCode("");
      setOriginalCode("");
      codeRef.current = "";
      return;
    }
    if (affected && (affected.action === "update" || affected.action === "create")) {
      setCode(affected.code);
      setOriginalCode(affected.code);
      codeRef.current = affected.code;
      setSelectedEvent((current) => {
        if (current?.fileName === affected.fileName) return { ...current, ...affected };
        return current;
      });
      return;
    }

    if (!selectedEventRef.current) {
      const created = appliedChanges.find((change) => change.action === "create");
      if (created) {
        const event = {
          fileName: created.fileName,
          label: created.label,
          category: created.label,
          eventType: created.eventType,
          eventNum: created.eventNum,
          collisionObjectName: created.collisionObjectName || null
        };
        setSelectedEvent(event);
        setCode(created.code);
        setOriginalCode(created.code);
        codeRef.current = created.code;
      }
    }
    void loadProjectSymbols(true);
  };

  const syncRolledBackObjectChanges = async (data) => {
    const name = selectedNameRef.current;
    if (!name) return;
    setLintRefreshKey((current) => current + 1);
    if (Array.isArray(data.eventList)) {
      setDetail((current) => current ? { ...current, eventList: sortObjectEvents(data.eventList) } : current);
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: data.eventList.length }
          : item
      ));
    }
    await reloadDetail(name);
    const event = selectedEventRef.current;
    if (!event) return;
    try {
      const response = await fetch(
        `/local/objects/${encodeURIComponent(name)}/event?fileName=${encodeURIComponent(event.fileName)}`,
        { cache: "no-store" }
      );
      const eventData = await response.json();
      if (!response.ok) throw new Error(eventData.error || "이벤트 코드를 불러오지 못했습니다.");
      if (selectedNameRef.current !== name || selectedEventRef.current?.fileName !== event.fileName) return;
      setCode(eventData.code || "");
      setOriginalCode(eventData.code || "");
      codeRef.current = eventData.code || "";
    } catch (error) {
      showNotice(error.message);
    }
  };

  const addEvent = async (eventType, eventNum, collisionObjectNameValue = null) => {
    if (!selectedName) return;
    const name = selectedName;
    const mapped = mapGmObjectEvent({
      eventType,
      eventNum,
      collisionObjectName: collisionObjectNameValue
    });
    const optimisticEvent = {
      fileName: mapped.fileName,
      label: mapped.label,
      category: mapped.category,
      eventType,
      eventNum,
      collisionObjectName: collisionObjectNameValue
    };
    const optimisticCode = `/// ${mapped.label}\n`;
    setDetail((current) => {
      if (!current) return current;
      const eventList = Array.isArray(current.eventList) ? current.eventList : [];
      if (eventList.some((event) => event.fileName === optimisticEvent.fileName)) {
        return current;
      }
      return {
        ...current,
        eventList: sortObjectEvents([...eventList, optimisticEvent])
      };
    });
    setItems((current) => current.map((item) =>
      item.name === name
        ? { ...item, eventCount: Math.max(0, Number(item.eventCount || 0)) + 1 }
        : item
    ));
    setShowVariables(false);
    setSelectedEvent(optimisticEvent);
    setCode(optimisticCode);
    setOriginalCode(optimisticCode);
    codeRef.current = optimisticCode;
    eventCodeOverrideRef.current = { fileName: optimisticEvent.fileName, code: optimisticCode };
    setAddEventModalOpen(false);

    try {
      const data = await explorerRequest(`/local/objects/${encodeURIComponent(name)}/event/add`, {
        eventType,
        eventNum,
        collisionObjectName: collisionObjectNameValue
      });
      if (selectedNameRef.current !== name) return;
      const confirmedEvent = data.addedEvent || data.event;
      const confirmedEventList = sortObjectEvents(
        Array.isArray(data.eventList) ? data.eventList : (detail?.eventList || [])
      );
      setDetail((current) => current ? { ...current, eventList: confirmedEventList } : current);
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: confirmedEventList.length }
          : item
      ));
      setSelectedEvent(confirmedEvent);
      if (typeof data.code === "string" && codeRef.current === optimisticCode) {
        setCode(data.code);
        setOriginalCode(data.code);
        codeRef.current = data.code;
      }
      eventCodeOverrideRef.current = typeof data.code === "string"
        ? { fileName: confirmedEvent.fileName, code: data.code }
        : null;
      setLintRefreshKey((current) => current + 1);
      void loadProjectSymbols(true);
      showNotice(`"${confirmedEvent.label}" 이벤트를 추가했습니다.`);
    } catch (error) {
      if (selectedNameRef.current === name) {
        setDetail((current) => {
          if (!current) return current;
          return {
            ...current,
            eventList: (Array.isArray(current.eventList) ? current.eventList : [])
              .filter((event) => event.fileName !== optimisticEvent.fileName)
          };
        });
        setItems((current) => current.map((item) =>
          item.name === name
            ? { ...item, eventCount: Math.max(0, Number(item.eventCount || 0) - 1) }
            : item
        ));
        if (selectedEventRef.current?.fileName === optimisticEvent.fileName) {
          setSelectedEvent(null);
          setCode("");
          setOriginalCode("");
          codeRef.current = "";
        }
      }
      eventCodeOverrideRef.current = null;
      showNotice(error.message);
    }
  };

  const deleteEvent = async (event) => {
    if (selectedEvent?.fileName === event.fileName && !await flushCode()) return;
    const name = selectedName;
    setDeleteBusy(true);
    try {
      const data = await explorerRequest(`/local/objects/${encodeURIComponent(name)}/event/delete`, {
        eventType: event.eventType,
        eventNum: event.eventNum,
        collisionObjectName: event.collisionObjectName
      });
      if (selectedEvent?.fileName === event.fileName) setSelectedEvent(null);
      setDetail((current) => {
        if (!current) return current;
        const eventList = Array.isArray(current.eventList) ? current.eventList : [];
        return {
          ...current,
          eventList: eventList.filter((currentEvent) => currentEvent.fileName !== event.fileName)
        };
      });
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: Math.max(0, Number(item.eventCount || 0) - 1) }
          : item
      ));
      if (Array.isArray(data.eventList) && selectedNameRef.current === name) {
        setDetail((current) => current
          ? { ...current, eventList: sortObjectEvents(data.eventList) }
          : current
        );
        setItems((current) => current.map((item) =>
          item.name === name
            ? { ...item, eventCount: data.eventList.length }
            : item
        ));
      }
      setLintRefreshKey((current) => current + 1);
      void loadProjectSymbols(true);
      showNotice(`"${event.label}" 이벤트를 삭제했습니다.`);
      setPendingDeleteEvent(null);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const relativePath = selectedName && selectedEvent ? `objects/${selectedName}/${selectedEvent.fileName}` : undefined;
  const resourceCompletions = useMemo(() => ({
    objects: items.map(item => ({ name: item.name, detail: "object" })),
    scripts: [],
    sprites: sprites.map(sprite => ({ name: sprite.name, detail: "sprite" })),
    scriptName: selectedName,
    relativePath
  }), [items, sprites, selectedName, relativePath]);
  const parentExcludedNames = (() => {
    if (!selectedName) return [];
    const excluded = new Set([selectedName]);
    let added = true;
    while (added) {
      added = false;
      for (const item of items) {
        if (!excluded.has(item.name) && item.parentName && excluded.has(item.parentName)) {
          excluded.add(item.name);
          added = true;
        }
      }
    }
    return [...excluded];
  })();

  return (
    <div className="h-full min-h-0">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm_object_explorer"
        resourceType="object"
        resourceLabel="오브젝트"
        createActionLabel="새 오브젝트"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => { void switchObject(item.name); }}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateObject}
        onDelete={deleteObject}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readObjectFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 오브젝트가 없습니다. '+ 새 오브젝트'로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        listFooter={loading && <p role="status" className="p-3 text-center text-xs text-[#9E9E9E]">오브젝트 불러오는 중...</p>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={260}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        splitPanelLabel="오브젝트 탐색기 너비 조절"
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        {selected ? (
          <div className="flex min-h-0 min-w-0 flex-1">
            <section
              className="object-inspector shrink-0 overflow-y-auto overscroll-contain border-l border-[#141414] bg-[#232323]"
              style={{ width: inspectorWidth }}
            >
              <header className="sticky top-0 z-10 border-b border-[#141414] bg-[#292929] px-3 py-2">
                <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]">{selected.name}</h2>
                <p className="truncate text-[10px] text-[#9E9E9E]">{detail?.folderPath || selected.folderPath || "(루트)"}</p>
              </header>

              {detailLoading ? (
                <div className="p-4 text-[11px] text-[#9E9E9E]">오브젝트 불러오는 중...</div>
              ) : detail ? (
                <div className="p-3">
                  <section className="mb-4">
                    <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-[#9E9E9E]">Sprite</h3>
                    <div className="mb-2 grid h-[104px] place-items-center overflow-hidden rounded-[4px] border border-[#454545] bg-[#1B1B1B]">
                      {detail.spriteId?.name ? (
                        <img
                          src={`/local/sprites/${encodeURIComponent(detail.spriteId.name)}/frame/0`}
                          alt={detail.spriteId.name}
                          className="h-[96px] w-[96px] object-contain"
                          style={{ imageRendering: "pixelated", objectFit: "contain" }}
                        />
                      ) : (
                        <div className="text-[11px] text-[#777777]">No Sprite</div>
                      )}
                    </div>
                    <label className="block">
                      <span className="field-label mb-1">Sprite</span>
                      <ResourceTreePicker
                        kind="sprite"
                        items={sprites}
                        folders={spriteFolders}
                        selectedName={detail.spriteId?.name || null}
                        defaultLabel="No Sprite"
                        placeholder="스프라이트 또는 폴더 검색"
                        onChange={(name) => void saveProperty({ spriteName: name })}
                      />
                    </label>
                    <label className="mt-2 block">
                      <span className="field-label mb-1">Collision Mask</span>
                      <ResourceTreePicker
                        kind="sprite"
                        items={sprites}
                        folders={spriteFolders}
                        selectedName={detail.spriteMaskId?.name || null}
                        defaultLabel="Same As Sprite"
                        placeholder="스프라이트 또는 폴더 검색"
                        onChange={(name) => void saveProperty({ spriteMaskName: name })}
                      />
                    </label>
                  </section>

                  <section className="mb-4 grid grid-cols-2 gap-2 border-y border-[#383838] py-3">
                    {[
                      ["visible", "Visible"],
                      ["solid", "Solid"],
                      ["persistent", "Persistent"],
                      ["physicsObject", "Uses Physics"]
                    ].map(([key, label]) => (
                      <label key={key} className="flex min-h-6 items-center gap-2 box-border text-[11px] leading-4 text-[#DCDCDC]">
                        <input type="checkbox" className="m-0 h-3.5 w-3.5 shrink-0 box-border" checked={detail[key] === true} onChange={(event) => void saveProperty({ [key]: event.target.checked })} />
                        {label}
                      </label>
                    ))}
                  </section>

                  <section className="mb-4">
                    <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-[#9E9E9E]">Parent</h3>
                    <ResourceTreePicker
                      kind="object"
                      items={items}
                      folders={folders}
                      selectedName={detail.parentObjectId?.name || null}
                      defaultLabel="None"
                      placeholder="오브젝트 또는 폴더 검색"
                      excludedNames={parentExcludedNames}
                      onChange={(name) => void saveProperty({ parentObjectName: name })}
                    />
                  </section>

                  <section>
                    <div className="mb-2 flex items-center">
                      <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#9E9E9E]">Events</h3>
                      <div className="relative ml-auto">
                        <button type="button" onClick={() => setAddEventModalOpen(true)} className="primary-button !h-7 !min-h-7 !px-2 text-[10px]">
                          + 이벤트 추가
                        </button>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div
                        className={`group flex h-8 items-stretch overflow-hidden rounded-[3px] border-l-2 ${showVariables ? "border-[#36A364] bg-[#303D36]" : "border-transparent hover:bg-[#2D2D2D]"}`}
                      >
                        <button
                          type="button"
                          className="box-border flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left"
                          onClick={() => void openVariables()}
                        >
                          <SlidersHorizontal size={14} className="shrink-0 text-[#5CD68D]" />
                          <span className="truncate text-[11px] text-[#DCDCDC]">정의된 변수</span>
                          {(variableCount ?? detail.variableCount ?? 0) > 0 && (
                            <span className="ml-auto shrink-0 rounded-[2px] border border-[#3E5C4A] bg-[#24382C] px-1.5 text-[9px] text-[#9FDDB6]">
                              {variableCount ?? detail.variableCount}
                            </span>
                          )}
                        </button>
                      </div>
                      {sortObjectEvents(detail.eventList || []).map((event) => (
                        <div
                          key={event.fileName}
                          className={`group flex h-8 items-stretch overflow-hidden rounded-[3px] border-l-2 ${selectedEvent?.fileName === event.fileName ? "border-[#36A364] bg-[#303D36]" : "border-transparent hover:bg-[#2D2D2D]"}`}
                        >
                          <button
                            type="button"
                            className="box-border flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left"
                            onClick={() => void switchEvent(event)}
                          >
                            <GmObjectEventIcon eventType={event.eventType} size={14} />
                            <span className="truncate text-[11px] text-[#DCDCDC]">{event.label}</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`${event.label} 삭제`}
                            onClick={(clickEvent) => {
                              clickEvent.stopPropagation();
                              setPendingDeleteEvent(event);
                            }}
                            className="mr-1 hidden h-7 w-7 shrink-0 self-center place-items-center rounded-[3px] text-[#C9C9C9] hover:bg-[#603030] hover:text-[#FF9C9C] group-hover:grid"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              ) : (
                <div className="p-4 text-[11px] text-[#FF9C9C]">오브젝트를 불러올 수 없습니다.</div>
              )}
            </section>

            <PanelResizeHandle
              width={inspectorWidth}
              defaultWidth={320}
              minWidth={260}
              maxWidth={460}
              direction="right"
              label="오브젝트 인스펙터 너비 조절"
              onWidthChange={changeInspectorWidth}
              onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
            />

            <section className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#202020]">
              {showVariables ? (
                <ObjectVariablesPanel
                  key={selectedName}
                  objectName={selectedName}
                  sprites={sprites}
                  flushRef={variablesFlushRef}
                  onCountChange={setVariableCount}
                  showNotice={showNotice}
                />
              ) : selectedEvent ? (
                <>
                  <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <h2 className="flex min-w-0 items-center gap-1 truncate text-[12px] font-bold text-[#EFEFEF]">
                          <span className="shrink-0">{selectedName}</span>
                          <span className="shrink-0 text-[#777]">/</span>
                          <GmObjectEventIcon eventType={selectedEvent.eventType} size={15} />
                          <span className="truncate">{selectedEvent.label} ({selectedEvent.fileName})</span>
                        </h2>
                        {dirty && <span className="text-[13px] text-[#E7C36A]" title="저장되지 않은 변경사항">*</span>}
                      </div>
                    </div>
                    <button type="button" onClick={() => setSettingsOpen(true)} className="secondary-button ml-auto !h-8 !min-h-8 !px-2 text-[10px]">
                      <Settings size={13} /> 에디터 설정
                    </button>
                    <button type="button" onClick={flushCode} disabled={saving || !dirty} className="primary-button !h-8 !min-h-8 !px-3 text-[10px]" title="Ctrl+S">
                      <Save size={13} /> {saving ? "저장 중" : "저장 (Ctrl+S)"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiPanelOpen((open) => !open)}
                      aria-pressed={aiPanelOpen}
                      className={`h-8 shrink-0 rounded-[3px] border px-2.5 text-[10px] ${aiPanelOpen ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"}`}
                    >
                      <WandSparkles size={12} className="mr-1 inline" /> AI 어시스턴트
                    </button>
                  </header>
                  <div className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
                    <div className="flex min-w-0 flex-1" style={{ minWidth: aiPanelOpen ? 400 : undefined }}>
                      <GmGmlEditor
                        loading={eventLoading}
                        value={code}
                        fileName={selectedEvent.fileName}
                        relativePath={relativePath}
                        scriptName={selectedName}
                        lintRefreshKey={lintRefreshKey}
                        objectAiContext={{
                          objectName: selectedName,
                          eventFileName: selectedEvent.fileName,
                          eventLabel: selectedEvent.label,
                          eventType: selectedEvent.eventType,
                          eventNum: selectedEvent.eventNum,
                          collisionObjectName: selectedEvent.collisionObjectName || undefined
                        }}
                        onChange={setCode}
                        onSave={() => { void flushCode(); }}
                        resources={resourceCompletions}
                      />
                    </div>
                    {aiPanelOpen && (
                      <PanelResizeHandle
                        width={aiPanelWidth}
                        defaultWidth={380}
                        minWidth={260}
                        maxWidth={560}
                        direction="right"
                        label="오브젝트 AI 어시스턴트 패널 너비 조절"
                        onWidthChange={changeAiPanelWidth}
                        onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
                      />
                    )}
                    {aiPanelOpen && (
                      <GmObjectAiPanel
                        key={selectedName}
                        open={aiPanelOpen}
                        onClose={() => setAiPanelOpen(false)}
                        objectName={selectedName}
                        detail={detail}
                        activeEvent={selectedEvent}
                        width={aiPanelWidth}
                        projectAssets={{
                          scripts,
                          objects: items.map((item) => item.name),
                          sprites: sprites.map((sprite) => sprite.name),
                          sounds: []
                        }}
                        onApplied={syncAppliedObjectChanges}
                        onRolledBack={(data) => void syncRolledBackObjectChanges(data)}
                        showNotice={showNotice}
                      />
                    )}
                  </div>
                </>
              ) : (
                <div className="grid h-full place-items-center p-8 text-center">
                  <div className="max-w-[460px] text-[12px] leading-6 text-[#9E9E9E]">
                    중앙 인스펙터에서 편집할 이벤트를 선택하거나 `+ 이벤트 추가`로 새 이벤트를 만드세요.
                  </div>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="grid h-full place-items-center p-8 text-center">
            <div className="max-w-[420px] text-[12px] leading-6 text-[#9E9E9E]">
              탐색기에서 오브젝트를 선택하세요.
            </div>
          </div>
        )}
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog title="새 오브젝트" action="생성" busy={creating} disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)} onSubmit={createObject}>
          <div className="space-y-4">
            <label className="block">
              <span className="field-label mb-1.5">오브젝트 이름</span>
              <input className="field h-9" data-explorer-focus placeholder="obj_" value={create.name}
                onChange={(event) => setCreate({ ...create, name: event.target.value })} />
              {nameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{nameError}</div>}
            </label>
            <label className="block">
              <span className="field-label mb-1.5">폴더</span>
              <select className="field h-9" value={create.folderPath} onChange={(event) => setCreate({ ...create, folderPath: event.target.value })}>
                {create.options.map((path) => <option key={path} value={path}>{path || "(루트)"}</option>)}
              </select>
            </label>
          </div>
        </ResourceExplorerDialog>
      )}

      {pendingDeleteEvent && createPortal(
        <div
          className="fixed inset-0 grid place-items-center bg-black/65 p-4"
          style={{ zIndex: 10000 }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleteBusy) setPendingDeleteEvent(null);
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-object-event-title"
            className="overflow-hidden rounded-[6px] border border-[#555555] bg-[#292929] shadow-2xl"
            style={{ width: 380, maxWidth: "90vw" }}
          >
            <header className="border-b border-[#171717] px-4 py-3">
              <h2 id="delete-object-event-title" className="text-[14px] font-bold text-[#EFEFEF]">이벤트 삭제</h2>
            </header>
            <div className="p-4">
              <div className="mb-3 flex items-center gap-2 rounded-[4px] border border-[#454545] bg-[#303030] px-3 py-2.5">
                <GmObjectEventIcon eventType={pendingDeleteEvent.eventType} size={18} />
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-semibold text-[#EFEFEF]">{pendingDeleteEvent.label}</div>
                  <div className="mt-0.5 truncate text-[10px] text-[#AFAFAF]">{pendingDeleteEvent.fileName}</div>
                </div>
              </div>
              <p className="text-[11px] leading-5 text-[#C9C9C9]">이 이벤트와 연결된 코드 파일이 삭제됩니다.</p>
            </div>
            <footer className="flex h-14 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setPendingDeleteEvent(null)}
                className="secondary-button !h-9 !min-h-9 !px-4"
              >
                취소
              </button>
              <button
                ref={deleteConfirmRef}
                type="button"
                disabled={deleteBusy}
                onClick={() => void deleteEvent(pendingDeleteEvent)}
                className="!h-9 !min-h-9 !border-[#8F3F3F] !bg-[#7A3030] !px-4 text-white hover:!bg-[#963939] disabled:cursor-not-allowed disabled:opacity-60"
                style={{ boxSizing: "border-box" }}
              >
                {deleteBusy ? "삭제 중..." : "삭제"}
              </button>
            </footer>
          </section>
        </div>,
        document.body
      )}

      {settingsOpen && (
        <div className="fixed inset-0 z-[10080] grid place-items-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="코드 에디터 설정">
          <div className="max-h-[calc(100vh-32px)] w-[min(760px,calc(100vw-32px))] overflow-y-auto rounded-[6px] border border-[#555] bg-[#282828] p-5 shadow-2xl">
            <header className="mb-2 flex items-center">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#EFEFEF]"><Settings size={16} /> 코드 에디터 설정</h2>
              <button type="button" onClick={() => setSettingsOpen(false)} className="ml-auto grid h-8 w-8 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="닫기"><X size={16} /></button>
            </header>
            <CodeEditorSettingsPanel />
          </div>
        </div>
      )}

      {notice && <div role="status" className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">{notice}</div>}
      {addEventModalOpen && detail && (
        <AddObjectEventModal
          objectName={selectedName}
          objectItems={items}
          folders={folders}
          existingEvents={detail.eventList || []}
          onClose={() => setAddEventModalOpen(false)}
          onAdd={async (eventType, eventNum, collisionObjectNameValue) => {
            await addEvent(eventType, eventNum, collisionObjectNameValue);
          }}
        />
      )}
    </div>
  );
}
