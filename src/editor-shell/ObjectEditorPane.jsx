import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GripVertical, Settings, SlidersHorizontal, WandSparkles, X } from "lucide-react";
import OpenFloatingButton from "./OpenFloatingButton";
import CodeSaveControl from "../components/CodeSaveControl";
import ResourceTreePicker from "../components/ResourceTreePicker";
import ModelPreviewThumb from "../components/models3d/ModelPreviewThumb";
import { modelBuiltEvent, modelVersion } from "../components/models3d/buildEvents";
import GmObjectEventIcon from "../components/GmObjectEventIcon";
import ObjectEventPicker from "../components/ObjectEventPicker";
import ObjectEventMenu, { eventMenuTrigger } from "../components/ObjectEventMenu";
import GmObjectAiPanel from "../components/GmObjectAiPanel";
import ObjectVariablesPanel from "../components/ObjectVariablesPanel";
import PanelResizeHandle from "../components/PanelResizeHandle";
import CodeEditorSettingsPanel from "../components/CodeEditorSettingsPanel";
import ObjectEventSplitWorkspace from "../components/objects/ObjectEventSplitWorkspace";
import { ObjectEventSave } from "../components/objects/ObjectEventPane";
import {
  openFloatingCodeWindow,
  publishFloatingCodeSaved,
  setFloatingCodeDrag,
  subscribeFloatingCodeSaved
} from "../components/floatingCode/floatingCodeStore";
import {
  createEmptyLayout,
  createSinglePaneLayout,
  findPanePosition,
  flattenLayout,
  MAX_EVENT_PANES,
  pickDefaultObjectEvent,
  pruneLayoutToEvents,
  removePane,
  replacePane,
  showEventInPane
} from "../components/objects/eventSplitLayout";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import { FloatingEditorRoot, useAutoSaveResource } from "../utils/useAutoSaveResource";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import { mapGmObjectEvent, sortObjectEvents } from "../utils/gmObjectEvents";

import { explorerRequest } from "../components/resourceExplorerApi";
import { useStableHandlers } from "../utils/useStableHandlers";
import { usePaneResources, usePaneSave } from "./usePane";
import { CompoundPane, OpenPaneButton, usePaneUpdates, usePaneTarget } from "./CompoundPane";

function propertyValues(data) {
  const { visible, solid, persistent, managed, physicsObject } = data;
  return { visible, solid, persistent, managed, physicsObject,
    spriteName: data.spriteId?.name ?? null,
    spriteMaskName: data.spriteMaskId?.name ?? null,
    parentObjectName: data.parentObjectId?.name ?? null };
}

