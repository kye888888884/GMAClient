import { useAgentResource } from "../utils/agentChanges";
import OpenFloatingButton from "../editor-shell/OpenFloatingButton";
import { resourceItems } from "../utils/resourceItems";
import { DeferredInput } from "./DeferredInput";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";
import { useTabEffect } from "../utils/tabActivity";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, ChevronLeft, ChevronRight, Download, Loader2, Pause, Play, RefreshCw, Upload } from "lucide-react";
import ResourceExplorerTree, { ResourceExplorerDialog, resourceNameError } from "./ResourceExplorerTree";
import { createExplorerFolder, deleteExplorerFolder, explorerRequest, moveExplorerResource, readFolderContents } from "./resourceExplorerApi";
import { loadProjectSymbols } from "../utils/gmlProjectSymbolsStore";

const originPresets = [
  "0: Top Left", "1: Top Center", "2: Top Right",
  "3: Middle Left", "4: Middle Center", "5: Middle Right",
  "6: Bottom Left", "7: Bottom Center", "8: Bottom Right",
  "9: Custom"
];
const bboxLabels = ["0: Automatic", "1: Full Image", "2: Manual"];
const collisionLabels = [
  "0: Precise", "1: Rectangle", "2: Ellipse", "3: Diamond",
  "4: Precise Per Frame", "5: Rotated Rectangle"
];
const textureSettingToggles = [
  ["HTile", "Tile Horizontally"],
  ["VTile", "Tile Vertically"],
  ["For3D", "Separate Texture Page"],
  ["preMultiplyAlpha", "Premultiply Alpha"],
  ["edgeFiltering", "Edge Filtering"]
];

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico)$/i;
const MAX_SPRITE_DIMENSION = 2048;

function isImageFile(file) {
  if (!file) return false;
  return (typeof file.type === "string" && file.type.startsWith("image/")) || IMAGE_FILE_EXT_RE.test(file.name || "");
}

function hasExternalFiles(event) {
  const types = Array.from(event.dataTransfer?.types || []);
  return types.includes("Files") && !types.includes("application/x-gm-explorer-item");
}

function sanitizeDroppedSpriteBase(fileName) {
  const stripped = String(fileName || "sprite").replace(IMAGE_FILE_EXT_RE, "");
  const cleaned = stripped.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  const base = !cleaned
    ? "spr_image"
    : /^[A-Za-z_]/.test(cleaned)
      ? (/^spr(?:[A-Z0-9_]|$)/.test(cleaned) ? cleaned : `spr_${cleaned}`)
      : `spr_${cleaned}`;
  return base.slice(0, 64).replace(/_+$/g, "") || "spr_image";
}

function pickUniqueSpriteName(base, usedLower) {
  let candidate = base.slice(0, 64).replace(/_+$/g, "") || "spr_image";
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    const tag = `_${suffix++}`;
    candidate = base.slice(0, 64 - tag.length).replace(/_+$/g, "") + tag;
  }
  return candidate;
}

