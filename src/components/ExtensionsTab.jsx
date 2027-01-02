import { useAgentResource } from "../utils/agentChanges";
import { resourceItems } from "../utils/resourceItems";
import { DeferredInput } from "./DeferredInput";
import CodeTextarea from "./CodeTextarea";
import { useAutoSaveResource, beforeChange, flushWorkspace } from "../utils/useAutoSaveResource";
import { checkExtensionAutoSave } from "../utils/extensionAutoSave";
import { useCallback, useEffect, useRef, useState } from "react";
import { Braces, Copy, FileCode2, FolderCode, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import OpenFloatingButton from "../editor-shell/OpenFloatingButton";
import CodeSaveControl from "./CodeSaveControl";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import PanelResizeHandle from "./PanelResizeHandle";
import { GmGmlEditor } from "./GmGmlEditor";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";
import {
  openFloatingCodeWindow,
  publishFloatingCodeSaved,
  subscribeFloatingCodeSaved
} from "./floatingCode/floatingCodeStore";
import {
  ALL_EXTENSION_TARGET_MASK,
  EXTENSION_TARGETS,
  copyToTargetsToString,
  isExtensionTargetEnabled,
  normalizeCopyToTargets,
  setExtensionTargetEnabled
} from "../utils/extensionTargets";

const readExtensionFolderContents = (path) => readFolderContents("extension", path);
const clone = (value) => JSON.parse(JSON.stringify(value ?? null));

function kindLabel(kind) {
  if (Number(kind) === 1) return "DLL";
  if (Number(kind) === 2) return "GML";
  if (Number(kind) === 5) return "JS";
  return "Generic";
}

function kindBadgeClass(kind) {
  if (Number(kind) === 1) return "border-[#A66C5C] bg-[#4A302A] text-[#E9B3A5]";
  if (Number(kind) === 2) return "border-[#6A8BCE] bg-[#2E3A55] text-[#B8C9F2]";
  if (Number(kind) === 5) return "border-[#B7A75B] bg-[#49432A] text-[#E2D79A]";
  return "border-[#777777] bg-[#3A3A3A] text-[#CFCFCF]";
}

function platformEnabled(props) {
  if (!props || typeof props !== "object" || Array.isArray(props)) return false;
  if (props.enabled === false) return false;
  if (props.enabled === true) return true;
  return Object.keys(props).some((key) => key !== "enabled" && props[key] !== "" && props[key] !== null);
}

function optionTypeLabel(value) {
  if (value === 0 || value === "String") return "String";
  if (value === 1 || value === "Number") return "Number";
  if (value === 2 || value === "Boolean") return "Boolean";
  if (value === 3 || value === "FilePath") return "FilePath";
  return "String";
}

function optionTypeValue(label) {
  if (label === "Number") return 1;
  if (label === "Boolean") return 2;
  if (label === "FilePath") return 3;
  return 0;
}

function parseVersion(value) {
  const parts = String(value || "0.0.1").split(".").map((part) => part.replace(/\D/g, ""));
  return [parts[0] || "0", parts[1] || "0", parts[2] || "1"];
}

const renderItemIcon = () => <FolderCode size={16} className="shrink-0 text-[#C9B8E8]" />;
const renderItemMeta = (item) => <span className="text-[9px] text-[#777]">v{item.extensionVersion || "0.0.1"}</span>;

export default function ExtensionsTab({ active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [selectedName, setSelectedName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [draft, setDraft] = useState(null);
  const [savedSignature, setSavedSignature] = useState("");
  const [saving, setSaving] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState("");
  const [fileTab, setFileTab] = useState("properties");
  const [code, setCode] = useState("");
  const [savedCode, setSavedCode] = useState("");
  const [codeSaving, setCodeSaving] = useState(false);
  const [create, setCreate] = useState(null);
  const [creating, setCreating] = useState(false);
  const [placeholderKind, setPlaceholderKind] = useState("gml");
  const [placeholderName, setPlaceholderName] = useState("");
  const [notice, setNotice] = useState("");
  const [propertiesWidth, setPropertiesWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_extension_properties_width"));
      return Number.isFinite(saved) ? Math.min(520, Math.max(260, saved)) : 360;
    } catch {
      return 360;
    }
  });
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("gm_extension_explorer_width"));
      return Number.isFinite(saved) ? Math.min(480, Math.max(180, saved)) : 220;
    } catch {
      return 220;
    }
  });
  const [platformOpen, setPlatformOpen] = useState({ android: false, ios: false, html5: false, mac: false });
  const explorerRef = useRef(null);
  const fileInputRef = useRef(null);
  const noticeTimer = useRef(null);
  const requestRef = useRef(0);
  const savingRef = useRef(false);
  const draftRef = useRef(null);
  const selectedNameRef = useRef("");
  const codeRef = useRef("");

  draftRef.current = draft;
  selectedNameRef.current = selectedName;
  codeRef.current = code;

  const codeEditorSettings = useCodeEditorSettings();
  const dirty = Boolean(draft) && JSON.stringify(draft) !== savedSignature;
  const hasSelectedFile = Boolean(draft?.files?.some(entry => entry?.filename === selectedFileName));
  const codeDirty = Boolean(selectedFileName) && code !== savedCode;

  const showNotice = useCallback((message) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  }, []);

  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await explorerRequest("/local/extensions");
      if (request === requestRef.current) {
        setItems(resourceItems(data.items));
        setFolders(data.folders || data.Folders || []);
        setSelectedName((current) => data.items?.some((item) => item.name === current) ? current : "");
      }
    } catch (error) {
      if (request === requestRef.current) setLoadError(error.message);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) reload();
  }, [active, reload]);

  const agentRevision = useAgentResource("extensions", selectedName, reload,
    () => dirty || codeDirty || saving || codeSaving, showNotice);

  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(noticeTimer.current);
  }, []);

  useEffect(() => {
    setDraft(null);
    setSelectedFileName("");
    setCode("");
    setSavedCode("");
    if (!selectedName) {
      setDetailLoading(false);
      setDetail(null);
      setDraft(null);
      setSavedSignature("");
      setSelectedFileName("");
      return undefined;
    }
    let cancelled = false;
    setDetailLoading(true);
    fetch(`/local/extensions/${encodeURIComponent(selectedName)}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "익스텐션 정보를 불러오지 못했습니다.");
        if (!cancelled) {
          setDetail(data);
          const nextDraft = clone(data.raw);
          nextDraft.files = Array.isArray(data.files) ? data.files.map((entry) => ({ ...entry })) : [];
          setDraft(nextDraft);
          const signature = JSON.stringify(nextDraft);
          setSavedSignature(signature);
          const first = nextDraft.files?.[0];
          setSelectedFileName((current) => {
            if (current && nextDraft.files.some((entry) => entry.filename === current)) return current;
            return typeof first?.filename === "string" ? first.filename : "";
          });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setDetail(null);
          setDraft(null);
          showNotice(error.message);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => { cancelled = true; };
  }, [selectedName, showNotice, agentRevision]);

  const saveDraft = useCallback(async (silent = true) => {
    const name = selectedNameRef.current;
    const snapshot = draftRef.current;
    if (!name || !snapshot || savingRef.current) return;
    if (JSON.stringify(snapshot) === savedSignature) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await fetch(`/local/extensions/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snapshot)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "익스텐션을 저장하지 못했습니다.");
      setSavedSignature(JSON.stringify(snapshot));
      await reload();
      if (!silent) showNotice(`"${name}" 익스텐션을 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice(error.message);
      throw error;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [reload, savedSignature, showNotice]);

  const { status: metadataStatus, flush: flushMetadata } = useAutoSaveResource({ resourceKey: draft ? selectedName : "", revision: draft, active, isDirty: dirty,
    save: saveDraft, onError: showNotice });

  useEffect(() => {
    if (!selectedName || !selectedFileName) {
      setCode("");
      setSavedCode("");
      return undefined;
    }
    if (!hasSelectedFile || !/(\.gml|\.js|\.txt|\.json|\.md|\.xml|\.plist|\.ini|\.csv|\.c|\.h|\.cpp|\.hpp|\.m|\.mm|\.java|\.kt|\.cs|\.py)$/i.test(selectedFileName)) {
      setCode("");
      setSavedCode("");
      return undefined;
    }
    setCode("");
    setSavedCode("");
    let cancelled = false;
    fetch(`/local/extensions/${encodeURIComponent(selectedName)}/files/${encodeURIComponent(selectedFileName)}/content`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "파일 내용을 불러오지 못했습니다.");
        if (!cancelled) {
          setCode(data.content || "");
          setSavedCode(data.content || "");
        }
      })
      .catch((error) => {
        if (!cancelled) showNotice(error.message);
      });
    return () => { cancelled = true; };
  }, [selectedName, selectedFileName, hasSelectedFile, showNotice, agentRevision]);

  const selectedFileNameRef = useRef(selectedFileName);
  selectedFileNameRef.current = selectedFileName;
  const savedCodeRef = useRef(savedCode);
  savedCodeRef.current = savedCode;

  useEffect(() => subscribeFloatingCodeSaved(({ target, source }) => {
    if (source !== "floating" || target.kind !== "extension-file") return;
    if (target.extensionName !== selectedNameRef.current || target.fileName !== selectedFileNameRef.current) return;
    if (codeRef.current !== savedCodeRef.current) return;
    const expectedExt = target.extensionName;
    const expectedFile = target.fileName;
    fetch(`/local/extensions/${encodeURIComponent(expectedExt)}/files/${encodeURIComponent(expectedFile)}/content`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || selectedNameRef.current !== expectedExt || selectedFileNameRef.current !== expectedFile) return;
        if (codeRef.current !== savedCodeRef.current) return;
        setCode(data.content || "");
        setSavedCode(data.content || "");
      })
      .catch(() => {});
  }), []);

  const saveCode = useCallback(async (silent = true) => {
    const targetExt = selectedNameRef.current;
    const targetFile = selectedFileName;
    if (!targetExt || !targetFile || codeRef.current === savedCode) return;
    const content = codeRef.current;
    setCodeSaving(true);
    try {
      const response = await fetch(`/local/extensions/${encodeURIComponent(targetExt)}/files/${encodeURIComponent(targetFile)}/content`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "파일을 저장하지 못했습니다.");
      if (selectedNameRef.current === targetExt && selectedFileNameRef.current === targetFile) {
        setSavedCode(content);
      }
      publishFloatingCodeSaved({ kind: "extension-file", extensionName: targetExt, fileName: targetFile }, "docked");
      if (!silent) showNotice(`"${targetFile}"을(를) 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice(error.message);
      throw error;
    } finally {
      setCodeSaving(false);
    }
  }, [savedCode, selectedFileName, showNotice]);

  const { status: codeStatus, flush: flushCode, blocked } = useAutoSaveResource({
    enabled: codeEditorSettings.autoSave,
    intervalSec: codeEditorSettings.autoSaveIntervalSec,
    resourceKey: selectedFileName ? selectedName + "/" + selectedFileName : "",
    checkAutoSave: signal => checkExtensionAutoSave(`extensions/${selectedName}/${selectedFileName}`, code, signal),
    revision: code, active, isDirty: codeDirty, save: saveCode, onError: showNotice
  });

  const updateDraft = (key, value) => {
    setDraft((current) => current ? { ...current, [key]: value } : current);
  };

  const switchExtension = async (name) => {
    if (name === selectedName) return true;
    setSelectedName(name);
    return true;
  };

  const changeExplorerWidth = (width) => {
    setExplorerWidth(width);
    try { localStorage.setItem("gm_extension_explorer_width", String(width)); } catch {}
  };

  const changePropertiesWidth = (width) => {
    setPropertiesWidth(width);
    try { localStorage.setItem("gm_extension_properties_width", String(width)); } catch {}
  };

  const nameError = create ? resourceNameError(create.name, items, "익스텐션") : "";

  const createExtension = async (event) => {
    event.preventDefault();
    if (creating || !create?.name || nameError) return;
    setCreating(true);
    try {
      const data = await explorerRequest("/local/extensions", { name: create.name, folderPath: create.folderPath });
      setCreate(null);
      await reload();
      setSelectedName(data.extension.name);
      explorerRef.current?.expandFolderPath(create.folderPath);
      void loadProjectSymbols(true);
      showNotice(`"${data.extension.name}" 익스텐션을 생성했습니다.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateExtension = async (item, newName) => {
    const data = await explorerRequest("/local/extensions/duplicate", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.extension.name);
    void loadProjectSymbols(true);
    showNotice(`"${data.extension.name}" 익스텐션을 복제했습니다.`);
  };

  const renameExtension = async (item, newName) => {
    const data = await explorerRequest("/local/extensions/rename", { sourceName: item.name, newName });
    await reload();
    setSelectedName(data.extension.name);
    void loadProjectSymbols(true);
    showNotice(`"${item.name}"을(를) "${data.extension.name}"으로 이름 변경했습니다.`);
  };

  const deleteExtension = async (item) => {
    const response = await fetch(`/local/extensions/${encodeURIComponent(item.name)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "익스텐션을 삭제하지 못했습니다.");
    await reload();
    if (selectedName === item.name) setSelectedName("");
    void loadProjectSymbols(true);
    showNotice(`"${item.name}" 익스텐션을 삭제했습니다.`);
  };

  const createFolder = async (name, parentPath) => {
    const folder = await createExplorerFolder(name, parentPath);
    await reload();
    showNotice(`"${folder.name}" 폴더를 생성했습니다.`);
    return folder;
  };

  const deleteFolder = async (path, deleteContents) => {
    await deleteExplorerFolder("extension", path, deleteContents);
    await reload();
    showNotice(`"${path}" 폴더를 삭제했습니다.`);
  };

  const move = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) await reload();
    return result;
  };

  const updateVersionPart = (index, value) => {
    const clean = String(value || "").replace(/\D/g, "").slice(0, 4);
    const parts = parseVersion(draft?.extensionVersion);
    parts[index] = clean || "0";
    updateDraft("extensionVersion", parts.join("."));
  };

  const setAllTargets = (enabled) => {
    updateDraft("copyToTargets", enabled ? "-1" : "0");
  };

  const toggleTarget = (bit) => {
    const current = draft?.copyToTargets ?? "-1";
    const enabled = isExtensionTargetEnabled(current, bit);
    const next = setExtensionTargetEnabled(current, bit, !enabled);
    updateDraft("copyToTargets", normalizeCopyToTargets(next).toString());
  };

  const updatePlatformProps = (key, value) => updateDraft(key, value);

  const togglePlatform = (key) => {
    const props = draft?.[key];
    const enabled = platformEnabled(props);
    updateDraft(key, enabled ? { ...(props && typeof props === "object" ? props : {}), enabled: false }
      : { ...(props && typeof props === "object" ? props : {}), enabled: true });
  };

  const updateOption = (index, key, value) => {
    setDraft((current) => {
      if (!current) return current;
      const options = (Array.isArray(current.options) ? [...current.options] : []);
      options[index] = { ...(options[index] || {}), [key]: value };
      return { ...current, options };
    });
  };

  const addOption = () => {
    setDraft((current) => ({
      ...current,
      options: [
        ...(Array.isArray(current?.options) ? current.options : []),
        {
          "$GMExtensionOption": "",
          "%Name": "",
          defaultValue: "",
          description: "",
          displayName: "",
          exportToINI: false,
          extensionId: null,
          guid: "",
          hidden: false,
          listItems: [],
          name: `option${(current?.options?.length || 0) + 1}`,
          optType: 0,
          resourceType: "GMExtensionOption",
          resourceVersion: "2.0"
        }
      ]
    }));
  };

  const removeOption = (index) => {
    setDraft((current) => ({
      ...current,
      options: (Array.isArray(current?.options) ? current.options : []).filter((_, optionIndex) => optionIndex !== index)
    }));
  };

  const selectedFileIndex = draft?.files?.findIndex((entry) => entry.filename === selectedFileName) ?? -1;
  const selectedFile = selectedFileIndex >= 0 ? draft.files[selectedFileIndex] : null;

  const updateSelectedFile = (key, value) => {
    if (selectedFileIndex < 0) return;
    setDraft((current) => {
      const files = [...(current.files || [])];
      files[selectedFileIndex] = { ...files[selectedFileIndex], [key]: value };
      return { ...current, files };
    });
  };

  const updateFileFunction = (index, key, value) => {
    if (!selectedFile) return;
    const functions = [...(selectedFile.functions || [])];
    functions[index] = { ...functions[index], [key]: value };
    if (key === "args") {
      const args = String(value).split(",").map((entry) => entry.trim()).filter(Boolean);
      functions[index].args = args;
      functions[index].argCount = args.length;
    }
    updateSelectedFile("functions", functions);
  };

  const addFileFunction = () => {
    const functions = [...(selectedFile?.functions || [])];
    functions.push({
      "$GMExtensionFunction": "",
      "%Name": "",
      argCount: 0,
      args: [],
      externalName: "",
      help: "",
      hidden: false,
      name: "",
      returnType: 1
    });
    updateSelectedFile("functions", functions);
  };

  const removeFileFunction = (index) => {
    updateSelectedFile("functions", (selectedFile?.functions || []).filter((_, itemIndex) => itemIndex !== index));
  };

  const updateFileConstant = (index, key, value) => {
    const constants = [...(selectedFile?.constants || [])];
    constants[index] = { ...constants[index], [key]: value };
    updateSelectedFile("constants", constants);
  };

  const addFileConstant = () => {
    updateSelectedFile("constants", [
      ...(selectedFile?.constants || []),
      { "$GMExtensionConstant": "", "%Name": "", hidden: false, name: "", value: "" }
    ]);
  };

  const removeFileConstant = (index) => {
    updateSelectedFile("constants", (selectedFile?.constants || []).filter((_, itemIndex) => itemIndex !== index));
  };

  const addPlaceholder = async () => {
    if (!await beforeChange()) return;
    if (!selectedName || !placeholderName.trim()) return;
    const kindMap = { generic: 4, gml: 2, js: 5, dll: 1 };
    try {
      const data = await explorerRequest(`/local/extensions/${encodeURIComponent(selectedName)}/files`, {
        filename: placeholderName.trim(),
        kind: kindMap[placeholderKind]
      });
      await reload();
      setSelectedFileName(data.filename);
      setPlaceholderName("");
      showNotice(`"${data.filename}" 파일을 추가했습니다.`);
      setDetailLoading(true);
      const detailResponse = await fetch(`/local/extensions/${encodeURIComponent(selectedName)}`, { cache: "no-store" });
      const detailData = await detailResponse.json();
      if (selectedName !== selectedNameRef.current) return;
      setDetail(detailResponse.ok ? detailData : null);
      if (detailResponse.ok) {
        const nextDraft = clone(detailData.raw);
        nextDraft.files = detailData.files;
        setDraft(nextDraft);
        setSavedSignature(JSON.stringify(nextDraft));
      }
      setDetailLoading(false);
    } catch (error) {
      setDetailLoading(false);
      showNotice(error.message);
    }
  };

  const uploadFile = async (event) => {
    if (!await beforeChange()) return;
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selectedName) return;
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("filename", file.name);
      const response = await fetch(`/local/extensions/${encodeURIComponent(selectedName)}/files`, { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "파일 업로드에 실패했습니다.");
      await reload();
      setSelectedFileName(data.filename);
      const detailResponse = await fetch(`/local/extensions/${encodeURIComponent(selectedName)}`, { cache: "no-store" });
      const detailData = await detailResponse.json();
      if (selectedName !== selectedNameRef.current) return;
      if (detailResponse.ok) {
        setDetail(detailData);
        const nextDraft = clone(detailData.raw);
        nextDraft.files = detailData.files;
        setDraft(nextDraft);
        setSavedSignature(JSON.stringify(nextDraft));
      }
      showNotice(`"${data.filename}" 파일을 업로드했습니다.`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const deleteSelectedFile = async () => {
    if (!selectedName || !selectedFileName) return;
    try {
      const response = await fetch(`/local/extensions/${encodeURIComponent(selectedName)}/files/${encodeURIComponent(selectedFileName)}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "파일을 삭제하지 못했습니다.");
      setSelectedFileName("");
      const detailResponse = await fetch(`/local/extensions/${encodeURIComponent(selectedName)}`, { cache: "no-store" });
      const detailData = await detailResponse.json();
      if (selectedName !== selectedNameRef.current) return;
      if (detailResponse.ok) {
        setDetail(detailData);
        const nextDraft = clone(detailData.raw);
        nextDraft.files = detailData.files;
        setDraft(nextDraft);
        setSavedSignature(JSON.stringify(nextDraft));
      }
      await reload();
      showNotice(`"${data.filename}" 파일을 삭제했습니다.`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const platformPanel = (key, label) => {
    const props = draft?.[key] && typeof draft[key] === "object" ? draft[key] : {};
    const enabled = platformEnabled(props);
    const open = platformOpen[key];
    const updateProp = (propKey, value) => updatePlatformProps(key, { ...props, [propKey]: value });
    return (
      <div className="border-b border-[#343434]">
        <button type="button" className="flex h-9 w-full items-center gap-2 px-2 text-[11px] text-[#DCDCDC]" onClick={() => setPlatformOpen((current) => ({ ...current, [key]: !open }))}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={() => togglePlatform(key)}
            onClick={(event) => event.stopPropagation()}
            className="accent-[#36A364]"
          />
          <span className="font-bold">{label}</span>
          <span className="ml-auto text-[10px] text-[#777]">{open ? "접기" : "펼치기"}</span>
        </button>
        {open && (
          <div className="grid gap-2 px-2 pb-3">
            <label className="grid gap-1 text-[10px] text-[#AFAFAF]">클래스명
              <DeferredInput className="field h-8 px-2 text-[11px]" value={props.className ?? props.classname ?? ""} onCommit={(rawValue) => updateProp("className", rawValue)} />
            </label>
            {key !== "html5" && (
              <label className="grid gap-1 text-[10px] text-[#AFAFAF]">Permissions
                <textarea className="min-h-[58px] resize-y rounded-[3px] border border-[#424242] bg-[#202020] px-2 py-1 text-[11px] text-[#E6E6E6]" value={Array.isArray(props.permissions) ? props.permissions.join("\n") : String(props.permissions ?? "")} onChange={(event) => updateProp("permissions", event.target.value.split(/\r?\n/).filter(Boolean))} />
              </label>
            )}
            <label className="grid gap-1 text-[10px] text-[#AFAFAF]">Code Injection
              <CodeTextarea className="min-h-[58px] resize-y rounded-[3px] border border-[#424242] bg-[#202020] px-2 py-1 text-[#E6E6E6]" value={props.codeInjection ?? props.code_injection ?? ""} onChange={(event) => updateProp("codeInjection", event.target.value)} />
            </label>
            {(key === "ios" || key === "mac") && (
              <label className="grid gap-1 text-[10px] text-[#AFAFAF]">Frameworks
                <textarea className="min-h-[42px] resize-y rounded-[3px] border border-[#424242] bg-[#202020] px-2 py-1 text-[11px] text-[#E6E6E6]" value={Array.isArray(props.frameworks) ? props.frameworks.join("\n") : String(props.frameworks ?? "")} onChange={(event) => updateProp("frameworks", event.target.value.split(/\r?\n/).filter(Boolean))} />
              </label>
            )}
          </div>
        )}
      </div>
    );
  };

  const isCodeFile = /\.(gml|js)$/i.test(selectedFileName);
  const versionParts = parseVersion(draft?.extensionVersion);

  return (
    <div className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden">
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-extension-expanded-folders"
        resourceType="extension"
        resourceLabel="익스텐션"
        createActionLabel="새 익스텐션"
        items={items}
        folders={folders}
        selectedName={selectedName}
        renderItemIcon={renderItemIcon}
        renderItemMeta={renderItemMeta}
        onSelect={(item) => { void switchExtension(item.name); }}
        onOpenCreateModal={(folderPath, options) => setCreate({ folderPath, options, name: "" })}
        onDuplicate={duplicateExtension}
        onRename={renameExtension}
        onDelete={deleteExtension}
        onCreateFolder={createFolder}
        onDeleteFolder={deleteFolder}
        onLoadFolderContents={readExtensionFolderContents}
        onMove={move}
        onNotice={showNotice}
        emptyMessage={loadError || "아직 익스텐션이 없습니다. '+ 새 익스텐션'으로 만들어 주세요."}
        loading={loading}
        toolbar={<button type="button" onClick={reload} className="secondary-button ml-auto !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>}
        splitPanelWidth={explorerWidth}
        splitPanelDefaultWidth={220}
        splitPanelMinWidth={180}
        splitPanelMaxWidth={480}
        onSplitPanelWidthChange={changeExplorerWidth}
        onSplitPanelResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      >
        <div className="flex h-full w-full min-h-0 min-w-0 overflow-hidden" style={{ display: "flex", width: "100%", height: "100%", minWidth: 0, overflow: "hidden" }}>
          <section className="min-h-0 overflow-y-auto bg-[#252525]" style={{ width: propertiesWidth, minWidth: 260, flex: `0 0 ${propertiesWidth}px` }}>
            {draft && !detailLoading ? (
              <div className="w-full min-w-0">
                <div className="border-b border-[#343434] p-3">
                  <h2 className="mb-2 text-[12px] font-bold text-[#EFEFEF]">Extension Properties</h2>
                  <div className="grid gap-2">
                    <label className="grid gap-1 text-[10px] text-[#AFAFAF]">Name
                      <input className="field h-8 px-2 text-[11px]" value={draft.name || selectedName} readOnly />
                    </label>
                    <div className="grid gap-1 text-[10px] text-[#AFAFAF]">Version
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        <span>Major</span><DeferredInput aria-label="Major" numeric min="0" className="field h-8 w-14 px-1 text-center text-[11px]" value={versionParts[0]} onCommit={(rawValue) => updateVersionPart(0, rawValue)} />
                        <span>·</span><span>Minor</span><DeferredInput aria-label="Minor" numeric min="0" className="field h-8 w-14 px-1 text-center text-[11px]" value={versionParts[1]} onCommit={(rawValue) => updateVersionPart(1, rawValue)} />
                        <span>·</span><span>Patch</span><DeferredInput aria-label="Patch" numeric min="0" className="field h-8 w-14 px-1 text-center text-[11px]" value={versionParts[2]} onCommit={(rawValue) => updateVersionPart(2, rawValue)} />
                      </div>
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-[#DCDCDC]">
                      <input type="checkbox" checked={draft.exportToGame !== false} onChange={(event) => updateDraft("exportToGame", event.target.checked)} className="accent-[#36A364]" />
                      Export to Game
                    </label>
                    <details className="border-t border-[#343434] pt-2">
                      <summary className="cursor-pointer text-[11px] font-bold text-[#CFCFCF]">Author / Description / License</summary>
                      <div className="mt-2 grid gap-2">
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">Author
                          <input className="field h-8 px-2 text-[11px]" value={draft.author ?? ""} onChange={(event) => updateDraft("author", event.target.value)} />
                        </label>
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">Description
                          <textarea className="min-h-[58px] resize-y rounded-[3px] border border-[#424242] bg-[#202020] px-2 py-1 text-[11px] text-[#E6E6E6]" value={draft.description ?? ""} onChange={(event) => updateDraft("description", event.target.value)} />
                        </label>
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">License
                          <input className="field h-8 px-2 text-[11px]" value={draft.license ?? ""} onChange={(event) => updateDraft("license", event.target.value)} />
                        </label>
                      </div>
                    </details>
                  </div>
                </div>

                <div className="border-b border-[#343434] p-3">
                  <div className="mb-2 flex items-center gap-2">
                    <h3 className="text-[11px] font-bold text-[#EFEFEF]">Copies To:</h3>
                    <button type="button" className="secondary-button !h-7 !min-h-7 !px-2 text-[9px]" onClick={() => setAllTargets(true)}>전체 선택</button>
                    <button type="button" className="secondary-button !h-7 !min-h-7 !px-2 text-[9px]" onClick={() => setAllTargets(false)}>전체 해제</button>
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                    {EXTENSION_TARGETS.map((target) => (
                      <label key={target.id} className="flex items-center gap-1.5 text-[10px] text-[#BEBEBE]">
                        <input type="checkbox" checked={isExtensionTargetEnabled(draft.copyToTargets, target.bit)} onChange={() => toggleTarget(target.bit)} className="accent-[#36A364]" />
                        <span>{target.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="border-b border-[#343434]">
                  <h3 className="px-3 py-2 text-[11px] font-bold text-[#EFEFEF]">Platform Settings</h3>
                  {platformPanel("android", "Android")}
                  {platformPanel("ios", "iOS")}
                  {platformPanel("html5", "HTML5")}
                  {platformPanel("mac", "Mac")}
                </div>

                <div className="p-3">
                  <div className="mb-2 flex items-center">
                    <h3 className="text-[11px] font-bold text-[#EFEFEF]">Extension Options</h3>
                    <button type="button" className="secondary-button ml-auto !h-7 !min-h-7 !px-2 text-[9px]" onClick={addOption}><Plus size={11} /> 옵션 추가</button>
                  </div>
                  <div className="grid gap-2">
                    {(draft.options || []).map((option, index) => (
                      <div key={index} className="grid gap-1.5 rounded-[3px] border border-[#3A3A3A] bg-[#202020] p-2">
                        <div className="flex gap-1.5">
                          <DeferredInput aria-label="옵션 이름" className="field h-8 min-w-0 flex-1 px-2 text-[10px]" value={option.name ?? ""} onCommit={(rawValue) => updateOption(index, "name", rawValue)} />
                          <button type="button" className="grid h-8 w-8 shrink-0 place-items-center rounded-[3px] border border-[#654040] text-[#D8A0A0] hover:bg-[#503131]" onClick={() => removeOption(index)}><Trash2 size={12} /></button>
                        </div>
                        <select className="field h-8 px-2 text-[10px]" value={optionTypeLabel(option.optType ?? option.optionType)} onChange={(event) => updateOption(index, "optType", optionTypeValue(event.target.value))}>
                          <option>String</option><option>Number</option><option>Boolean</option><option>FilePath</option>
                        </select>
                        <input aria-label="옵션 기본값" className="field h-8 px-2 text-[10px]" value={String(option.defaultValue ?? "")} onChange={(event) => updateOption(index, "defaultValue", event.target.value)} />
                        <label className="flex items-center gap-1.5 text-[10px] text-[#BEBEBE]">
                          <input type="checkbox" checked={option.hidden === true} onChange={(event) => updateOption(index, "hidden", event.target.checked)} className="accent-[#36A364]" /> Hidden
                        </label>
                      </div>
                    ))}
                    {!draft.options?.length && <p className="py-2 text-center text-[10px] text-[#777]">옵션이 없습니다.</p>}
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 text-center text-[11px] text-[#777]">{detailLoading ? "불러오는 중..." : "익스텐션을 선택하세요."}</div>
            )}
          </section>

          <PanelResizeHandle
            width={propertiesWidth}
            defaultWidth={360}
            minWidth={260}
            maxWidth={520}
            direction="left"
            label="익스텐션 속성 인스펙터 너비 조절"
            onWidthChange={changePropertiesWidth}
            onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
          />

          <section className="flex min-h-0 w-full min-w-[320px] flex-1 flex-col overflow-hidden bg-[#202020]" style={{ flex: "1 1 0%", width: "100%", minWidth: 320, overflow: "hidden" }}>
            <div className="flex w-full min-w-0 shrink-0 flex-col overflow-hidden border-b border-[#343434]" style={{ height: "30%", minHeight: 150, maxHeight: 320 }}>
              <header className="flex h-10 w-full shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[#343434] px-2">
                <h2 className="mr-1 text-[12px] font-bold text-[#EFEFEF]">Files</h2>
                <button type="button" className="secondary-button !h-8 !min-h-8 whitespace-nowrap !px-2 text-[10px]" onClick={() => fileInputRef.current?.click()} disabled={!selectedName}><Upload size={12} /> 파일 추가</button>
                <input ref={fileInputRef} type="file" className="hidden" onChange={uploadFile} />
                <select className="field h-8 whitespace-nowrap px-1 text-[9px]" value={placeholderKind} onChange={(event) => setPlaceholderKind(event.target.value)}>
                  <option value="generic">Generic</option><option value="gml">GML</option><option value="js">JS</option><option value="dll">DLL</option>
                </select>
                <input aria-label="Placeholder 파일명" className="field h-8 min-w-[80px] max-w-[120px] px-1.5 text-[9px]" value={placeholderName} onChange={(event) => setPlaceholderName(event.target.value)} placeholder="+ Placeholder" onKeyDown={(event) => { if (!event.nativeEvent.isComposing && event.key === "Enter") void addPlaceholder(); }} />
                <button type="button" className="secondary-button !h-8 !min-h-8 whitespace-nowrap !px-2 text-[9px]" onClick={() => void addPlaceholder()} disabled={!selectedName || !placeholderName.trim()}><Plus size={11} /> Placeholder</button>
                <button type="button" className="secondary-button !h-8 !min-h-8 whitespace-nowrap !px-2 text-[9px]" onClick={() => void deleteSelectedFile()} disabled={!selectedFileName}><Trash2 size={11} /> 삭제</button>
              </header>
              <div className="w-full min-h-0 min-w-0 flex-1 overflow-y-auto">
                {(draft?.files || []).map((file) => (
                  <button
                    type="button"
                    key={file.filename}
                    className={`flex h-9 w-full items-center gap-2 border-b border-[#2F2F2F] px-2 text-left ${file.filename === selectedFileName ? "bg-[#343434]" : "hover:bg-[#2B2B2B]"}`}
                    onClick={async () => { if (await beforeChange()) setSelectedFileName(file.filename); }}
                  >
                    <FileCode2 size={13} className="shrink-0 text-[#BFC6DF]" />
                    <span className="min-w-0 flex-1 truncate text-[11px] text-[#E2E2E2]">{file.filename || "(이름 없음)"}</span>
                    <span className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[8px] ${kindBadgeClass(file.kind)}`}>{kindLabel(file.kind)}</span>
                    {file.exists === false && <span className="shrink-0 text-[9px] text-[#E4A0A0]" title="실제 파일이 없습니다">누락</span>}
                    {typeof file.sizeBytes === "number" && <span className="shrink-0 text-[9px] text-[#777]">{file.sizeBytes} B</span>}
                  </button>
                ))}
                {!draft?.files?.length && <p className="p-4 text-center text-[10px] text-[#777]">파일이 없습니다.</p>}
              </div>
            </div>

            <div className="flex w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {selectedFile ? (
                <>
                  <header className="flex h-10 w-full min-w-0 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[#343434] px-2">
                    <button type="button" className={`h-7 rounded-[3px] px-2 text-[10px] ${fileTab === "properties" ? "bg-[#3A3A3A] text-[#EFEFEF]" : "text-[#AFAFAF] hover:bg-[#303030]"}`} onClick={() => setFileTab("properties")}>Properties</button>
                    <button type="button" className={`h-7 rounded-[3px] px-2 text-[10px] ${fileTab === "functions" ? "bg-[#3A3A3A] text-[#EFEFEF]" : "text-[#AFAFAF] hover:bg-[#303030]"}`} onClick={() => setFileTab("functions")}>Functions</button>
                    <button type="button" className={`h-7 rounded-[3px] px-2 text-[10px] ${fileTab === "constants" ? "bg-[#3A3A3A] text-[#EFEFEF]" : "text-[#AFAFAF] hover:bg-[#303030]"}`} onClick={() => setFileTab("constants")}>Constants</button>
                    {isCodeFile && <button type="button" className={`h-7 rounded-[3px] px-2 text-[10px] ${fileTab === "code" ? "bg-[#3A3A3A] text-[#EFEFEF]" : "text-[#AFAFAF] hover:bg-[#303030]"}`} onClick={() => setFileTab("code")}>코드 편집</button>}
                    {isCodeFile && (
                      <OpenFloatingButton codeOnly title="익스텐션 코드를 플로팅 창으로 띄우기"
                        onClick={async () => {
                          if (!await flushWorkspace()) return;
                          openFloatingCodeWindow({ kind: "extension-file", extensionName: selectedName, fileName: selectedFileName });
                        }}/>
                    )}
                    <span className="ml-auto text-[9px] text-[#777]">
                      {metadataStatus === "error" ? (
                        <button type="button" onClick={() => { void flushMetadata(); }} className="text-[#FF9C9C] underline">메타데이터 저장 실패 · 재시도</button>
                      ) : metadataStatus === "saving" ? "메타데이터 저장 중..." : dirty ? "메타데이터 수정됨" : "메타데이터 저장됨"}
                    </span>
                    {fileTab === "code" && isCodeFile && (
                      <CodeSaveControl
                        compact
                        autoSave={codeEditorSettings.autoSave}
                        autoSaveIntervalSec={codeEditorSettings.autoSaveIntervalSec}
                        dirty={codeDirty}
                        saving={codeSaving}
                        status={codeStatus}
                        blocked={blocked}
                        saveLabel="저장 (Ctrl+S)"
                        onSave={() => { void flushCode("manual"); }}
                      />
                    )}
                  </header>

                  {fileTab === "properties" && (
                    <div className="w-full min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
                      <div className="grid w-full min-w-0 grid-cols-2 gap-2">
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">init 함수명
                          <input className="field h-8 px-2 text-[11px]" value={selectedFile.init ?? ""} onChange={(event) => updateSelectedFile("init", event.target.value)} />
                        </label>
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">final 함수명
                          <input className="field h-8 px-2 text-[11px]" value={selectedFile.final ?? ""} onChange={(event) => updateSelectedFile("final", event.target.value)} />
                        </label>
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">kind
                          <select className="field h-8 px-2 text-[11px]" value={selectedFile.kind ?? 4} onChange={(event) => updateSelectedFile("kind", Number(event.target.value))}>
                            <option value={1}>1 - DLL/Native</option><option value={2}>2 - GML</option><option value={4}>4 - Generic</option><option value={5}>5 - JS</option>
                          </select>
                        </label>
                        <label className="grid gap-1 text-[10px] text-[#AFAFAF]">copyToTargets
                          <select className="field h-8 px-2 text-[11px]" value={String(selectedFile.copyToTargets) === "-1" ? "all" : "custom"} onChange={(event) => updateSelectedFile("copyToTargets", event.target.value === "all" ? "-1" : ALL_EXTENSION_TARGET_MASK.toString())}>
                            <option value="all">전체</option><option value="custom">커스텀</option>
                          </select>
                        </label>
                        {String(selectedFile.copyToTargets) !== "-1" && (
                          <div className="col-span-2 grid grid-cols-3 gap-x-2 gap-y-1 rounded-[3px] border border-[#343434] p-2">
                            {EXTENSION_TARGETS.map((target) => (
                              <label key={target.id} className="flex items-center gap-1.5 text-[10px] text-[#BEBEBE]">
                                <input type="checkbox" checked={isExtensionTargetEnabled(selectedFile.copyToTargets, target.bit)} onChange={() => updateSelectedFile("copyToTargets", setExtensionTargetEnabled(selectedFile.copyToTargets, target.bit, !isExtensionTargetEnabled(selectedFile.copyToTargets, target.bit)).toString())} className="accent-[#36A364]" />
                                {target.label}
                              </label>
                            ))}
                          </div>
                        )}
                        <label className="flex items-center gap-2 text-[11px] text-[#DCDCDC]"><input type="checkbox" checked={Boolean(selectedFile.uncompress)} onChange={(event) => updateSelectedFile("uncompress", event.target.checked)} className="accent-[#36A364]" /> Uncompress</label>
                        <label className="flex items-center gap-2 text-[11px] text-[#DCDCDC]"><input type="checkbox" checked={Boolean(selectedFile.usesRunnerInterface)} onChange={(event) => updateSelectedFile("usesRunnerInterface", event.target.checked)} className="accent-[#36A364]" /> Uses Runner Interface</label>
                      </div>
                    </div>
                  )}

                  {fileTab === "functions" && (
                    <div className="w-full min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
                      <button type="button" className="secondary-button mb-2 !h-8 !min-h-8 !px-2 text-[10px]" onClick={addFileFunction}><Plus size={12} /> 함수 추가</button>
                      <div className="grid gap-2">
                        {(selectedFile.functions || []).map((fn, index) => (
                          <div key={index} className="grid gap-2 rounded-[3px] border border-[#3A3A3A] bg-[#252525] p-2">
                            <div className="grid grid-cols-2 gap-2">
                              <DeferredInput className="field h-8 px-2 text-[10px]" aria-label="함수 name" placeholder="name" value={fn.name ?? ""} onCommit={(rawValue) => updateFileFunction(index, "name", rawValue)} />
                              <DeferredInput className="field h-8 px-2 text-[10px]" aria-label="externalName" placeholder="externalName" value={fn.externalName ?? ""} onCommit={(rawValue) => updateFileFunction(index, "externalName", rawValue)} />
                              <input className="field h-8 px-2 text-[10px]" aria-label="help" placeholder="help" value={fn.help ?? ""} onChange={(event) => updateFileFunction(index, "help", event.target.value)} />
                              <input className="field h-8 px-2 text-[10px]" aria-label="args" placeholder="args (쉼표 구분)" value={(fn.args || []).join(", ")} onChange={(event) => updateFileFunction(index, "args", event.target.value)} />
                            </div>
                            <div className="flex items-center gap-2">
                              <select className="field h-8 px-2 text-[10px]" value={Number(fn.returnType) === 2 ? 2 : 1} onChange={(event) => updateFileFunction(index, "returnType", Number(event.target.value))}>
                                <option value={1}>1 - String</option><option value={2}>2 - Double</option>
                              </select>
                              <label className="flex items-center gap-1.5 text-[10px] text-[#BEBEBE]"><input type="checkbox" checked={Boolean(fn.hidden)} onChange={(event) => updateFileFunction(index, "hidden", event.target.checked)} className="accent-[#36A364]" /> hidden</label>
                              <button type="button" className="secondary-button ml-auto !h-7 !min-h-7 !px-2 text-[9px]" onClick={() => removeFileFunction(index)}><Trash2 size={11} /> 삭제</button>
                            </div>
                          </div>
                        ))}
                        {!selectedFile.functions?.length && <p className="text-center text-[10px] text-[#777]">함수가 없습니다.</p>}
                      </div>
                    </div>
                  )}

                  {fileTab === "constants" && (
                    <div className="w-full min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
                      <button type="button" className="secondary-button mb-2 !h-8 !min-h-8 !px-2 text-[10px]" onClick={addFileConstant}><Plus size={12} /> 상수 추가</button>
                      <div className="grid gap-2">
                        {(selectedFile.constants || []).map((constant, index) => (
                          <div key={index} className="grid grid-cols-[1fr_1fr_auto_auto] items-center gap-2 rounded-[3px] border border-[#3A3A3A] bg-[#252525] p-2">
                            <DeferredInput className="field h-8 px-2 text-[10px]" aria-label="상수 name" placeholder="name" value={constant.name ?? ""} onCommit={(rawValue) => updateFileConstant(index, "name", rawValue)} />
                            <input className="field h-8 px-2 text-[10px]" aria-label="상수 value" placeholder="value" value={String(constant.value ?? "")} onChange={(event) => updateFileConstant(index, "value", event.target.value)} />
                            <label className="flex items-center gap-1.5 text-[10px] text-[#BEBEBE]"><input type="checkbox" checked={Boolean(constant.hidden)} onChange={(event) => updateFileConstant(index, "hidden", event.target.checked)} className="accent-[#36A364]" /> hidden</label>
                            <button type="button" className="grid h-8 w-8 place-items-center rounded-[3px] border border-[#654040] text-[#D8A0A0]" onClick={() => removeFileConstant(index)}><Trash2 size={12} /></button>
                          </div>
                        ))}
                        {!selectedFile.constants?.length && <p className="text-center text-[10px] text-[#777]">상수가 없습니다.</p>}
                      </div>
                    </div>
                  )}

                  {fileTab === "code" && isCodeFile && (
                    <div className="relative w-full min-h-0 min-w-0 flex-1 overflow-hidden">
                      <GmGmlEditor
                        value={code}
                        fileName={selectedFileName}
                        relativePath={`extensions/${selectedName}/${selectedFileName}`}
                        onChange={setCode}
                        onSave={() => { void flushWorkspace("manual"); }}
                      />
                    </div>
                  )}
                </>
              ) : (
                <div className="grid flex-1 place-items-center text-[11px] text-[#777]">파일을 선택하세요.</div>
              )}
            </div>
          </section>
        </div>
      </ResourceExplorerTree>

      {create && (
        <ResourceExplorerDialog
          title="새 익스텐션"
          action="생성"
          busy={creating}
          disabled={!create.name || Boolean(nameError)}
          onClose={() => setCreate(null)}
          onSubmit={createExtension}
        >
          <label className="grid gap-1 text-xs text-[#CFCFCF]">
            이름
            <input data-explorer-focus="" className="field h-9 px-3 text-[12px]" value={create.name} onChange={(event) => setCreate((current) => ({ ...current, name: event.target.value }))} />
          </label>
          {nameError && <p className="mt-2 text-[11px] text-[#E5A0A0]">{nameError}</p>}
          <label className="mt-3 grid gap-1 text-xs text-[#CFCFCF]">
            폴더
            <select className="field h-9 px-3 text-[12px]" value={create.folderPath} onChange={(event) => setCreate((current) => ({ ...current, folderPath: event.target.value }))}>
              <option value="">(루트)</option>
              {(create.options || []).filter(Boolean).map((folder) => <option key={folder} value={folder}>{folder}</option>)}
            </select>
          </label>
        </ResourceExplorerDialog>
      )}

      {notice && (
        <div className="fixed bottom-4 left-1/2 z-[10030] -translate-x-1/2 rounded-[4px] border border-[#4C4C4C] bg-[#303030] px-4 py-2 text-[11px] text-[#EFEFEF] shadow-xl">{notice}</div>
      )}
    </div>
  );
}