export default function ObjectEditorPane(props) {
  const { resourceName: selectedName, isActive: active } = props;
  const { items, folders, selected, setItems, reload, notice, showNotice } = usePaneResources("objects", props);
  const portal = useContext(FloatingEditorRoot);
  const [variableStatus, setVariableStatus] = useState({});
  const [pendingProperties, setPendingProperties] = useState(null);
  const savedProperties = useRef({});
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [splitLayout, setSplitLayout] = useState(() => createEmptyLayout());
  const [activeEventFileName, setActiveEventFileName] = useState(null);
  const [eventBuffers, setEventBuffers] = useState({});
  const [draggingEvent, setDraggingEvent] = useState(null);
  const [showVariables, setShowVariables] = useState(false);
  const [variableCount, setVariableCount] = useState(null);
  const variablesFlushRef = useRef(null);
  const [sprites, setSprites] = useState([]);
  const [spriteFolders, setSpriteFolders] = useState([]);
  const [models3d, setModels3d] = useState([]);
  const [models3dUpAxis, setModels3dUpAxis] = useState("+Z");
  const [converting3d, setConverting3d] = useState(false);
  const [saving3d, setSaving3d] = useState(false);
  const [scripts, setScripts] = useState([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addEventModalOpen, setAddEventModalOpen] = useState(false);
  const [eventMenu, setEventMenu] = useState(null);
  const [changeFrom, setChangeFrom] = useState(null);
  const [pendingDeleteEvent, setPendingDeleteEvent] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [lintRefreshKey, setLintRefreshKey] = useState(0);
  const deleteConfirmRef = useRef(null);
  const selectedNameRef = useRef("");
  const splitLayoutRef = useRef(splitLayout);
  const activeEventFileNameRef = useRef(null);
  const editorArea = useRef(null);
  const [focusRequest, setFocusRequest] = useState(null);
  const eventBuffersRef = useRef(eventBuffers);
  const showVariablesRef = useRef(showVariables);
  const initializedObjectRef = useRef("");
  const eventFetchControllersRef = useRef(new Map());
  const eventCodeOverrideRef = useRef(null);
  const paneFlushRefs = useRef(new Map());
  const lastSelectedNameRef = useRef("");
  const lastFetchedAgentRevisionRef = useRef(0);
  selectedNameRef.current = selectedName;
  splitLayoutRef.current = splitLayout;
  activeEventFileNameRef.current = activeEventFileName;
  eventBuffersRef.current = eventBuffers;
  showVariablesRef.current = showVariables;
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
  const sortedEventList = useMemo(() => sortObjectEvents(detail?.eventList || []), [detail?.eventList]);
  const eventsByFileName = useMemo(() => {
    const map = new Map();
    for (const event of sortedEventList) map.set(event.fileName, event);
    return map;
  }, [sortedEventList]);
  const openFileNames = useMemo(() => flattenLayout(splitLayout), [splitLayout]);
  const openFileNameSet = useMemo(() => new Set(openFileNames), [openFileNames]);
  const openFileNamesKey = openFileNames.join("\0");
  const activeEvent = activeEventFileName ? eventsByFileName.get(activeEventFileName) || null : null;
  const activeBuffer = activeEventFileName ? eventBuffers[activeEventFileName] || null : null;
  const bufferedFiles = useMemo(() => Object.keys(eventBuffers), [eventBuffers]);
  const dirtyFileNames = useMemo(
    () => bufferedFiles.filter((fileName) => {
      const buffer = eventBuffers[fileName];
      return Boolean(buffer?.loaded && buffer.code !== buffer.originalCode);
    }),
    [bufferedFiles, eventBuffers]
  );
  const dirty = dirtyFileNames.length > 0;
  const activeDirty = Boolean(activeBuffer?.loaded && activeBuffer.code !== activeBuffer.originalCode);
  const saving = bufferedFiles.some(fileName => eventBuffers[fileName].saving);
  const hasSaveError = bufferedFiles.some(fileName => eventBuffers[fileName].saveError);
  const codeSaveStatus = saving ? "saving" : hasSaveError ? "error" : dirty ? "dirty" : "saved";

  const [blockedEvents, setBlockedEvents] = useState(new Map());
  const registerFlush = useCallback((fileName, flush, blocked) => {
    if (flush) paneFlushRefs.current.set(fileName, flush);
    else paneFlushRefs.current.delete(fileName);
    setBlockedEvents(previous => {
      if (previous.get(fileName) === (blocked || undefined)) return previous;
      const next = new Map(previous);
      if (blocked) next.set(fileName, blocked);
      else next.delete(fileName);
      return next;
    });
  }, []);

  const flushEvent = useCallback(async (fileName, mode) => {
    if (!fileName) return true;
    const flush = paneFlushRefs.current.get(fileName);
    if (!flush) return true;
    return await flush(mode);
  }, []);

  const flushAllEvents = useCallback(async (mode) => {
    for (const [fileName, flush] of Array.from(paneFlushRefs.current.entries())) {
      if (!paneFlushRefs.current.has(fileName)) continue;
      if (!await flush(mode)) return false;
    }
    return true;
  }, []);

  const abortAllEventFetches = useCallback(() => {
    for (const controller of eventFetchControllersRef.current.values()) {
      controller.abort();
    }
    eventFetchControllersRef.current.clear();
  }, []);

  useEffect(() => {
    if (!active) return;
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
    const loadModels3d = async () => {
      try {
        const [modelsRes, settingsRes] = await Promise.all([
          fetch("/local/models3d?bounds=1", { cache: "no-store", signal: controller.signal }),
          fetch("/local/models3d/settings", { cache: "no-store", signal: controller.signal }).catch(() => null)
        ]);
        if (modelsRes.ok) {
          const data = await modelsRes.json();
          if (!controller.signal.aborted) {
            const list = Array.isArray(data.models) ? data.models : [];
            setModels3d(list.map((m) => ({ ...m, version: modelVersion(m) })));
          }
        }
        if (settingsRes?.ok) {
          const s = await settingsRes.json();
          if (!controller.signal.aborted && (s?.upAxis === "+Z" || s?.upAxis === "-Y")) {
            setModels3dUpAxis(s.upAxis);
          }
        }
      } catch {
        if (!controller.signal.aborted) setModels3d([]);
      }
    };
    const onModelBuilt = () => { void loadModels3d(); };
    window.addEventListener(modelBuiltEvent, onModelBuilt);
    void loadScripts();
    void loadSprites();
    void loadModels3d();
    void loadProjectSymbols("updated");
    return () => {
      window.removeEventListener(modelBuiltEvent, onModelBuilt);
      controller.abort();
    };
  }, [active, reload]);

  const agentRevision = useAgentResource("objects", selectedName, reload,
    () => dirty || saving || pendingProperties || (showVariables && variableStatus.dirty), showNotice);

  useEffect(() => abortAllEventFetches, [abortAllEventFetches]);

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
    if (portal || !props.isFocused) return;
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [portal, props.isFocused, pendingDeleteEvent, deleteBusy, dirty, activeEventFileName, selectedName]);

  useEffect(() => {
    if (!active) {
      setDraggingEvent(null);
      setFloatingCodeDrag(null);
    }
  }, [active]);

  useEffect(() => {
    setEventMenu(null);
    setChangeFrom(null);
    setAddEventModalOpen(false);
    setPendingDeleteEvent(null);
  }, [selectedName, active]);

  useEffect(() => {
    if (!selectedName) {
      abortAllEventFetches();
      lastSelectedNameRef.current = "";
      initializedObjectRef.current = "";
      setDetailLoading(false);
      setDetail(null);
      setSplitLayout(createEmptyLayout());
      setActiveEventFileName(null);
      setEventBuffers({});
      setDraggingEvent(null);
      return;
    }
    if (lastSelectedNameRef.current !== selectedName) {
      lastSelectedNameRef.current = selectedName;
      abortAllEventFetches();
      initializedObjectRef.current = "";
      const empty = createEmptyLayout();
      splitLayoutRef.current = empty;
      activeEventFileNameRef.current = null;
      eventBuffersRef.current = {};
      setSplitLayout(empty);
      setActiveEventFileName(null);
      setEventBuffers({});
      setDraggingEvent(null);
      lastFetchedAgentRevisionRef.current = agentRevision;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    fetch(`/local/objects/${encodeURIComponent(selectedName)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "오브젝트 정보를 불러오지 못했습니다.");
        if (controller.signal.aborted) return;
        const sortedEvents = sortObjectEvents(data.eventList || []);
        const nextDetail = { ...data, eventList: sortedEvents };
        savedProperties.current = propertyValues(nextDetail);
        setDetail(nextDetail);

        const validFileNames = new Set(sortedEvents.map((event) => event.fileName));
        if (initializedObjectRef.current !== data.name) {
          initializedObjectRef.current = data.name;
          if (!showVariablesRef.current) {
            const defaultEvent = pickDefaultObjectEvent(sortedEvents);
            if (defaultEvent) {
              setSplitLayout(createSinglePaneLayout(defaultEvent.fileName));
              setActiveEventFileName(defaultEvent.fileName);
            } else {
              setSplitLayout(createEmptyLayout());
              setActiveEventFileName(null);
            }
          }
        } else {
          const pruned = pruneLayoutToEvents(splitLayoutRef.current, validFileNames);
          setSplitLayout(pruned);
          const remaining = flattenLayout(pruned);
          setActiveEventFileName((current) => {
            if (current && validFileNames.has(current) && remaining.includes(current)) return current;
            return remaining[0] ?? null;
          });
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
  }, [selectedName, agentRevision, abortAllEventFetches, showNotice]);

  const fetchEventCode = useCallback((objectName, fileName, { force = false } = {}) => {
    if (!objectName || !fileName) return;
    const override = eventCodeOverrideRef.current;
    if (override?.objectName === objectName && override?.fileName === fileName) {
      setEventBuffers((current) => ({
        ...current,
        [fileName]: {
          code: override.code,
          originalCode: override.code,
          loading: false,
          saving: false,
          loaded: true
        }
      }));
      eventCodeOverrideRef.current = null;
      return;
    }

    const existing = eventBuffersRef.current[fileName];
    if (!force && existing && (existing.loaded || existing.loading)) return;

    const requestKey = `${objectName}:${fileName}`;
    eventFetchControllersRef.current.get(requestKey)?.abort();
    const controller = new AbortController();
    eventFetchControllersRef.current.set(requestKey, controller);

    setEventBuffers((current) => ({
      ...current,
      [fileName]: {
        code: current[fileName]?.code ?? "",
        originalCode: current[fileName]?.originalCode ?? "",
        loading: true,
        saving: Boolean(current[fileName]?.saving),
        loaded: Boolean(current[fileName]?.loaded)
      }
    }));

    fetch(
      `/local/objects/${encodeURIComponent(objectName)}/event?fileName=${encodeURIComponent(fileName)}`,
      { cache: "no-store", signal: controller.signal }
    )
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "이벤트 코드를 불러오지 못했습니다.");
        if (controller.signal.aborted || selectedNameRef.current !== objectName) return;
        const nextCode = data.code || "";
        setEventBuffers((current) => {
          const existingBuf = current[fileName];
          if (existingBuf?.loaded && existingBuf.code !== existingBuf.originalCode) {
            return { ...current, [fileName]: { ...existingBuf, loading: false } };
          }
          return {
            ...current,
            [fileName]: {
              code: nextCode,
              originalCode: nextCode,
              loading: false,
              saving: false,
              loaded: true
            }
          };
        });
      })
      .catch((error) => {
        if (controller.signal.aborted || selectedNameRef.current !== objectName) return;
        setEventBuffers((current) => ({
          ...current,
          [fileName]: {
            code: current[fileName]?.code ?? "",
            originalCode: current[fileName]?.originalCode ?? "",
            loading: false,
            saving: false,
            loaded: Boolean(current[fileName]?.loaded),
            error: error.message
          }
        }));
        showNotice(error.message);
      })
      .finally(() => {
        if (eventFetchControllersRef.current.get(requestKey) === controller) {
          eventFetchControllersRef.current.delete(requestKey);
        }
      });
  }, [showNotice]);

  useEffect(() => subscribeFloatingCodeSaved(({ target }) => {
    if (target.kind !== "object-event") return;
    if (target.objectName !== selectedNameRef.current) return;
    const buffer = eventBuffersRef.current[target.fileName];
    if (!buffer) return;
    const isDirty = Boolean(buffer.loaded && buffer.code !== buffer.originalCode);
    if (!isDirty) fetchEventCode(target.objectName, target.fileName, { force: true });
  }), [fetchEventCode]);

  useEffect(() => {
    if (!selectedName || !openFileNamesKey) return;
    const revisionChanged = agentRevision !== lastFetchedAgentRevisionRef.current;
    if (revisionChanged) lastFetchedAgentRevisionRef.current = agentRevision;
    const files = openFileNamesKey.split("\0").filter(Boolean);
    for (const fileName of files) {
      const buffer = eventBuffersRef.current[fileName];
      const isDirty = Boolean(buffer?.loaded && buffer.code !== buffer.originalCode);
      if (revisionChanged && !isDirty) {
        fetchEventCode(selectedName, fileName, { force: true });
      } else if (!buffer || (!buffer.loaded && !buffer.loading && !buffer.error)) {
        fetchEventCode(selectedName, fileName);
      }
    }
  }, [selectedName, openFileNamesKey, agentRevision, fetchEventCode]);

  const handleEventCodeChange = useCallback((fileName, nextCode) => {
    setEventBuffers((current) => {
      const existing = current[fileName];
      if (!existing || existing.code === nextCode) return current;
      return {
        ...current,
        [fileName]: {
          ...existing,
          code: nextCode,
          saveError: ""
        }
      };
    });
  }, []);

  const saveEventFile = useCallback(async (fileName, silent = false) => {
    const objectName = selectedNameRef.current;
    const buffer = eventBuffersRef.current[fileName];
    if (!objectName || !fileName || !buffer || !buffer.loaded || buffer.loading) return true;
    const snapshotCode = buffer.code;
    setEventBuffers((current) => {
      const existing = current[fileName];
      if (!existing) return current;
      return { ...current, [fileName]: { ...existing, saving: true, saveError: "" } };
    });
    try {
      await explorerRequest(`/local/objects/${encodeURIComponent(objectName)}/event/save`, {
        fileName,
        expected: buffer.originalCode,
        code: snapshotCode
      });
      if (selectedNameRef.current === objectName) {
        setEventBuffers((current) => {
          const existing = current[fileName];
          if (!existing) return current;
          return {
            ...current,
            [fileName]: {
              ...existing,
              originalCode: snapshotCode,
              saving: false,
              saveError: ""
            }
          };
        });
      }
      setLintRefreshKey((current) => current + 1);
      void loadProjectSymbols("updated");
      const meta = eventsByFileName.get(fileName);
      if (meta) {
        publishFloatingCodeSaved({
          kind: "object-event",
          objectName,
          fileName: meta.fileName,
          label: meta.label,
          eventType: meta.eventType,
          eventNum: meta.eventNum,
          collisionObjectName: meta.collisionObjectName || null
        }, "docked");
      }
      if (!silent) {
        const label = meta?.label || fileName;
        showNotice(`"${label}" 이벤트를 저장했습니다.`);
      }
      return true;
    } catch (error) {
      if (selectedNameRef.current === objectName) {
        setEventBuffers((current) => {
          const existing = current[fileName];
          if (!existing) return current;
          return { ...current, [fileName]: { ...existing, saving: false, saveError: error.message || "저장 실패" } };
        });
      }
      if (!silent) showNotice(error.message);
      throw error;
    }
  }, [eventsByFileName, showNotice]);

  useEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.button === document.activeElement && activeEventFileName === focusRequest.fileName) {
      if (!activeBuffer || activeBuffer.loading) return;
      const panes = editorArea.current?.querySelectorAll("[data-event-pane-file]") ?? [];
      const target = Array.from(panes).find(node => node.dataset.eventPaneFile === activeEventFileName);
      target?.querySelector(".cm-content")?.focus({ preventScroll: true });
    }
    setFocusRequest(null);
  }, [focusRequest, activeEventFileName, activeBuffer]);

  const switchEvent = async (event, button) => {
    if (!event?.fileName) return;
    // Changing the displayed file stays within this object's draft session.
    // Only a separate variables form needs to commit before it unmounts.
    if (showVariables && variablesFlushRef.current && !await variablesFlushRef.current()) return;
    if (selectedNameRef.current !== selectedName) return;
    const target = activeEventFileNameRef.current;
    setShowVariables(false);
    setSplitLayout(layout => showEventInPane(layout, target, event.fileName));
    setActiveEventFileName(event.fileName);
    if (button) setFocusRequest({ button, fileName: event.fileName });
    fetchEventCode(selectedNameRef.current, event.fileName);
    return true;
  };

  const closePane = async (fileName) => {
    if (!await flushEvent(fileName)) return;
    const nextLayout = removePane(splitLayoutRef.current, fileName);
    setSplitLayout(nextLayout);
    if (activeEventFileNameRef.current === fileName) {
      setActiveEventFileName(flattenLayout(nextLayout)[0] ?? null);
    }
  };

  const handleDropEventOnLayout = async (fileName, nextLayout) => {
    if (showVariables && !await flushObject()) return;
    setShowVariables(false);
    setSplitLayout(nextLayout);
    setActiveEventFileName(fileName);
    fetchEventCode(selectedNameRef.current, fileName);
  };

  const startEventDrag = (event, dragEvent, source) => {
    if (!selectedNameRef.current || !event?.fileName) return;
    const objectName = selectedNameRef.current;
    const payload = {
      objectName,
      fileName: event.fileName,
      label: event.label,
      eventType: event.eventType,
      source
    };
    try {
      dragEvent.dataTransfer.setData("application/x-gma-object-event", JSON.stringify(payload));
      dragEvent.dataTransfer.effectAllowed = source === "pane" ? "move" : "copyMove";
    } catch {}
    setDraggingEvent(payload);
    setFloatingCodeDrag({
      target: {
        kind: "object-event",
        objectName,
        fileName: event.fileName,
        label: event.label,
        eventType: event.eventType,
        eventNum: event.eventNum,
        collisionObjectName: event.collisionObjectName || null
      },
      source: source === "pane" ? "object-pane" : "event-list",
      title: `${objectName} / ${event.label}`,
      subtitle: event.fileName,
      onDroppedOutside: () => {
        setDraggingEvent(null);
        if (source === "pane" && flattenLayout(splitLayoutRef.current).length > 1) {
          void closePane(event.fileName);
        }
      }
    });
  };

  const endEventDrag = () => {
    setDraggingEvent(null);
    setFloatingCodeDrag(null);
  };

  const floatEvent = async (fileName) => {
    const objectName = selectedNameRef.current;
    const meta = eventsByFileName.get(fileName);
    if (!objectName || !meta) return;
    if (!await flushEvent(fileName)) return;
    openFloatingCodeWindow({
      kind: "object-event",
      objectName,
      fileName: meta.fileName,
      label: meta.label,
      eventType: meta.eventType,
      eventNum: meta.eventNum,
      collisionObjectName: meta.collisionObjectName || null
    });
  };

  const openVariables = async () => {
    if (showVariables) return;
    if (!await flushObject()) return false;
    setShowVariables(true);
  };

  const changeInspectorWidth = (width) => {
    setInspectorWidth(width);
    try { localStorage.setItem("gm_object_inspector_width", String(width)); } catch {}
  };

  const changeAiPanelWidth = (width) => {
    setAiPanelWidth(width);
    try { localStorage.setItem("gm_object_ai_panel_width", String(width)); } catch {}
  };

  const saveProperty = patch => {
    if (!selectedName || detail?.name !== selectedName) return;
    setDetail(current => current && patchDetailValues(patch, current));
    setPendingProperties(current => ({ ...current, ...patch }));
  };

  const { flush: flushPendingProperties, status: propertyStatus } = useAutoSaveResource({
    active, resourceKey: selectedName, revision: pendingProperties, isDirty: Boolean(pendingProperties),
    onError: showNotice,
    save: async () => {
      const targetName = selectedName;
      const patch = pendingProperties;
      if (!targetName || !patch) return true;
      const expectedProperties = Object.fromEntries(Object.keys(patch).map(key => [key, savedProperties.current[key]]));
      const result = await explorerRequest(`/local/objects/${encodeURIComponent(targetName)}/properties`,
        { ...patch, expectedProperties, studioRevision: detail?.studioRevision });
      Object.assign(savedProperties.current, patch);
      publish({ patch, item: result.object });
      setPendingProperties(current => current === patch ? null : current);
      if (Object.hasOwn(patch, "spriteName")) {
        setItems(current => current.map(item => item.name === targetName
          ? { ...item, spriteName: patch.spriteName || null } : item));
      }
      void loadProjectSymbols(true);
    }
  });

  const { flushObject } = useStableHandlers({
    async flushObject(mode) {
      return await flushAllEvents(mode) && await flushPendingProperties()
        && (!variablesFlushRef.current || await variablesFlushRef.current());
    }
  });
  const paneDirty = dirty || Boolean(pendingProperties || (showVariables && variableStatus.dirty));
  const statuses = [codeSaveStatus, propertyStatus, showVariables && (variableStatus.saving ? "saving" : variableStatus.error ? "error" : null)];
  const status = statuses.includes("saving") ? "saving" : statuses.includes("error") ? "error" : paneDirty ? "dirty" : "saved";
  usePaneSave(props, paneDirty, status, flushObject);
  usePaneTarget(props, detail?.name === selectedName && !detailLoading, showVariables ? null : activeEventFileName, target => {
    const normalize = text => String(text).replace(/\.gml$/i, "").toLowerCase();
    const match = sortedEventList.find(event => [event.fileName, event.label].some(value => normalize(value) === normalize(target)));
    if (match) void switchEvent(match);
    else showNotice("이벤트를 찾을 수 없습니다. " + target);
  });

  const publish = usePaneUpdates("object", selectedName, (name, { item, patch, eventList, refresh }) => {
    setItems(list => list.map(entry => entry.name !== name ? entry
      : item ? { ...entry, ...item } : { ...entry, eventCount: eventList.length }));
    if (name !== selectedName) return;
    if (patch) {
      const clean = Object.fromEntries(Object.entries(patch).filter(([key]) => !Object.hasOwn(pendingProperties ?? {}, key)));
      Object.assign(savedProperties.current, clean);
      setDetail(current => current && patchDetailValues(clean, current));
    }
    if (eventList && !dirty && !saving) {
      const sorted = sortObjectEvents(eventList);
      const layout = pruneLayoutToEvents(splitLayoutRef.current, new Set(sorted.map(event => event.fileName)));
      const remaining = flattenLayout(layout);
      if (refresh) {
        for (const fileName of remaining) fetchEventCode(name, fileName, { force: true });
      }
      setEventBuffers(current => Object.fromEntries(sorted
        .filter(event => current[event.fileName] && (!refresh || remaining.includes(event.fileName)))
        .map(event => [event.fileName, current[event.fileName]])));
      setDetail(current => current && { ...current, eventList: sorted });
      setSplitLayout(layout);
      if (!remaining.includes(activeEventFileName)) setActiveEventFileName(remaining[0] ?? null);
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

  const model3dPickerItems = useMemo(
    () => models3d.filter((m) => m.build).map((m) => ({ name: m.name, model: m })),
    [models3d]
  );

  const selectedModel3d = useMemo(
    () => (detail?.modelName ? models3d.find((m) => m.name === detail.modelName) || null : null),
    [detail?.modelName, models3d]
  );

  const convertTo3dObject = async () => {
    if (!selectedName || converting3d) return;
    if (!(await flushAllEvents())) return;
    setConverting3d(true);
    try {
      const data = await explorerRequest(`/local/objects/${encodeURIComponent(selectedName)}/convert-3d`, {});
      const sortedEvents = sortObjectEvents(data.eventList || []);
      setDetail((current) => current && current.name === selectedName ? {
        ...current,
        is3dProp: data.is3dProp,
        modelName: data.modelName || "",
        model3dDefaults: data.model3dDefaults || null,
        variableCount: data.variableCount ?? current.variableCount,
        eventList: sortedEvents
      } : current);
      setVariableCount(data.variableCount ?? null);
      if (data.object) {
        setItems((current) => current.map((item) => item.name === selectedName ? data.object : item));
      }
      if (Array.isArray(data.updatedEvents)) {
        setEventBuffers((current) => {
          const next = { ...current };
          for (const ev of data.updatedEvents) {
            if (next[ev.fileName]) {
              next[ev.fileName] = {
                code: ev.code,
                originalCode: ev.code,
                loading: false,
                saving: false,
                loaded: true
              };
            }
          }
          return next;
        });
      }
      if (showVariablesRef.current) {
        setShowVariables(false);
        window.requestAnimationFrame(() => setShowVariables(true));
      }
      setLintRefreshKey((current) => current + 1);
      window.dispatchEvent(new CustomEvent("gma-objects-3d-changed", { detail: { name: selectedName } }));
      showNotice(data.runtimeInstalled
        ? "3D 런타임을 설치하고 3D 오브젝트로 전환했습니다."
        : "3D 오브젝트로 전환했습니다.");
    } catch (error) {
      showNotice(error.message || "3D 오브젝트 전환에 실패했습니다.");
    } finally {
      setConverting3d(false);
    }
  };

  const saveObjectModel3d = async (patch) => {
    if (!selectedName || saving3d) return;
    setSaving3d(true);
    try {
      const response = await fetch(`/local/objects/${encodeURIComponent(selectedName)}/model3d`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "3D 모델 등록에 실패했습니다.");
      setDetail((current) => current && current.name === selectedName ? {
        ...current,
        is3dProp: data.is3dProp,
        modelName: data.modelName || "",
        model3dDefaults: data.model3dDefaults || null,
        variableCount: data.variableCount ?? current.variableCount
      } : current);
      if (data.object) {
        setItems((current) => current.map((item) => item.name === selectedName ? data.object : item));
      }
      window.dispatchEvent(new CustomEvent("gma-objects-3d-changed", { detail: { name: selectedName } }));
    } catch (error) {
      showNotice(error.message || "3D 모델 등록에 실패했습니다.");
    } finally {
      setSaving3d(false);
    }
  };

  const reloadDetail = async (name = selectedName, preferredFileName = null) => {
    if (!name || selectedNameRef.current !== name) return null;
    const response = await fetch(`/local/objects/${encodeURIComponent(name)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "오브젝트 정보를 불러오지 못했습니다.");
    if (selectedNameRef.current !== name) return null;
    const sortedEvents = sortObjectEvents(data.eventList || []);
    if (!pendingProperties) savedProperties.current = propertyValues(data);
    setDetail(pendingProperties ? patchDetailValues(pendingProperties, { ...data, eventList: sortedEvents }) : { ...data, eventList: sortedEvents });
    if (preferredFileName) {
      const matchedEvent = sortedEvents.find((event) => event.fileName === preferredFileName);
      if (matchedEvent) {
        if (!findPanePosition(splitLayoutRef.current, preferredFileName)) {
          const currentLayout = splitLayoutRef.current;
          if (currentLayout.rows.length === 0) {
            setSplitLayout(createSinglePaneLayout(preferredFileName));
          } else {
            const target = activeEventFileNameRef.current ?? flattenLayout(currentLayout)[0];
            setSplitLayout(replacePane(currentLayout, target, preferredFileName));
          }
        }
        setActiveEventFileName(preferredFileName);
      }
    }
    return data;
  };

  const syncAppliedObjectChanges = (data, appliedChanges) => {
    if (!selectedNameRef.current) return;
    const name = selectedNameRef.current;
    setLintRefreshKey((current) => current + 1);
    const nextEventList = Array.isArray(data.eventList) ? sortObjectEvents(data.eventList) : null;
    if (nextEventList) {
      publish({ eventList: nextEventList, refresh: true });
      setDetail((current) => current ? { ...current, eventList: nextEventList } : current);
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: nextEventList.length }
          : item
      ));
    }

    const deletedFiles = new Set();
    const updatedBuffers = {};
    for (const change of appliedChanges) {
      if (change.action === "delete") {
        deletedFiles.add(change.fileName);
      } else if (change.action === "update" || change.action === "create") {
        updatedBuffers[change.fileName] = {
          code: change.code,
          originalCode: change.code,
          loading: false,
          saving: false,
          loaded: true
        };
      }
    }

    if (Object.keys(updatedBuffers).length > 0 || deletedFiles.size > 0) {
      setEventBuffers((current) => {
        const next = { ...current };
        for (const fileName of deletedFiles) delete next[fileName];
        for (const [fileName, buffer] of Object.entries(updatedBuffers)) {
          if (fileName in next || findPanePosition(splitLayoutRef.current, fileName)) next[fileName] = buffer;
        }
        return next;
      });
    }

    if (deletedFiles.size > 0) {
      let nextLayout = splitLayoutRef.current;
      for (const fileName of deletedFiles) nextLayout = removePane(nextLayout, fileName);
      setSplitLayout(nextLayout);
      if (deletedFiles.has(activeEventFileNameRef.current)) {
        setActiveEventFileName(flattenLayout(nextLayout)[0] ?? null);
      }
    } else if (flattenLayout(splitLayoutRef.current).length === 0 && !showVariablesRef.current) {
      const created = appliedChanges.find((change) => change.action === "create");
      if (created) {
        eventCodeOverrideRef.current = { objectName: name, fileName: created.fileName, code: created.code };
        setEventBuffers((current) => ({
          ...current,
          [created.fileName]: {
            code: created.code,
            originalCode: created.code,
            loading: false,
            saving: false,
            loaded: true
          }
        }));
        setSplitLayout(createSinglePaneLayout(created.fileName));
        setActiveEventFileName(created.fileName);
      }
    }
    void loadProjectSymbols(true);
  };

  const syncRolledBackObjectChanges = async (data) => {
    const name = selectedNameRef.current;
    if (!name) return;
    setLintRefreshKey((current) => current + 1);
    if (Array.isArray(data.eventList)) {
      const sorted = sortObjectEvents(data.eventList);
      publish({ eventList: sorted, refresh: true });
      setDetail((current) => current ? { ...current, eventList: sorted } : current);
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: sorted.length }
          : item
      ));
      const validFileNames = new Set(sorted.map((event) => event.fileName));
      const pruned = pruneLayoutToEvents(splitLayoutRef.current, validFileNames);
      setSplitLayout(pruned);
      const remaining = flattenLayout(pruned);
      if (!remaining.includes(activeEventFileNameRef.current)) {
        setActiveEventFileName(remaining[0] ?? null);
      }
      await reloadDetail(name);
      for (const fileName of remaining) {
        fetchEventCode(name, fileName, { force: true });
      }
      return;
    }
    await reloadDetail(name);
    for (const fileName of flattenLayout(splitLayoutRef.current)) {
      fetchEventCode(name, fileName, { force: true });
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
    if (!await flushObject()) return;
    const previousLayout = splitLayoutRef.current;
    const previousActive = activeEventFileNameRef.current;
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
    eventCodeOverrideRef.current = { objectName: name, fileName: optimisticEvent.fileName, code: optimisticCode };
    setEventBuffers((current) => ({
      ...current,
      [optimisticEvent.fileName]: {
        code: optimisticCode,
        originalCode: optimisticCode,
        loading: false,
        saving: false,
        loaded: true
      }
    }));
    if (findPanePosition(previousLayout, optimisticEvent.fileName)) {
      setActiveEventFileName(optimisticEvent.fileName);
    } else if (previousLayout.rows.length === 0) {
      setSplitLayout(createSinglePaneLayout(optimisticEvent.fileName));
      setActiveEventFileName(optimisticEvent.fileName);
    } else {
      const target = previousActive ?? flattenLayout(previousLayout)[0];
      setSplitLayout(replacePane(previousLayout, target, optimisticEvent.fileName));
      setActiveEventFileName(optimisticEvent.fileName);
    }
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
      publish({ eventList: confirmedEventList });
      setDetail((current) => current ? { ...current, eventList: confirmedEventList } : current);
      setItems((current) => current.map((item) =>
        item.name === name
          ? { ...item, eventCount: confirmedEventList.length }
          : item
      ));
      if (typeof data.code === "string") {
        setEventBuffers((current) => {
          const existing = current[confirmedEvent.fileName];
          if (existing && existing.code !== optimisticCode) return current;
          return {
            ...current,
            [confirmedEvent.fileName]: {
              code: data.code,
              originalCode: data.code,
              loading: false,
              saving: false,
              loaded: true
            }
          };
        });
        eventCodeOverrideRef.current = { objectName: name, fileName: confirmedEvent.fileName, code: data.code };
      } else {
        eventCodeOverrideRef.current = null;
      }
      setActiveEventFileName(confirmedEvent.fileName);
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
        setEventBuffers((current) => {
          const next = { ...current };
          delete next[optimisticEvent.fileName];
          return next;
        });
        setSplitLayout(previousLayout);
        setActiveEventFileName(previousActive);
      }
      eventCodeOverrideRef.current = null;
      showNotice(error.message);
    }
  };

  const changeEvent = async (eventType, eventNum, collisionObjectName) => {
    const name = selectedName;
    const fileName = changeFrom.fileName;
    if (!await flushEvent(fileName)) {
      showNotice(changeFrom.label + " 코드를 먼저 저장해 주세요.");
      return;
    }
    if (selectedNameRef.current !== name) return;
    try {
      const buffer = eventBuffersRef.current[fileName];
      const data = await explorerRequest(`/local/objects/${encodeURIComponent(name)}/event/change`, {
        fileName, eventType, eventNum, collisionObjectName, expected: buffer?.loaded ? buffer.code : undefined
      });
      if (selectedNameRef.current !== name) return;
      const next = data.event;
      eventFetchControllersRef.current.get(name + ":" + fileName)?.abort();
      eventCodeOverrideRef.current = null;
      setEventBuffers(current => {
        const buffers = { ...current };
        delete buffers[fileName];
        return buffers;
      });
      const eventList = sortObjectEvents(data.eventList);
      setDetail(current => current && { ...current, eventList });
      publish({ eventList });
      const layout = splitLayoutRef.current;
      const target = findPanePosition(layout, fileName) ? fileName : activeEventFileNameRef.current;
      setSplitLayout(showEventInPane(layout, target, next.fileName));
      setShowVariables(false);
      setActiveEventFileName(next.fileName);
      fetchEventCode(name, next.fileName, { force: true });
      setLintRefreshKey(current => current + 1);
      void loadProjectSymbols(true);
      showNotice(`${changeFrom.label} → ${next.label} 이벤트로 변경했습니다.`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const deleteEvent = async (event) => {
    if (!await flushEvent(event.fileName)) return;
    const name = selectedName;
    setDeleteBusy(true);
    try {
      const data = await explorerRequest(`/local/objects/${encodeURIComponent(name)}/event/delete`, {
        eventType: event.eventType,
        eventNum: event.eventNum,
        collisionObjectName: event.collisionObjectName
      });
      const nextLayout = removePane(splitLayoutRef.current, event.fileName);
      setSplitLayout(nextLayout);
      if (activeEventFileNameRef.current === event.fileName) {
        setActiveEventFileName(flattenLayout(nextLayout)[0] ?? null);
      }
      setEventBuffers((current) => {
        const next = { ...current };
        delete next[event.fileName];
        return next;
      });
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
        publish({ eventList: data.eventList });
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

  const completionObjects = useMemo(
    () => items.map((item) => ({ name: item.name, detail: "object" })),
    [items]
  );
  const completionSprites = useMemo(
    () => sprites.map((sprite) => ({ name: sprite.name, detail: "sprite" })),
    [sprites]
  );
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
    <>
        {detail?.name === selectedName && bufferedFiles.map(fileName => {
          const buffer = eventBuffers[fileName];
          if (!buffer.saving && (!buffer.loaded || buffer.code === buffer.originalCode)) return null;
          return <ObjectEventSave key={selectedName + ":" + fileName}
            active={active} objectName={selectedName} fileName={fileName} buffer={buffer}
            autoSaveEnabled={codeEditorSettings.autoSave} autoSaveIntervalSec={codeEditorSettings.autoSaveIntervalSec}
            onSave={saveEventFile} onError={showNotice} registerFlush={registerFlush} />;
        })}
        {selected ? (
          <CompoundPane pane={props} onSave={() => flushObject("manual")}>
            <section
              className="pane-inspector object-inspector shrink-0 overflow-y-auto overscroll-contain border-l border-[#141414] bg-[#232323]"
              style={{ width: inspectorWidth }}
            >
              <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-[#141414] bg-[#292929] px-3 py-2">
                <div className="min-w-0">
                  <h2 className="truncate text-[13px] font-bold text-[#EFEFEF]" title={selected.name}>{selected.name}</h2>
                  <p className="truncate text-[10px] text-[#9E9E9E]">{detail?.folderPath || selected.folderPath || "(루트)"}</p>
                </div>
                <OpenPaneButton pane={props} type="object" subTarget={activeEventFileName} flush={flushObject}/>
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

                  {detail.name !== "obj_gma_3d_camera" && (
                    <section className="mb-4 border-t border-[#383838] pt-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#9E9E9E]">3D Model</h3>
                        {detail.is3dProp && (
                          <span className="rounded-[2px] border border-[#3E6A55] bg-[#213A2F] px-1.5 py-0.5 text-[9px] font-semibold text-[#95E4B8]">
                            3D 오브젝트
                          </span>
                        )}
                      </div>
                      {!detail.is3dProp ? (
                        <div className="space-y-2 rounded-[4px] border border-[#3B4A42] bg-[#1F2723] p-2.5">
                          <p className="text-[10px] leading-relaxed text-[#B7C7BE]">
                            <code>obj_gma_3d_prop</code> 템플릿(3D 속성 + Create/Draw 코드)을 기존 코드에 추가해 3D 모델을 등록하고 룸 3D 뷰에서 3축 편집할 수 있습니다.
                          </p>
                          <button
                            type="button"
                            disabled={converting3d}
                            onClick={() => void convertTo3dObject()}
                            className="primary-button !h-8 !min-h-8 w-full justify-center text-[11px]"
                          >
                            {converting3d ? "3D 오브젝트로 전환 중..." : "3D 오브젝트로 전환"}
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="mb-2 grid h-[104px] place-items-center overflow-hidden rounded-[4px] border border-[#454545] bg-[#1B1B1B]">
                            {detail.modelName ? (
                              selectedModel3d?.build ? (
                                <ModelPreviewThumb
                                  name={detail.modelName}
                                  model={selectedModel3d}
                                  upAxis={models3dUpAxis}
                                  size={88}
                                />
                              ) : (
                                <div className="px-2 text-center text-[10px] text-amber-300">
                                  {detail.modelName} (미빌드)
                                </div>
                              )
                            ) : (
                              <div className="px-2 text-center text-[10px] text-[#777777]">
                                No 3D Model<br />
                                <span className="text-[9px] text-[#666666]">3D 뷰에서 w×h×32 블럭 표시</span>
                              </div>
                            )}
                          </div>
                          <label className="block">
                            <span className="field-label mb-1">3D Model</span>
                            <ResourceTreePicker
                              kind="model3d"
                              items={model3dPickerItems}
                              selectedName={detail.modelName || null}
                              defaultLabel="No 3D Model"
                              placeholder="3D 모델 검색"
                              upAxis={models3dUpAxis}
                              onChange={(name) => void saveObjectModel3d({ modelName: name || "" })}
                            />
                          </label>
                          {detail.model3dDefaults?.propertyOwners?.collider && (
                            <label className="mt-2 block">
                              <span className="field-label mb-1">Default Collider</span>
                              <select
                                className="field !h-8 w-full !px-2 !text-[11px]"
                                disabled={saving3d}
                                value={detail.model3dDefaults?.collider || "aabb"}
                                onChange={(e) => void saveObjectModel3d({ collider: e.target.value })}
                              >
                                <option value="aabb">AABB</option>
                                <option value="mesh">Mesh</option>
                                <option value="none">없음 (None)</option>
                              </select>
                            </label>
                          )}
                        </>
                      )}
                    </section>
                  )}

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
                      {sortedEventList.map((event) => {
                        const isActiveEvent = !showVariables && activeEventFileName === event.fileName;
                        const isOpenInSplit = !showVariables && openFileNameSet.has(event.fileName);
                        const isEventDirty = Boolean(
                          eventBuffers[event.fileName]?.loaded &&
                          eventBuffers[event.fileName].code !== eventBuffers[event.fileName].originalCode
                        );
                        return (
                          <div
                            key={event.fileName}
                            draggable
                            onDragStart={(dragEvent) => startEventDrag(event, dragEvent, "list")}
                            onDragEnd={endEventDrag}
                            title="클릭하여 열기 · 에디터로 끌어 분할 · 바깥으로 끌어 플로팅"
                            className={`group flex h-8 items-stretch overflow-hidden rounded-[3px] border-l-2 ${
                              isActiveEvent
                                ? "border-[#36A364] bg-[#303D36]"
                                : isOpenInSplit
                                  ? "border-[#2D6E48] bg-[#28332D]"
                                  : "border-transparent hover:bg-[#2D2D2D]"
                            }`}
                          >
                            <button
                              type="button"
                              {...eventMenuTrigger(setEventMenu, () => setPendingDeleteEvent(event), () => setChangeFrom(event))}
                              className="box-border flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left"
                              onClick={click => void switchEvent(event, click.currentTarget)}
                            >
                              <GmObjectEventIcon eventType={event.eventType} size={14} />
                              <span className="truncate text-[11px] text-[#DCDCDC]">{event.label}</span>
                              {isEventDirty && (
                                <span className="ml-auto shrink-0 text-[12px] leading-none text-[#E7C36A]" title="저장되지 않은 변경사항">
                                  *
                                </span>
                              )}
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
                        );
                      })}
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
              direction="left"
              label="오브젝트 인스펙터 너비 조절"
              onWidthChange={changeInspectorWidth}
              onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
            />

            <section ref={editorArea} className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#202020]">
              {showVariables ? (
                <ObjectVariablesPanel
                  key={selectedName}
                  objectName={selectedName}
                  sprites={sprites}
                  flushRef={variablesFlushRef} onStatusChange={setVariableStatus}
                  onCountChange={setVariableCount}
                  showNotice={showNotice}
                />
              ) : openFileNames.length > 0 ? (
                <>
                  <header className="pane-header flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
                    <div
                      className={`min-w-0 ${activeEvent ? "cursor-grab rounded-[3px] px-1 py-0.5 hover:bg-[#2C2C2C] active:cursor-grabbing" : ""}`}
                      draggable={Boolean(activeEvent)}
                      onDragStart={(dragEvent) => {
                        if (activeEvent) startEventDrag(activeEvent, dragEvent, "pane");
                      }}
                      onDragEnd={endEventDrag}
                      title={activeEvent ? "드래그하여 바깥에 놓으면 플로팅 창으로 띄웁니다" : undefined}
                    >
                      <div className="flex items-center gap-1.5">
                        {activeEvent && <GripVertical size={13} className="shrink-0 text-[#7A7A7A]" aria-hidden="true" />}
                        <h2 className="flex min-w-0 items-center gap-1 truncate text-[12px] font-bold text-[#EFEFEF]">
                          <span className="shrink-0">{selectedName}</span>
                          {activeEvent && (
                            <>
                              <span className="shrink-0 text-[#777]">/</span>
                              <GmObjectEventIcon eventType={activeEvent.eventType} size={15} />
                              <span className="truncate">{activeEvent.label} ({activeEvent.fileName})</span>
                            </>
                          )}
                        </h2>
                        {(activeDirty || dirty) && (
                          <span className="text-[13px] text-[#E7C36A]" title="저장되지 않은 변경사항">*</span>
                        )}
                        {openFileNames.length > 1 && (
                          <span
                            className="shrink-0 rounded-[3px] border border-[#3E5C4A] bg-[#24382C] px-1.5 py-0.5 text-[9px] font-semibold text-[#9FDDB6]"
                            title={`열린 분할 이벤트 창 (${openFileNames.length}/${MAX_EVENT_PANES})`}
                          >
                            {openFileNames.length}/{MAX_EVENT_PANES}
                          </span>
                        )}
                      </div>
                    </div>
                    {activeEvent && (
                      <OpenFloatingButton codeOnly className="ml-auto" title="현재 이벤트를 플로팅 창으로 띄우기"
                        onClick={() => floatEvent(activeEvent.fileName)}/>
                    )}
                    <button type="button" onClick={() => setSettingsOpen(true)} className={`secondary-button !h-8 !min-h-8 !px-2 text-[10px] ${activeEvent ? "" : "ml-auto"}`}>
                      <Settings size={13} /> 에디터 설정
                    </button>
                    <CodeSaveControl
                      autoSave={codeEditorSettings.autoSave}
                      autoSaveIntervalSec={codeEditorSettings.autoSaveIntervalSec}
                      dirty={paneDirty}
                      saving={status === "saving"}
                      status={status}
                      blocked={dirtyFileNames.map(name => blockedEvents.get(name)).filter(Boolean).join("\n")}
                      saveLabel={dirtyFileNames.length > 1 ? `전체 저장 (${dirtyFileNames.length})` : "저장 (Ctrl+S)"}
                      onSave={() => { void flushObject("manual"); }}
                    />
                    <button
                      type="button"
                      onClick={() => setAiPanelOpen((open) => !open)}
                      aria-pressed={aiPanelOpen}
                      className={`h-8 shrink-0 rounded-[3px] border px-2.5 text-[10px] ${aiPanelOpen ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"}`}
                    >
                      <WandSparkles size={12} className="mr-1 inline" /> AI 어시스턴트
                    </button>
                  </header>
                  <div className="pane-code relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
                    <div className="flex min-h-0 min-w-0 flex-1" style={{ minWidth: aiPanelOpen ? 400 : undefined }}>
                      <ObjectEventSplitWorkspace
                        objectName={selectedName}
                        eventsByFileName={eventsByFileName}
                        layout={splitLayout}
                        buffers={eventBuffers}
                        activeEventFileName={activeEventFileName}
                        draggingEvent={draggingEvent}
                        autoSaveEnabled={codeEditorSettings.autoSave}
                        lintRefreshKey={lintRefreshKey}
                        objects={completionObjects}
                        sprites={completionSprites}
                        onActivatePane={setActiveEventFileName}
                        onChangeCode={handleEventCodeChange}
                        onSaveEvent={flushEvent}
                        onFloatPane={(fileName) => { void floatEvent(fileName); }}
                        onClosePane={(fileName) => { void closePane(fileName); }}
                        onLayoutChange={setSplitLayout}
                        onDropEvent={handleDropEventOnLayout}
                        onStartPaneDrag={(event, dragEvent) => startEventDrag(event, dragEvent, "pane")}
                        onEndEventDrag={endEventDrag}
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
                        activeEvent={activeEvent}
                        width={aiPanelWidth}
                        projectAssets={{
                          scripts,
                          objects: items.map((item) => item.name),
                          sprites: sprites.map((sprite) => sprite.name),
                          sounds: []
                        }}
                        beforeApply={flushObject}
                        onApplied={syncAppliedObjectChanges}
                        onRolledBack={(data) => void syncRolledBackObjectChanges(data)}
                        showNotice={showNotice}
                      />
                    )}
                  </div>
                </>
              ) : (
                <div
                  data-code-drop-zone="object-split"
                  className="grid h-full place-items-center p-8 text-center"
                  onDragOver={(dragEvent) => {
                    if (!draggingEvent || draggingEvent.objectName !== selectedName) return;
                    dragEvent.preventDefault();
                    dragEvent.dataTransfer.dropEffect = "copy";
                  }}
                  onDrop={(dragEvent) => {
                    if (!draggingEvent || draggingEvent.objectName !== selectedName) return;
                    dragEvent.preventDefault();
                    const fileName = draggingEvent.fileName;
                    endEventDrag();
                    handleDropEventOnLayout(fileName, createSinglePaneLayout(fileName));
                  }}
                >
                  <div className="max-w-[460px] text-[12px] leading-6 text-[#9E9E9E]">
                    중앙 인스펙터에서 편집할 이벤트를 선택하거나 끌어다 놓으세요. 새 이벤트는 `+ 이벤트 추가`로 만들 수 있습니다.
                  </div>
                </div>
              )}
            </section>
          </CompoundPane>
        ) : (
          <div className="grid h-full place-items-center p-8 text-center">
            <div className="max-w-[420px] text-[12px] leading-6 text-[#9E9E9E]">
              탐색기에서 오브젝트를 선택하세요.
            </div>
          </div>
        )}
      {active && pendingDeleteEvent && createPortal(
        <div onKeyDown={event => { if (event.key === "Escape" && !deleteBusy) setPendingDeleteEvent(null); }}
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
        portal?.current ?? document.body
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
      {active && eventMenu && <ObjectEventMenu menu={eventMenu} setMenu={setEventMenu}/>}
      {active && (addEventModalOpen || changeFrom) && detail && (
        <ObjectEventPicker
          changeFrom={changeFrom?.label}
          objectName={selectedName}
          objectItems={items}
          folders={folders}
          hasEvent={fileName => eventsByFileName.has(fileName)}
          onClose={() => { setAddEventModalOpen(false); setChangeFrom(null); }}
          onSelect={changeFrom ? changeEvent : addEvent}
        />
      )}
    </>
  );
}