async function decodeDroppedImageToPng(file) {
  let source = null;
  let objectUrl = null;
  try {
    if (typeof createImageBitmap === "function" && file.type !== "image/svg+xml") {
      try {
        source = await createImageBitmap(file);
      } catch {
        source = null;
      }
    }
    if (!source) {
      objectUrl = URL.createObjectURL(file);
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error(`"${file.name}" 이미지를 불러오지 못했습니다.`));
        image.src = objectUrl;
      });
      source = image;
    }
    const srcW = source.naturalWidth || source.width || 0;
    const srcH = source.naturalHeight || source.height || 0;
    if (!srcW || !srcH) throw new Error(`"${file.name}" 이미지 크기가 올바르지 않습니다.`);
    let width = srcW;
    let height = srcH;
    let resized = false;
    if (width > MAX_SPRITE_DIMENSION || height > MAX_SPRITE_DIMENSION) {
      const scale = MAX_SPRITE_DIMENSION / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      resized = true;
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = resized;
    if (resized) ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, width, height);
    return { width, height, resized, dataUrl: canvas.toDataURL("image/png") };
  } finally {
    source?.close?.();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function textureGroupOf(details) {
  const name = details?.textureGroupId?.name || "Default";
  const path = details?.textureGroupId?.path || `texturegroups/${name}`;
  return { name, path };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const readSpriteFolderContents = (path) => readFolderContents("sprite", path);

function SpriteThumbnail({ item, size, preview = false }) {
  return (
    <span className="sprite-card-wrapper flex shrink-0 items-center justify-center overflow-hidden rounded-[2px]" style={{ width: size, height: size }}>
      {item.hasPreview ? (
        <img src={"/local/sprites/" + encodeURIComponent(item.name) + "/frame/0?v=" + item.mtime} alt="" loading={preview ? undefined : "lazy"}
          decoding="async" className="block max-h-full max-w-full object-contain" style={{ imageRendering: "pixelated" }} />
      ) : <span className="text-[8px] text-[#6E6E6E]">-</span>}
    </span>
  );
}

function SpriteDeleteReferences({ item }) {
  const [references, setReferences] = useState(null);
  useEffect(() => {
    let active = true;
    explorerRequest("/local/sprites/references?name=" + encodeURIComponent(item.name))
      .then((data) => { if (active) setReferences(data.referencedBy ?? []); })
      .catch((error) => {
        console.error(error);
        if (active) setReferences([]);
      });
    return () => { active = false; };
  }, [item.name]);
  if (!references) return <div className="mt-3 flex items-center gap-2 text-[10px] text-[#AFAFAF]"><Loader2 size={12} className="animate-spin" /> 참조 오브젝트 확인 중...</div>;
  if (!references.length) return null;
  return (
    <div className="mt-3 rounded-[3px] border border-[#8A5A36] bg-[#4A3426] px-3 py-2 text-[11px] font-bold text-[#FFD0A0]">
      주의: {references[0]}{references.length > 1 ? " 외 " + (references.length - 1) + "개" : ""} 오브젝트에서 사용 중
    </div>
  );
}

function originForPreset(preset, width, height) {
  const middleX = Math.floor(width / 2);
  const middleY = Math.floor(height / 2);
  const positions = [
    [0, 0], [middleX, 0], [width, 0],
    [0, middleY], [middleX, middleY], [width, middleY],
    [0, height], [middleX, height], [width, height]
  ];
  return positions[preset] || null;
}

const renderItemMeta = (item) => <>
  <span className="shrink-0 text-[9px] text-[#9E9E9E]">{item.width}×{item.height}</span>
  <span className="mr-2 shrink-0 rounded-[2px] border border-[#454545] px-1 py-[1px] text-[9px] leading-none text-[#A9A9A9]">{item.frameCount}f</span>
</>;

export default function SpritesTab({ attachSpriteToAgent, openSpriteEditor, active }) {
  const [items, setItems] = useState([]);
  const [folders, setFolders] = useState([]);
  const [folderCounts, setFolderCounts] = useState(null);
  const [textureGroups, setTextureGroups] = useState(["Default"]);
  const [[debouncedQuery, folder], setFilter] = useState(["", ""]);
  const onFilterChange = useCallback((query, path) => setFilter([query, path]), []);
  const explorerRef = useRef(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [thumbnailSize, setThumbnailSize] = useState("medium");
  const [selected, setSelected] = useState(null);
  const [details, setDetails] = useState(null);
  const [original, setOriginal] = useState(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState("Fit");
  const [showOrigin, setShowOrigin] = useState(true);
  const [showCollision, setShowCollision] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [canvasSize, setCanvasSize] = useState({ width: 340, height: 220 });
  const [originDragging, setOriginDragging] = useState(false);
  const [createModal, setCreateModal] = useState(null);
  const [createName, setCreateName] = useState("");
  const [createPreset, setCreatePreset] = useState("32");
  const [createWidth, setCreateWidth] = useState("32");
  const [createHeight, setCreateHeight] = useState("32");
  const [createFolder, setCreateFolder] = useState("");
  const [creating, setCreating] = useState(false);
  const [dragOverImage, setDragOverImage] = useState(false);
  const [dropTargetFolder, setDropTargetFolder] = useState(null);
  const [importingDrop, setImportingDrop] = useState(false);
  const [importingImage, setImportingImage] = useState(false);
  const sentinelRef = useRef(null);
  const canvasRef = useRef(null);
  const originDraggingRef = useRef(false);
  const dragDepthRef = useRef(0);
  const importingDropRef = useRef(false);
  const importInputRef = useRef(null);
  const offsetRef = useRef(0);
  const requestRef = useRef(0);
  const listRequestRef = useRef(null);
  const imageVersionsRef = useRef(new Map());
  const selectedSpriteName = selected?.name;

  const loadSprites = useCallback(async (reset = false) => {
    if (listRequestRef.current && !reset) return;
    listRequestRef.current?.abort();
    const controller = new AbortController();
    listRequestRef.current = controller;
    const requestId = ++requestRef.current;
    const offset = reset ? 0 : offsetRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ offset: String(offset), limit: "120", q: debouncedQuery, folder });
      const response = await fetch(`/local/sprites?${params}`, { signal: controller.signal });
      if (!response.ok) throw new Error("스프라이트 목록을 불러오지 못했습니다.");
      const data = await response.json();
      if (requestId !== requestRef.current) return;
      const nextItems = resourceItems(data.items).map((item) => ({
        ...item,
        mtime: Math.max(item.mtime || 0, imageVersionsRef.current.get(item.name) || 0)
      }));
      setItems((current) => reset ? nextItems : [...current, ...nextItems]);
      setFolders(data.virtualFolders ?? data.folders ?? []);
      setFolderCounts(data.folderCounts ?? null);
      if (Array.isArray(data.textureGroups) && data.textureGroups.length) {
        setTextureGroups(data.textureGroups);
      }
      setTotal(data.total || 0);
      setHasMore(Boolean(data.hasMore));
      offsetRef.current = offset + data.items.length;
    } catch (error) {
      if (!controller.signal.aborted) console.error(error);
    } finally {
      if (requestId === requestRef.current) {
        listRequestRef.current = null;
        setLoading(false);
      }
    }
  }, [debouncedQuery, folder]);

  useEffect(() => {
    const handleSaved = (event) => {
      const name = event.detail?.name;
      if (!name) return;
      const version = event.detail.mtime || Date.now();
      imageVersionsRef.current.set(name, version);
      setItems((current) => current.map((item) => item.name === name ? { ...item, mtime: version } : item));
      const saved = { ...event.detail, mtime: version };
      if (inspectorDraft.current) {
        if (selectedSpriteName === name) showToast("스프라이트가 변경됐습니다. 편집 중인 속성을 유지합니다.");
        return;
      }
      setOriginal(current => current?.name === name ? { ...current, ...saved } : current);
      setDetails(current => current?.name === name ? { ...current, ...saved } : current);
    };
    window.addEventListener("sprite-saved", handleSaved);
    return () => window.removeEventListener("sprite-saved", handleSaved);
  }, [selectedSpriteName]);

  useEffect(() => {
    if (!active) return;
    const handleTextureGroupsChanged = () => {
      fetch("/local/texture-groups", { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (Array.isArray(data?.groups) && data.groups.length) {
            setTextureGroups(data.groups.map((group) => group.name).filter(Boolean));
          }
        })
        .catch(() => {});
      if (selectedSpriteName && !inspectorDraft.current) {
        const version = Date.now();
        fetch(`/local/sprites/${encodeURIComponent(selectedSpriteName)}?v=${version}`, { cache: "no-store" })
          .then((response) => (response.ok ? response.json() : null))
          .then((data) => {
            if (!data || inspectorDraft.current) return;
            const latestVersion = imageVersionsRef.current.get(selectedSpriteName) || 0;
            const detail = { ...data, mtime: Math.max(data.mtime || 0, latestVersion) };
            setDetails(clone(detail));
            setOriginal(clone(detail));
          })
          .catch(() => {});
      }
    };
    window.addEventListener("gma-texture-groups-changed", handleTextureGroupsChanged);
    return () => window.removeEventListener("gma-texture-groups-changed", handleTextureGroupsChanged);
  }, [active, selectedSpriteName]);

  useEffect(() => {
    if (!active) return;
    offsetRef.current = 0;
    setItems([]);
    loadSprites(true);
    return () => listRequestRef.current?.abort();
  }, [active, loadSprites]);

  const agentRevision = useAgentResource("sprites", selectedSpriteName, () => loadSprites(true),
    () => inspectorDraft.current, undefined, () => setSelected(null));

  useTabEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && hasMore && !loading) loadSprites(false);
    }, { rootMargin: "300px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loading, loadSprites]);

  useEffect(() => {
    if (!selectedSpriteName) { setDetails(null); setOriginal(null); setPlaying(false); return; }
    let disposed = false;
    setDetails(null);
    setOriginal(null);
    setFrameIndex(0);
    setPlaying(false);
    const version = imageVersionsRef.current.get(selectedSpriteName) || Date.now();
    fetch(`/local/sprites/${encodeURIComponent(selectedSpriteName)}?v=${version}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("스프라이트 속성을 불러오지 못했습니다.");
        return response.json();
      })
      .then((data) => {
        if (!disposed) {
          const latestVersion = imageVersionsRef.current.get(selectedSpriteName) || version;
          const detail = { ...data, mtime: Math.max(data.mtime || 0, latestVersion) };
          setDetails(clone(detail));
          setOriginal(clone(detail));
        }
      })
      .catch((error) => console.error(error));
    return () => { disposed = true; };
  }, [selectedSpriteName, agentRevision]);

  useTabEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      setCanvasSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [selected]);

  useTabEffect(() => {
    if (!playing || !details?.frameIds?.length) return;
    const fps = details.playbackSpeedType === 1
      ? 60 * Math.max(details.playbackSpeed, 0.01)
      : Math.max(details.playbackSpeed, 1);
    const timer = window.setInterval(() => {
      setFrameIndex((current) => (current + 1) % details.frameIds.length);
    }, 1000 / fps);
    return () => window.clearInterval(timer);
  }, [playing, details?.playbackSpeed, details?.playbackSpeedType, details?.frameIds?.length]);

  const refresh = () => {
    offsetRef.current = 0;
    setItems([]);
    loadSprites(true);
  };

  const showToast = (message) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2400);
  };

  const openCreateModal = (folderPath, folderOptions) => {
    setCreateName("");
    setCreatePreset("32");
    setCreateWidth("32");
    setCreateHeight("32");
    setCreateFolder(folderPath);
    setCreateModal({ folderOptions });
  };

  const clearSelection = () => {
    setSelected(null);
    setDetails(null);
    setOriginal(null);
  };

  const createFolderResource = async (name, path) => {
    const result = await createExplorerFolder(name, path);
    await loadSprites(true);
    showToast('"' + result.name + '" 폴더를 생성했습니다.');
    return result;
  };

  const deleteFolderResource = async (path, deleteContents) => {
    await deleteExplorerFolder("sprite", path, deleteContents);
    const selectedPath = selected?.folderPath ?? selected?.folder;
    if (selectedPath === path || selectedPath?.startsWith(path + "/")) clearSelection();
    await loadSprites(true);
    showToast('"' + path + '" 폴더를 삭제했습니다.');
  };

  const moveExplorerItem = async (item, target) => {
    const result = await moveExplorerResource(item, target);
    if (result.moved) {
      const updateFolder = (current) => {
        if (!current) return current;
        const selectedPath = current.folderPath ?? current.folder ?? "";
        const path = item.itemType === "sprite" && item.name === current.name ? target
          : result.targetBase && (selectedPath === item.sourcePath || selectedPath.startsWith(item.sourcePath + "/"))
            ? result.targetBase + selectedPath.slice(item.sourcePath.length) : selectedPath;
        return path === selectedPath ? current : { ...current, folderPath: path, folder: path };
      };
      setSelected(updateFolder);
      setDetails(updateFolder);
      setOriginal(updateFolder);
      await loadSprites(true);
      void loadProjectSymbols(true);
    }
    return result;
  };

  const frameCount = details?.frameIds?.length || 0;
  const scale = (() => {
    if (!details) return 1;
    if (zoom === "Fit") {
      const fit = Math.min(
        (canvasSize.width - 32) / details.width,
        (canvasSize.height - 32) / details.height
      );
      return Math.max(1, Math.floor(fit));
    }
    return Number.parseInt(zoom, 10) || 1;
  })();
  const renderedWidth = details ? details.width * scale : 0;
  const renderedHeight = details ? details.height * scale : 0;

  const inspectorDraft = useRef(false);
  function editableFieldsFor(details) {
    return {
      playbackSpeed: details.playbackSpeed,
      playbackSpeedType: details.playbackSpeedType,
      origin: details.origin,
      collision: details.collision,
      HTile: details.HTile === true,
      VTile: details.VTile === true,
      For3D: details.For3D === true,
      preMultiplyAlpha: details.preMultiplyAlpha === true,
      edgeFiltering: details.edgeFiltering === true,
      textureGroupId: textureGroupOf(details)
    };
  }
  const editableFields = details ? editableFieldsFor(details) : null;
  const originalEditableFields = original ? editableFieldsFor(original) : null;
  const hasChanges = editableFields && originalEditableFields
    ? JSON.stringify(editableFields) !== JSON.stringify(originalEditableFields)
    : false;

  inspectorDraft.current = hasChanges;

  const updateNumber = (path, value) => {
    setDetails((current) => {
      if (!current) return current;
      const next = clone(current);
      const number = value === "" ? 0 : Number(value);
      if (path === "playbackSpeed") next.playbackSpeed = Number.isFinite(number) ? number : 0;
      if (path === "origin.x") {
        next.origin.x = Number.isFinite(number) ? Math.min(next.width, Math.max(0, number)) : 0;
        next.origin.preset = 9;
        next.origin.presetName = "Custom";
      }
      if (path === "origin.y") {
        next.origin.y = Number.isFinite(number) ? Math.min(next.height, Math.max(0, number)) : 0;
        next.origin.preset = 9;
        next.origin.presetName = "Custom";
      }
      if (path.startsWith("collision.")) {
        const key = path.split(".")[1];
        if (["left", "right"].includes(key)) {
          next.collision[key] = Number.isFinite(number) ? Math.min(next.width - 1, Math.max(0, number)) : 0;
        } else if (["top", "bottom"].includes(key)) {
          next.collision[key] = Number.isFinite(number) ? Math.min(next.height - 1, Math.max(0, number)) : 0;
        } else if (key === "tolerance") {
          next.collision[key] = Number.isFinite(number) ? Math.min(255, Math.max(0, number)) : 0;
        }
      }
      return next;
    });
  };

  const setOriginPreset = (preset) => {
    setDetails((current) => {
      const next = clone(current);
      next.origin.preset = preset;
      next.origin.presetName = originPresets[preset]?.split(": ").slice(1).join(": ") || "Custom";
      if (preset !== 9) {
        const position = originForPreset(preset, next.width, next.height);
        if (position) [next.origin.x, next.origin.y] = position;
      }
      return next;
    });
  };

  const moveOriginFromPointer = (event, capture = false) => {
    if (!details) return;
    if (capture) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      originDraggingRef.current = true;
      setOriginDragging(true);
    }
    if (!capture && !originDraggingRef.current) return;

    const rect = event.currentTarget.getBoundingClientRect();
    let nx = Math.round((event.clientX - rect.left) / scale);
    let ny = Math.round((event.clientY - rect.top) / scale);
    nx = Math.min(details.width, Math.max(0, nx));
    ny = Math.min(details.height, Math.max(0, ny));

    if (event.shiftKey) {
      const xs = [0, Math.floor(details.width / 2), details.width];
      const ys = [0, Math.floor(details.height / 2), details.height];
      nx = xs.reduce((nearest, value) => Math.abs(value - nx) < Math.abs(nearest - nx) ? value : nearest, xs[0]);
      ny = ys.reduce((nearest, value) => Math.abs(value - ny) < Math.abs(nearest - ny) ? value : nearest, ys[0]);
    }

    setDetails((current) => {
      if (!current) return current;
      const next = clone(current);
      next.origin.x = nx;
      next.origin.y = ny;
      next.origin.preset = 9;
      next.origin.presetName = "Custom";
      return next;
    });
  };

  const endOriginDrag = (event) => {
    if (originDraggingRef.current) {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
    originDraggingRef.current = false;
    setOriginDragging(false);
  };

  const setCollisionMode = (mode) => {
    setDetails((current) => {
      const next = clone(current);
      next.collision.bboxMode = mode;
      if (mode === 1) {
        next.collision.left = 0;
        next.collision.top = 0;
        next.collision.right = next.width - 1;
        next.collision.bottom = next.height - 1;
      }
      return next;
    });
  };

  const setTextureToggle = (key, checked) => {
    setDetails((current) => current ? { ...clone(current), [key]: Boolean(checked) } : current);
  };

  const setTextureGroup = (groupName) => {
    setDetails((current) => current ? {
      ...clone(current),
      textureGroupId: { name: groupName, path: `texturegroups/${groupName}` }
    } : current);
  };

  const revertChanges = () => {
    if (original) setDetails(clone(original));
  };

  const toastTimer = useRef(null);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const saveChanges = async () => {
    window.clearTimeout(toastTimer.current);
    if (!details || details.name !== selectedSpriteName) return false;
    setSaving(true);
    setToast("");
    try {
      const payload = {};
      if (!original || details.playbackSpeed !== original.playbackSpeed) payload.playbackSpeed = details.playbackSpeed;
      if (!original || details.playbackSpeedType !== original.playbackSpeedType) payload.playbackSpeedType = details.playbackSpeedType;
      if (!original || JSON.stringify(details.origin) !== JSON.stringify(original.origin)) payload.origin = details.origin;
      if (!original || JSON.stringify(details.collision) !== JSON.stringify(original.collision)) payload.collision = details.collision;
      for (const [key] of textureSettingToggles) {
        if ((details[key] === true) !== (original?.[key] === true)) payload[key] = details[key] === true;
      }
      const nextGroup = textureGroupOf(details);
      const prevGroup = textureGroupOf(original);
      if (nextGroup.name !== prevGroup.name) payload.textureGroupId = nextGroup;
      if (Object.keys(payload).length === 0) return true;

      const response = await fetch(`/local/sprites/${encodeURIComponent(details.name)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json",
          ...(original?.editorRevision && { "X-GMA-Revision":original.editorRevision }) },
        body: JSON.stringify(payload)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "스프라이트 속성 저장에 실패했습니다.");
      setDetails(current => current === details ? clone(data) : current);
      setOriginal(clone(data));
      window.dispatchEvent(new CustomEvent("sprite-properties-saved", { detail: data }));
      setSelected((current) => current ? { ...current, mtime: data.mtime } : current);
      setToast("저장 완료");
      toastTimer.current = window.setTimeout(() => setToast(""), 1800);
      refresh();
    } catch (error) {
      console.error(error);
      setToast(error.message);
      toastTimer.current = window.setTimeout(() => setToast(""), 3000);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const { flush: flushSprite } = useAutoSaveResource({
    active, resourceKey: selectedSpriteName, revision: details, isDirty: hasChanges, save: saveChanges
  });
  const previewFrameUrl = details
    ? `/local/sprites/${encodeURIComponent(details.name)}/frame/${frameIndex}?v=${details.mtime}`
    : "";

  const createNameError = resourceNameError(createName, items, "스프라이트");

  const createSprite = async (event) => {
    event.preventDefault();
    if (creating || !createName || createNameError) return;
    const width = createPreset === "custom" ? Number(createWidth) : Number(createPreset);
    const height = createPreset === "custom" ? Number(createHeight) : Number(createPreset);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048) {
      showToast("크기는 1~2048 사이의 정수여야 합니다.");
      return;
    }
    setCreating(true);
    try {
      const response = await fetch("/local/sprites/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName,
          width,
          height,
          folderPath: createFolder || ""
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "스프라이트 생성에 실패했습니다.");
      setCreateModal(null);
      setCreateName("");
      explorerRef.current?.expandFolderPath(data.sprite.folderPath);
      await loadSprites(true);
      const detailResponse = await fetch(`/local/sprites/${encodeURIComponent(data.sprite.name)}`);
      if (detailResponse.ok) {
        const detail = await detailResponse.json();
        setSelected({ name: detail.name, folder: detail.folder, folderPath: detail.folderPath, width: detail.width, height: detail.height, frameCount: detail.frameCount, mtime: detail.mtime });
        openSpriteEditor?.(detail);
      }
      void loadProjectSymbols(true);
      showToast(`"${data.sprite.name}" 스프라이트를 생성했습니다.`);
    } catch (error) {
      console.error(error);
      showToast(error.message);
    } finally {
      setCreating(false);
    }
  };

  const duplicateSprite = async (item, newName) => {
    const data = await explorerRequest("/local/sprites/duplicate", { sourceName: item.name, newName });
    await loadSprites(true);
    const detailResponse = await fetch("/local/sprites/" + encodeURIComponent(data.sprite.name));
    if (detailResponse.ok) {
      const detail = await detailResponse.json();
      setSelected({ name: detail.name, folder: detail.folder, folderPath: detail.folderPath, width: detail.width, height: detail.height, frameCount: detail.frameCount, mtime: detail.mtime });
      openSpriteEditor?.(detail);
    }
    void loadProjectSymbols(true);
    showToast('"' + data.sprite.name + '" 스프라이트를 복제했습니다.');
  };

  const deleteSprite = async (item) => {
    const data = await explorerRequest("/local/sprites/delete", { name: item.name });
    if (selected?.name === item.name) clearSelection();
    await loadSprites(true);
    void loadProjectSymbols(true);
    showToast('"' + data.name + '" 스프라이트를 삭제했습니다.');
  };

  const importDroppedImages = async (fileList, targetFolder = "") => {
    if (importingDropRef.current) return;
    const files = Array.from(fileList || []).filter(isImageFile);
    if (!files.length) {
      showToast("이미지 파일(PNG, JPG, WebP, GIF, BMP, SVG)만 드롭할 수 있습니다.");
      return;
    }
    importingDropRef.current = true;
    setImportingDrop(true);
    const usedLower = new Set(items.map((item) => item.name.toLowerCase()));
    const created = [];
    const errors = [];
    let lastCreatedName = "";
    try {
      for (const file of files) {
        try {
          const { width, height, resized, dataUrl } = await decodeDroppedImageToPng(file);
          const base = sanitizeDroppedSpriteBase(file.name);
          let createdSprite = null;
          let attempts = 0;
          while (!createdSprite && attempts < 50) {
            attempts += 1;
            const candidate = pickUniqueSpriteName(base, usedLower);
            const createRes = await fetch("/local/sprites/create", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: candidate, width, height, folderPath: targetFolder || "" })
            });
            const createData = await createRes.json().catch(() => ({}));
            if (createRes.status === 409) {
              usedLower.add(candidate.toLowerCase());
              continue;
            }
            if (!createRes.ok) throw new Error(createData.error || `"${file.name}" 스프라이트 생성에 실패했습니다.`);
            createdSprite = createData.sprite;
            usedLower.add(createdSprite.name.toLowerCase());
          }
          if (!createdSprite) throw new Error(`"${file.name}" 사용 가능한 스프라이트 이름을 찾지 못했습니다.`);
          const frameRes = await fetch(`/local/sprites/${encodeURIComponent(createdSprite.name)}/frames`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ frames: [{ index: 0, flattenedPng: dataUrl }] })
          });
          if (!frameRes.ok) {
            const frameData = await frameRes.json().catch(() => ({}));
            await explorerRequest("/local/sprites/delete", { name: createdSprite.name }).catch(() => {});
            throw new Error(frameData.error || `"${createdSprite.name}" 이미지 저장에 실패했습니다.`);
          }
          created.push({ ...createdSprite, resized });
          lastCreatedName = createdSprite.name;
        } catch (error) {
          console.error(error);
          errors.push(error.message || `"${file.name}" 처리 실패`);
        }
      }

      if (created.length) {
        if (targetFolder) explorerRef.current?.expandFolderPath(targetFolder);
        await loadSprites(true);
        if (lastCreatedName) {
          const detailResponse = await fetch(`/local/sprites/${encodeURIComponent(lastCreatedName)}`, { cache: "no-store" });
          if (detailResponse.ok) {
            const detail = await detailResponse.json();
            setSelected({
              name: detail.name,
              folder: detail.folder,
              folderPath: detail.folderPath,
              width: detail.width,
              height: detail.height,
              frameCount: detail.frameCount,
              mtime: detail.mtime
            });
          }
        }
        void loadProjectSymbols(true);
        if (created.length === 1) {
          const item = created[0];
          const resizeNote = item.resized ? " · 2048px 이하로 축소" : "";
          const errorNote = errors.length ? ` (실패 ${errors.length}개)` : "";
          showToast(`"${item.name}" (${item.width}×${item.height}) 스프라이트를 생성했습니다.${resizeNote}${errorNote}`);
        } else {
          const resizedCount = created.filter((item) => item.resized).length;
          const resizeNote = resizedCount ? ` · ${resizedCount}개 축소` : "";
          const errorNote = errors.length ? ` · 실패 ${errors.length}개` : "";
          showToast(`${created.length}개 스프라이트를 생성했습니다.${resizeNote}${errorNote}`);
        }
      } else if (errors.length) {
        showToast(errors[0]);
      }
    } finally {
      importingDropRef.current = false;
      setImportingDrop(false);
    }
  };

  const handleDragEnterCapture = (event) => {
    if (!hasExternalFiles(event)) return;
    dragDepthRef.current += 1;
    setDragOverImage(true);
  };

  const handleDragOverCapture = (event) => {
    if (!hasExternalFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    const folderEl = event.target instanceof Element ? event.target.closest("[data-drop-folder]") : null;
    setDropTargetFolder(folderEl ? folderEl.getAttribute("data-drop-folder") : null);
  };

  const handleDragLeaveCapture = (event) => {
    if (!hasExternalFiles(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOverImage(false);
      setDropTargetFolder(null);
    }
  };

  const handleDropCapture = (event) => {
    if (!hasExternalFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const folderEl = event.target instanceof Element ? event.target.closest("[data-drop-folder]") : null;
    const explicitFolder = folderEl ? folderEl.getAttribute("data-drop-folder") : null;
    const fallbackFolder = folder && folder !== "미분류" ? folder : "";
    const targetFolder = explicitFolder !== null ? explicitFolder : fallbackFolder;
    dragDepthRef.current = 0;
    setDragOverImage(false);
    setDropTargetFolder(null);
    void importDroppedImages(event.dataTransfer.files, targetFolder);
  };

  const exportSpriteFrame = async () => {
    if (!details || !frameCount) return;
    try {
      const url = `/local/sprites/${encodeURIComponent(details.name)}/frame/${frameIndex}?v=${details.mtime}`;
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("스프라이트 이미지를 불러오지 못했습니다.");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const filename = frameCount > 1 ? `${details.name}_${frameIndex}.png` : `${details.name}.png`;
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      showToast(`"${filename}" 내보냈습니다.`);
    } catch (error) {
      console.error(error);
      showToast(error.message || "이미지 내보내기에 실패했습니다.");
    }
  };

  const makeTransparentPngDataUrl = (width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.toDataURL("image/png");
  };

  const importSpriteImage = async (file) => {
    if (!details || importingImage || !isImageFile(file)) {
      if (file && !isImageFile(file)) {
        showToast("이미지 파일(PNG, JPG, WebP, GIF, BMP, SVG)만 불러올 수 있습니다.");
      }
      return;
    }
    setImportingImage(true);
    try {
      const { width, height, resized, dataUrl } = await decodeDroppedImageToPng(file);
      const layerRes = await fetch(`/local/sprites/${encodeURIComponent(details.name)}/editor-layers`, { cache: "no-store" });
      if (!layerRes.ok) throw new Error("스프라이트 레이어 정보를 불러오지 못했습니다.");
      const layerInfo = await layerRes.json();
      const meta = layerInfo.metadata || details;
      const nativeLayers = Array.isArray(layerInfo.nativeLayers) ? layerInfo.nativeLayers : [];
      const frameIds = Array.isArray(layerInfo.frames) ? layerInfo.frames.map((frame) => frame.frameId) : (meta.frameIds || []);
      const targetIndex = Math.min(frameIndex, Math.max(0, frameIds.length - 1));
      const sameSize = width === meta.width && height === meta.height;

      if (!sameSize && frameIds.length > 1) {
        showToast(`다중 프레임 스프라이트는 현재 크기(${meta.width}×${meta.height})와 같은 이미지만 교체할 수 있습니다.`);
        return;
      }

      if (nativeLayers.length > 1) {
        const ok = window.confirm("다중 레이어 스프라이트입니다. 현재 프레임의 레이어를 새 이미지로 교체할까요?");
        if (!ok) return;
      }

      const payload = {
        frames: [{
          index: sameSize ? targetIndex : 0,
          frameId: frameIds[sameSize ? targetIndex : 0],
          flattenedPng: dataUrl
        }]
      };

      if (!sameSize) {
        const originPreset = Number(meta.origin?.preset ?? 0);
        const presetPos = originPreset < 9 ? originForPreset(originPreset, width, height) : null;
        const nextOrigin = {
          preset: originPreset,
          x: presetPos ? presetPos[0] : Math.min(width, Math.max(0, Math.round((meta.origin?.x ?? 0) * width / Math.max(1, meta.width)))),
          y: presetPos ? presetPos[1] : Math.min(height, Math.max(0, Math.round((meta.origin?.y ?? 0) * height / Math.max(1, meta.height))))
        };
        const bboxMode = Number(meta.collision?.bboxMode ?? 0);
        const nextCollision = bboxMode === 1
          ? { ...meta.collision, left: 0, top: 0, right: width - 1, bottom: height - 1 }
          : {
              ...meta.collision,
              left: Math.min(width - 1, Math.max(0, meta.collision?.left ?? 0)),
              top: Math.min(height - 1, Math.max(0, meta.collision?.top ?? 0)),
              right: Math.min(width - 1, Math.max(0, meta.collision?.right ?? width - 1)),
              bottom: Math.min(height - 1, Math.max(0, meta.collision?.bottom ?? height - 1))
            };
        payload.baseFrameIds = frameIds;
        payload.width = width;
        payload.height = height;
        payload.properties = {
          playbackSpeed: meta.playbackSpeed,
          playbackSpeedType: meta.playbackSpeedType,
          origin: nextOrigin,
          collision: nextCollision
        };
      }

      if (nativeLayers.length > 1) {
        const blankPng = makeTransparentPngDataUrl(width, height);
        payload.nativeFrames = [{
          index: sameSize ? targetIndex : 0,
          frameId: frameIds[sameSize ? targetIndex : 0],
          layers: nativeLayers.map((layer, idx) => ({
            id: layer.id,
            base64: idx === 0 ? dataUrl : blankPng
          }))
        }];
      }

      const saveRes = await fetch(`/local/sprites/${encodeURIComponent(details.name)}/frames`, {
        method: "PUT",
        headers: { "Content-Type": "application/json",
          ...(original?.editorRevision && { "X-GMA-Revision":original.editorRevision }) },
        body: JSON.stringify(payload)
      });
      const saveData = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok) throw new Error(saveData.error || "이미지 불러오기에 실패했습니다.");

      const savedSprite = saveData.sprite || { ...details, width, height, mtime: saveData.cacheVersion || Date.now() };
      imageVersionsRef.current.set(details.name, savedSprite.mtime);
      setDetails(clone(savedSprite));
      setOriginal(clone(savedSprite));
      setSelected((current) => current?.name === details.name
        ? { ...current, width: savedSprite.width, height: savedSprite.height, frameCount: savedSprite.frameCount, mtime: savedSprite.mtime }
        : current);
      setItems((current) => current.map((item) => item.name === details.name
        ? { ...item, width: savedSprite.width, height: savedSprite.height, hasPreview: true, mtime: savedSprite.mtime }
        : item));
      window.dispatchEvent(new CustomEvent("sprite-saved", { detail: savedSprite }));
      const resizeNote = resized ? " · 2048px 이하로 축소" : "";
      showToast(`"${details.name}" 이미지 불러오기 완료 (${width}×${height})${resizeNote}`);
    } catch (error) {
      console.error(error);
      showToast(error.message || "이미지 불러오기에 실패했습니다.");
    } finally {
      setImportingImage(false);
    }
  };

  const currentTextureGroup = details ? textureGroupOf(details).name : "Default";
  const textureGroupOptions = textureGroups.includes(currentTextureGroup)
    ? textureGroups
    : [currentTextureGroup, ...textureGroups];

  const thumbSize = thumbnailSize === "small" ? 22 : thumbnailSize === "large" ? 40 : 30;
  const renderItemIcon = useCallback((item) => <SpriteThumbnail item={item} size={thumbSize} />, [thumbSize]);

  const resolvedDropFolder = dropTargetFolder !== null ? dropTargetFolder : (folder && folder !== "미분류" ? folder : "");

  return (
    <div
      className="relative h-full min-h-0"
      onDragEnterCapture={handleDragEnterCapture}
      onDragOverCapture={handleDragOverCapture}
      onDragLeaveCapture={handleDragLeaveCapture}
      onDropCapture={handleDropCapture}
    >
      <ResourceExplorerTree
        ref={explorerRef}
        storageKey="gm-sprite-expanded-folders"
        resourceType="sprite"
        resourceLabel="스프라이트"
        items={items}
        folders={folders}
        folderCounts={folderCounts}
        selectedName={selected?.name}
        selectedItem={selected}
        onSelect={setSelected}
        onOpenItem={openSpriteEditor}
        onOpenCreateModal={openCreateModal}
        onDuplicate={duplicateSprite}
        onDelete={deleteSprite}
        onCreateFolder={createFolderResource}
        onDeleteFolder={deleteFolderResource}
        onLoadFolderContents={readSpriteFolderContents}
        onMove={moveExplorerItem}
        onFilterChange={onFilterChange}
        onNotice={showToast}
        loading={loading}
        renderItemIcon={renderItemIcon}
        renderDeleteIcon={(item) => <SpriteThumbnail item={item} size={64} preview />}
        renderDeleteDetails={(item) => <SpriteDeleteReferences item={item} />}
        renderItemMeta={renderItemMeta}
        toolbar={<>
          <div className="ml-1 shrink-0 text-xs text-[#9E9E9E]">{items.length} / {total} sprites</div>
          <div className="ml-auto flex items-center gap-1">
            {["small", "medium", "large"].map((size) => (
              <button key={size} type="button" onClick={() => setThumbnailSize(size)}
                className={`h-8 rounded-[3px] border px-2 text-[11px] ${thumbnailSize === size ? "border-[#36A364] bg-[#333333] text-[#DCDCDC]" : "border-[#424242] bg-[#282828] text-[#9E9E9E]"}`}>
                {size === "small" ? "소" : size === "medium" ? "중" : "대"}
              </button>
            ))}
            <button type="button" onClick={refresh} className="secondary-button !min-h-8 !px-2" title="새로고침"><RefreshCw size={14} /> 새로고침</button>
          </div>
        </>}
        listFooter={<div ref={sentinelRef} className="h-10">{loading && <div className="grid h-10 place-items-center text-xs text-[#9E9E9E]">로딩 중...</div>}</div>}
      >
        {selected && (
          <aside className="relative ml-2 flex w-[340px] shrink-0 flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#282828]">
            <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-[#141414] px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-bold" title={selected.name}>{details?.name || selected.name}</div>
                <div className="truncate text-[9px] text-[#9E9E9E]" title={details?.folder}>{details ? `${details.folder} · ${details.width}×${details.height} px · ${details.frameCount}f` : "속성 불러오는 중"}</div>
              </div>
              <OpenFloatingButton primary onClick={() => openSpriteEditor?.(details)}/>
              {details?.frameIds?.length > 0 && <span className="shrink-0 text-[10px] text-[#9E9E9E]">{frameIndex + 1}/{details.frameIds.length}</span>}
            </header>

            {details ? (
              <>
                <div ref={canvasRef} className="relative flex h-[220px] shrink-0 items-center justify-center overflow-hidden border-b border-[#141414] bg-[#161616]">
                  {frameCount > 0 && (
                    <div
                      className={`sprite-preview-wrapper relative shrink-0 ${originDragging ? "cursor-grabbing" : showOrigin ? "cursor-grab" : ""}`}
                      style={{ width: `${renderedWidth}px`, height: `${renderedHeight}px`, outline: "1px solid rgba(255,255,255,0.12)", touchAction: "none" }}
                      onPointerDown={(event) => {
                        if (!showOrigin) return;
                        moveOriginFromPointer(event, true);
                      }}
                      onPointerMove={(event) => moveOriginFromPointer(event, false)}
                      onPointerUp={endOriginDrag}
                      onPointerCancel={endOriginDrag}
                    >
                      <img src={previewFrameUrl} alt={`${details.name} frame ${frameIndex + 1}`}
                        className="absolute inset-0 block" style={{ width: `${renderedWidth}px`, height: `${renderedHeight}px`, imageRendering: "pixelated" }} />
                      {showOrigin && (
                        <svg className="pointer-events-none absolute inset-0 z-20" width={renderedWidth} height={renderedHeight} viewBox={`0 0 ${renderedWidth} ${renderedHeight}`}>
                          <g style={{ color: "#FF8A34" }}>
                            <line x1={details.origin.x * scale - 7} y1={details.origin.y * scale} x2={details.origin.x * scale + 7} y2={details.origin.y * scale} stroke="#FF8A34" strokeWidth="1.5" />
                            <line x1={details.origin.x * scale} y1={details.origin.y * scale - 7} x2={details.origin.x * scale} y2={details.origin.y * scale + 7} stroke="#FF8A34" strokeWidth="1.5" />
                            <circle cx={details.origin.x * scale} cy={details.origin.y * scale} r="3" fill="#1B1B1B" stroke="#FFB15C" strokeWidth="1.5" />
                          </g>
                        </svg>
                      )}
                      {showOrigin && originDragging && (
                        <div
                          className="pointer-events-none absolute z-30 rounded-[2px] border border-[#6A6A6A] bg-[#202020] px-1 py-0.5 text-[9px] leading-none text-[#F2F2F2]"
                          style={{
                            left: `${Math.min(renderedWidth - 44, Math.max(2, details.origin.x * scale + 8))}px`,
                            top: `${Math.min(renderedHeight - 18, Math.max(2, details.origin.y * scale - 18))}px`
                          }}
                        >
                          {details.origin.x}, {details.origin.y}
                        </div>
                      )}
                      {showCollision && (
                        <svg className="pointer-events-none absolute inset-0 z-20" width={renderedWidth} height={renderedHeight} viewBox={`0 0 ${renderedWidth} ${renderedHeight}`}>
                          {(() => {
                            const c = details.collision;
                            const x = c.left * scale;
                            const y = c.top * scale;
                            const w = Math.max(1, c.right - c.left + 1) * scale;
                            const h = Math.max(1, c.bottom - c.top + 1) * scale;
                            const precise = c.collisionKind === 0 || c.collisionKind === 4;
                            const common = { fill: "rgba(52,199,89,0.25)", stroke: "#34C759", strokeWidth: 1, strokeDasharray: precise ? "3 2" : undefined };
                            if (c.collisionKind === 2) return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />;
                            if (c.collisionKind === 3) return <polygon points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`} {...common} />;
                            return <rect x={x} y={y} width={w} height={h} {...common} />;
                          })()}
                        </svg>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[#141414] px-2">
                  {["1", "2", "4", "8", "Fit"].map((value) => (
                    <button key={value} type="button" onClick={() => setZoom(value)}
                      className={`h-7 rounded-[3px] border px-1.5 text-[10px] ${zoom === value ? "border-[#36A364] bg-[#333333]" : "border-[#424242] bg-[#282828] text-[#9E9E9E]"}`}>
                      {value === "Fit" ? "Fit" : `${value}x`}
                    </button>
                  ))}
                  <button type="button" onClick={() => setPlaying((current) => !current)} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333]" title={playing ? "일시정지" : "재생"}>
                    {playing ? <Pause size={13} /> : <Play size={13} />}
                  </button>
                  <button type="button" onClick={() => setFrameIndex((current) => frameCount ? (current - 1 + frameCount) % frameCount : 0)} className="grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333]" title="이전 프레임"><ChevronLeft size={13} /></button>
                  <button type="button" onClick={() => setFrameIndex((current) => frameCount ? (current + 1) % frameCount : 0)} className="grid h-7 w-7 place-items-center rounded-[3px] border border-[#424242] bg-[#333333]" title="다음 프레임"><ChevronRight size={13} /></button>
                </div>

                <div className="flex h-8 shrink-0 items-center gap-3 border-b border-[#141414] px-3">
                  <label className="flex items-center gap-1 text-[10px] text-[#9E9E9E]"><input type="checkbox" checked={showOrigin} onChange={(event) => setShowOrigin(event.target.checked)} /> 원점 표시</label>
                  <label className="flex items-center gap-1 text-[10px] text-[#9E9E9E]"><input type="checkbox" checked={showCollision} onChange={(event) => setShowCollision(event.target.checked)} /> 충돌 박스</label>
                  {frameCount > 1 && <input type="range" min="0" max={frameCount - 1} value={frameIndex} onChange={(event) => setFrameIndex(Number(event.target.value))} className="ml-auto max-w-[90px]" />}
                </div>

                <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[#141414] px-2">
                  <input ref={importInputRef} type="file" accept="image/*" hidden onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void importSpriteImage(file);
                  }} />
                  <button type="button" disabled={importingImage || saving} onClick={() => importInputRef.current?.click()}
                    className="flex h-7 flex-1 items-center justify-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[10px] text-[#DCDCDC] hover:bg-[#3D3D3D] disabled:opacity-50"
                    title="이미지 파일로 현재 스프라이트 프레임 교체">
                    {importingImage ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} 이미지 불러오기
                  </button>
                  <button type="button" disabled={!frameCount || importingImage} onClick={() => void exportSpriteFrame()}
                    className="flex h-7 flex-1 items-center justify-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[10px] text-[#DCDCDC] hover:bg-[#3D3D3D] disabled:opacity-50"
                    title="현재 프레임을 PNG 파일로 내보내기">
                    <Download size={12} /> 내보내기
                  </button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-2 text-[10px]">
                  <CompactSection title="Animation">
                    <label className="compact-label">Speed
                      <DeferredInput className="compact-input" numeric step="0.001" value={details.playbackSpeed} onCommit={(rawValue) => updateNumber("playbackSpeed", rawValue)} />
                    </label>
                    <label className="compact-label">Type
                      <select className="compact-input" value={details.playbackSpeedType} onChange={(event) => setDetails((current) => ({ ...clone(current), playbackSpeedType: Number(event.target.value) }))}>
                        <option value="0">FPS</option><option value="1">Frames/Game Frame</option>
                      </select>
                    </label>
                  </CompactSection>

                  <CompactSection title="Origin">
                    <label className="compact-label col-span-2">Preset
                      <select className="compact-input" value={details.origin.preset} onChange={(event) => setOriginPreset(Number(event.target.value))}>
                        {originPresets.map((label, index) => <option key={label} value={index}>{label}</option>)}
                      </select>
                    </label>
                    <label className="compact-label">X
                      <DeferredInput className="compact-input" numeric value={details.origin.x} onCommit={(rawValue) => updateNumber("origin.x", rawValue)} />
                    </label>
                    <label className="compact-label">Y
                      <DeferredInput className="compact-input" numeric value={details.origin.y} onCommit={(rawValue) => updateNumber("origin.y", rawValue)} />
                    </label>
                  </CompactSection>

                  <CompactSection title="Texture Settings">
                    {textureSettingToggles.map(([key, label]) => (
                      <label key={key} className="col-span-2 flex cursor-pointer items-center justify-between gap-2 py-[1px] text-[10px] text-[#DCDCDC]">
                        <span>{label}</span>
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 cursor-pointer accent-[#36A364]"
                          checked={details[key] === true}
                          onChange={(event) => setTextureToggle(key, event.target.checked)}
                        />
                      </label>
                    ))}
                    <label className="compact-label col-span-2 mt-0.5">Group
                      <select
                        className="compact-input"
                        value={currentTextureGroup}
                        onChange={(event) => setTextureGroup(event.target.value)}
                      >
                        {textureGroupOptions.map((groupName) => (
                          <option key={groupName} value={groupName}>{groupName}</option>
                        ))}
                      </select>
                    </label>
                  </CompactSection>

                  <CompactSection title="Collision Mask">
                    <label className="compact-label">Mode
                      <select className="compact-input" value={details.collision.bboxMode} onChange={(event) => setCollisionMode(Number(event.target.value))}>
                        {bboxLabels.map((label, index) => <option key={label} value={index}>{label}</option>)}
                      </select>
                    </label>
                    <label className="compact-label">Type
                      <select className="compact-input" value={details.collision.collisionKind} onChange={(event) => setDetails((current) => ({ ...clone(current), collision: { ...current.collision, collisionKind: Number(event.target.value) } }))}>
                        {collisionLabels.map((label, index) => <option key={label} value={index}>{label}</option>)}
                      </select>
                    </label>
                    {[
                      ["left", "Left"], ["top", "Top"], ["right", "Right"], ["bottom", "Bottom"]
                    ].map(([key, label]) => (
                      <label key={key} className="compact-label">{label}
                        <DeferredInput className="compact-input" numeric disabled={details.collision.bboxMode !== 2}
                          value={details.collision[key]} onCommit={(rawValue) => updateNumber(`collision.${key}`, rawValue)} />
                      </label>
                    ))}
                    <label className="compact-label col-span-2">Tolerance
                      <DeferredInput className="compact-input" numeric min="0" max="255" value={details.collision.tolerance} onCommit={(rawValue) => updateNumber("collision.tolerance", rawValue)} />
                    </label>
                  </CompactSection>

                  <button type="button" onClick={() => attachSpriteToAgent?.(details)} className="secondary-button !min-h-7 w-full !py-1 text-[10px]">
                    <Bot size={12} /> Project Agent에 첨부
                  </button>
                </div>

                {hasChanges && (
                  <div className="flex h-10 shrink-0 items-center gap-2 border-t border-[#141414] bg-[#252525] px-2">
                    <span className="mr-auto text-[10px] font-bold text-[#F0C27B]">변경사항 있음</span>
                    <button type="button" onClick={revertChanges} className="secondary-button !min-h-7 !px-2 !py-1 text-[10px]" disabled={saving}>되돌리기</button>
                    <button type="button" onClick={flushSprite} className="primary-button !min-h-7 !px-3 !py-1 text-[10px]" disabled={saving}>
                      {saving ? <Loader2 size={12} className="animate-spin" /> : null} 저장
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="grid flex-1 place-items-center text-xs text-[#9E9E9E]">속성 불러오는 중...</div>
            )}
          </aside>
        )}
      </ResourceExplorerTree>

      {createModal && (
        <ResourceExplorerDialog title="새 스프라이트" action="생성" busy={creating} disabled={!createName || Boolean(createNameError)}
          onClose={() => setCreateModal(null)} onSubmit={createSprite}>
            <div className="space-y-4">
              <label className="block">
                <span className="field-label mb-1.5">스프라이트 이름</span>
                <input data-explorer-focus className="field h-9" value={createName} onChange={(event) => setCreateName(event.target.value)} placeholder="sprNewSprite" />
                {createNameError && <div className="mt-1 text-[10px] text-[#FF9C9C]">{createNameError}</div>}
              </label>

              <div>
                <span className="field-label mb-1.5">크기 프리셋</span>
                <div className="grid grid-cols-5 gap-1.5">
                  {["16", "32", "64", "128", "custom"].map((preset) => (
                    <button key={preset} type="button" onClick={() => setCreatePreset(preset)} className={`h-8 rounded-[3px] border text-[10px] ${createPreset === preset ? "border-[#36A364] bg-[#2D3D34] text-[#DCDCDC]" : "border-[#464646] bg-[#333333] text-[#AFAFAF]"}`}>
                      {preset === "custom" ? "직접 입력" : `${preset}×${preset}`}
                    </button>
                  ))}
                </div>
              </div>

              {createPreset === "custom" && (
                <div className="grid grid-cols-2 gap-3">
                  <label>
                    <span className="field-label mb-1.5">너비</span>
                    <DeferredInput numeric min="1" max="2048" className="field h-9" value={createWidth} onCommit={(rawValue) => setCreateWidth(rawValue)} />
                  </label>
                  <label>
                    <span className="field-label mb-1.5">높이</span>
                    <DeferredInput numeric min="1" max="2048" className="field h-9" value={createHeight} onCommit={(rawValue) => setCreateHeight(rawValue)} />
                  </label>
                </div>
              )}

              <label className="block">
                <span className="field-label mb-1.5">폴더</span>
                <select className="field h-9" value={createFolder} onChange={(event) => setCreateFolder(event.target.value)}>
                  {createModal.folderOptions.map((folderName) => (
                    <option key={folderName || "root"} value={folderName}>{folderName || "(루트)"}</option>
                  ))}
                </select>
              </label>
            </div>
        </ResourceExplorerDialog>
      )}

      {(dragOverImage || importingDrop) && (
        <div className="pointer-events-none absolute inset-2 z-[10050] grid place-items-center rounded-[6px] border-2 border-dashed border-[#5CD68D] bg-[#16261E]/88 text-center text-xs text-[#DCEEE4]">
          <div>
            <div className="flex items-center justify-center gap-2 text-sm font-semibold text-[#5CD68D]">
              {importingDrop && <Loader2 size={15} className="animate-spin" />}
              <span>{importingDrop ? "이미지로 스프라이트 생성 중..." : "이미지를 여기에 놓아 스프라이트 생성"}</span>
            </div>
            <div className="mt-1 text-[11px] text-[#B8D5C5]">
              {importingDrop
                ? "원본 크기에 맞춰 스프라이트를 만들고 있습니다."
                : `원본 크기 그대로 생성 · 저장 폴더: ${resolvedDropFolder || "(루트)"}`}
            </div>
            {!importingDrop && (
              <div className="mt-0.5 text-[10px] text-[#95B8A5]">PNG, JPG, WebP, GIF, BMP, SVG 지원 (여러 장 동시 가능)</div>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-4 right-4 z-[10060] rounded-[3px] border border-[#36A364] bg-[#252525] px-3 py-2 text-[11px] text-[#DCDCDC] shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

function CompactSection({ title, children }) {
  return (
    <section className="mb-1.5 rounded-[3px] border border-[#3A3A3A] bg-[#252525] p-1.5">
      <h4 className="mb-1 text-[9px] font-bold tracking-[0.12em] text-[#5CD68D]">{title}</h4>
      <div className="grid grid-cols-2 gap-1.5">{children}</div>
    </section>
  );
}
