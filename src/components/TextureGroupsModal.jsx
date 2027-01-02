import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  Search,
  Trash2,
  Type,
  X
} from "lucide-react";

const FORMAT_OPTIONS = [
  { value: "bz2", label: "BZ2 + QOI" },
  { value: "qoi", label: "QOI" },
  { value: "png", label: "PNG" }
];

const LOAD_TYPE_OPTIONS = [
  { value: "default", label: "Default" },
  { value: "dynamicpages", label: "Dynamic Pages" }
];

const KIND_META = {
  sprite: { label: "Sprites", icon: ImageIcon },
  tileset: { label: "Tilesets", icon: Grid3X3 },
  font: { label: "Fonts", icon: Type }
};

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function settingsDraftFrom(group) {
  return {
    isScaled: group.isScaled !== false,
    autocrop: group.autocrop !== false,
    mipsToGenerate: Number(group.mipsToGenerate) || 0,
    border: Number.isInteger(Number(group.border)) ? Number(group.border) : 2,
    groupParent: group.groupParent?.name || "",
    compressFormat: group.compressFormat || "bz2",
    loadType: group.loadType || "default",
    directory: group.directory || "",
    customOptions: group.customOptions || "",
    targets: group.targets ?? -1
  };
}

function isSameDraft(a, b) {
  if (!a || !b) return true;
  return (
    a.isScaled === b.isScaled &&
    a.autocrop === b.autocrop &&
    Number(a.mipsToGenerate) === Number(b.mipsToGenerate) &&
    Number(a.border) === Number(b.border) &&
    a.groupParent === b.groupParent &&
    a.compressFormat === b.compressFormat &&
    a.loadType === b.loadType &&
    a.directory === b.directory &&
    a.customOptions === b.customOptions &&
    Number(a.targets) === Number(b.targets)
  );
}

function invalidParentNames(groups, selfName) {
  const blocked = new Set([selfName]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of groups) {
      if (!blocked.has(g.name) && g.groupParent?.name && blocked.has(g.groupParent.name)) {
        blocked.add(g.name);
        changed = true;
      }
    }
  }
  return blocked;
}

async function apiJson(url, options) {
  const res = await fetch(url, {
    cache: "no-store",
    headers: options?.body ? { "Content-Type": "application/json" } : undefined,
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
}

export default function TextureGroupsModal({ open, onClose }) {
  const [groups, setGroups] = useState([]);
  const [assets, setAssets] = useState([]);
  const [defaultGroup, setDefaultGroup] = useState("Default");
  const [selectedName, setSelectedName] = useState("Default");
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [assetFilter, setAssetFilter] = useState("");
  const [selectedAssetKey, setSelectedAssetKey] = useState("");
  const [moveTargetGroup, setMoveTargetGroup] = useState("");
  const [collapsed, setCollapsed] = useState({ sprite: false, tileset: false, font: false });

  // Inline create / rename prompt
  const [nameDialog, setNameDialog] = useState(null); // { mode: 'create'|'duplicate'|'rename', value: string }
  // Add Asset picker
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerKind, setPickerKind] = useState("all");
  const [pickerSelected, setPickerSelected] = useState(() => new Set());

  const load = useCallback(async (preferredName) => {
    setLoading(true);
    setError("");
    try {
      const data = await apiJson("/local/texture-groups");
      const nextGroups = Array.isArray(data.groups) ? data.groups : [];
      const def = data.defaultGroup || "Default";
      setDefaultGroup(def);
      setGroups(nextGroups);
      setAssets(Array.isArray(data.assets) ? data.assets : []);
      setSelectedName((prev) => {
        const want = preferredName ?? prev;
        if (nextGroups.some((g) => g.name === want)) return want;
        return nextGroups[0]?.name || def;
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setMessage("");
    setError("");
    setPickerOpen(false);
    setNameDialog(null);
    setSelectedAssetKey("");
    setMoveTargetGroup("");
    void load();
  }, [open, load]);

  const currentGroup = useMemo(
    () => groups.find((g) => g.name === selectedName) || groups[0] || null,
    [groups, selectedName]
  );

  useEffect(() => {
    if (currentGroup) setDraft(settingsDraftFrom(currentGroup));
    else setDraft(null);
  }, [currentGroup]);

  const dirty = useMemo(() => {
    if (!currentGroup || !draft) return false;
    return !isSameDraft(settingsDraftFrom(currentGroup), draft);
  }, [currentGroup, draft]);

  const groupAssets = useMemo(() => {
    if (!currentGroup) return [];
    const q = assetFilter.trim().toLowerCase();
    return assets.filter(
      (a) =>
        a.textureGroup === currentGroup.name &&
        (!q || a.name.toLowerCase().includes(q))
    );
  }, [assets, currentGroup, assetFilter]);

  const allGroupAssets = useMemo(
    () => (currentGroup ? assets.filter((a) => a.textureGroup === currentGroup.name) : []),
    [assets, currentGroup]
  );

  const summary = useMemo(() => {
    let bytes = 0;
    let pixels = 0;
    let for3d = 0;
    for (const a of allGroupAssets) {
      bytes += a.estimatedBytes || 0;
      pixels += a.estimatedPixels || 0;
      if (a.for3d) for3d++;
    }
    return { count: allGroupAssets.length, bytes, pixels, for3d };
  }, [allGroupAssets]);

  const groupedAssets = useMemo(() => {
    const map = { sprite: [], tileset: [], font: [] };
    for (const a of groupAssets) {
      if (map[a.kind]) map[a.kind].push(a);
    }
    return map;
  }, [groupAssets]);

  const previewItems = useMemo(
    () => allGroupAssets.filter((a) => a.thumbUrl && !a.for3d),
    [allGroupAssets]
  );

  const selectedAsset = useMemo(
    () => (selectedAssetKey ? allGroupAssets.find((a) => `${a.kind}:${a.name}` === selectedAssetKey) || null : null),
    [allGroupAssets, selectedAssetKey]
  );

  const otherGroups = useMemo(
    () => (currentGroup ? groups.filter((g) => g.name !== currentGroup.name) : []),
    [groups, currentGroup]
  );

  useEffect(() => {
    if (!selectedAsset) {
      setMoveTargetGroup("");
      return;
    }
    setMoveTargetGroup((prev) =>
      otherGroups.some((g) => g.name === prev) ? prev : (otherGroups[0]?.name || "")
    );
  }, [selectedAsset, otherGroups]);

  const availableForPicker = useMemo(() => {
    if (!currentGroup) return [];
    const q = pickerQuery.trim().toLowerCase();
    return assets.filter(
      (a) =>
        a.textureGroup !== currentGroup.name &&
        (pickerKind === "all" || a.kind === pickerKind) &&
        (!q || a.name.toLowerCase().includes(q) || a.textureGroup.toLowerCase().includes(q))
    );
  }, [assets, currentGroup, pickerKind, pickerQuery]);

  const blockedParents = useMemo(
    () => (currentGroup ? invalidParentNames(groups, currentGroup.name) : new Set()),
    [groups, currentGroup]
  );

  const formatOptions = useMemo(() => {
    const opts = [...FORMAT_OPTIONS];
    if (draft?.compressFormat && !opts.some((o) => o.value === draft.compressFormat)) {
      opts.push({ value: draft.compressFormat, label: draft.compressFormat });
    }
    return opts;
  }, [draft?.compressFormat]);

  const loadTypeOptions = useMemo(() => {
    const opts = [...LOAD_TYPE_OPTIONS];
    if (draft?.loadType && !opts.some((o) => o.value === draft.loadType)) {
      opts.push({ value: draft.loadType, label: draft.loadType });
    }
    return opts;
  }, [draft?.loadType]);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (dirty && !window.confirm("저장하지 않은 Texture Group 설정 변경 사항이 있습니다. 닫을까요?")) return;
    onClose();
  }, [busy, dirty, onClose]);

  useEffect(() => {
    if (!open) return;
    function onKey(event) {
      if (event.key === "Escape") {
        if (nameDialog) setNameDialog(null);
        else if (pickerOpen) setPickerOpen(false);
        else requestClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, nameDialog, pickerOpen, requestClose]);

  if (!open) return null;

  async function saveSettings() {
    if (!currentGroup || !draft || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await apiJson(`/local/texture-groups/${encodeURIComponent(currentGroup.name)}`, {
        method: "PATCH",
        body: JSON.stringify({
          settings: {
            isScaled: draft.isScaled,
            autocrop: draft.autocrop,
            mipsToGenerate: Number(draft.mipsToGenerate) || 0,
            border: Number(draft.border) || 0,
            groupParent: draft.groupParent || null,
            compressFormat: draft.compressFormat,
            loadType: draft.loadType,
            directory: draft.directory,
            customOptions: draft.customOptions,
            targets: Number(draft.targets)
          }
        })
      });
      setMessage(`"${currentGroup.name}" 설정이 저장되었습니다.`);
      await load(currentGroup.name);
      window.dispatchEvent(new CustomEvent("gma-texture-groups-changed"));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitNameDialog(event) {
    event.preventDefault();
    if (!nameDialog || busy) return;
    const name = nameDialog.value.trim();
    if (!name) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (nameDialog.mode === "rename") {
        const res = await apiJson(`/local/texture-groups/${encodeURIComponent(currentGroup.name)}`, {
          method: "PATCH",
          body: JSON.stringify({ newName: name })
        });
        setMessage(`"${currentGroup.name}" → "${name}" 이름 변경 완료 (참조 ${res.renamedAssets}개 갱신)`);
        setNameDialog(null);
        await load(name);
      } else {
        await apiJson("/local/texture-groups", {
          method: "POST",
          body: JSON.stringify({
            name,
            copyFrom: nameDialog.mode === "duplicate" ? currentGroup?.name : undefined
          })
        });
        setMessage(`"${name}" 그룹이 생성되었습니다.`);
        setNameDialog(null);
        await load(name);
      }
      window.dispatchEvent(new CustomEvent("gma-texture-groups-changed"));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteGroup() {
    if (!currentGroup || currentGroup.name === defaultGroup || busy) return;
    const ok = window.confirm(
      `"${currentGroup.name}" 그룹을 삭제할까요?\n소속된 ${summary.count}개 리소스는 "${defaultGroup}" 그룹으로 이동됩니다.`
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await apiJson(`/local/texture-groups/${encodeURIComponent(currentGroup.name)}`, {
        method: "DELETE"
      });
      setMessage(`"${currentGroup.name}" 삭제 완료 (리소스 ${res.movedAssets}개 → ${defaultGroup})`);
      await load(defaultGroup);
      window.dispatchEvent(new CustomEvent("gma-texture-groups-changed"));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function assignAssets(targetGroup, list) {
    if (!list.length || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await apiJson(`/local/texture-groups/${encodeURIComponent(targetGroup)}/assets`, {
        method: "POST",
        body: JSON.stringify({ assets: list })
      });
      setMessage(`리소스 ${res.updated.length}개를 "${targetGroup}" 그룹으로 이동했습니다.`);
      setPickerOpen(false);
      setPickerSelected(new Set());
      if (selectedAssetKey && list.some((entry) => `${entry.kind}:${entry.name}` === selectedAssetKey) && targetGroup !== currentGroup?.name) {
        setSelectedAssetKey("");
      }
      await load(currentGroup?.name);
      window.dispatchEvent(new CustomEvent("gma-texture-groups-changed"));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function handleSelectGroup(nextName) {
    if (nextName === selectedName) return;
    if (dirty && !window.confirm("저장하지 않은 설정 변경 사항을 버리고 다른 그룹으로 이동할까요?")) return;
    setSelectedName(nextName);
    setSelectedAssetKey("");
    setMessage("");
    setError("");
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#101010]/80 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Texture Groups"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div className="flex h-[min(86dvh,760px)] w-full max-w-[1040px] flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#242424] text-[#DCDCDC] shadow-2xl">
        {/* Title bar */}
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[#141414] bg-[#2A2A2A] px-3">
          <Layers size={15} className="text-[#5CD68D]" />
          <h2 className="text-[12px] font-semibold tracking-tight">Texture Groups</h2>
          <span className="text-[10px] text-[#7D7D7D]">.yyp · .yy textureGroupId 관리</span>
          <button
            type="button"
            onClick={requestClose}
            title="닫기 (Esc)"
            className="ml-auto grid h-6 w-6 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#3A3A3A] hover:text-white"
          >
            <X size={14} />
          </button>
        </div>

        {/* Group bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[#141414] bg-[#282828] px-3 py-2">
          <label className="flex items-center gap-1.5 text-[11px] text-[#9E9E9E]">
            <span>Current Group</span>
            <select
              value={currentGroup?.name || ""}
              disabled={busy || loading}
              onChange={(e) => handleSelectGroup(e.target.value)}
              className="h-7 min-w-[170px] rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
            >
              {groups.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => setNameDialog({ mode: "create", value: "" })}
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-2 text-[11px] font-medium text-white hover:bg-[#36A364] disabled:opacity-50"
          >
            <Plus size={12} /> Add New
          </button>
          <button
            type="button"
            disabled={busy || loading || !currentGroup}
            onClick={() => setNameDialog({ mode: "duplicate", value: `${currentGroup.name}_copy` })}
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[11px] hover:bg-[#3D3D3D] disabled:opacity-50"
          >
            <Copy size={12} /> 복제
          </button>
          <button
            type="button"
            disabled={busy || loading || !currentGroup || currentGroup.name === defaultGroup}
            onClick={() => setNameDialog({ mode: "rename", value: currentGroup.name })}
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] px-2 text-[11px] hover:bg-[#3D3D3D] disabled:opacity-40"
          >
            <Edit3 size={12} /> 이름 변경
          </button>
          <button
            type="button"
            disabled={busy || loading || !currentGroup || currentGroup.name === defaultGroup}
            onClick={deleteGroup}
            className="flex h-7 items-center gap-1 rounded-[3px] border border-[#613636] bg-[#3A2323] px-2 text-[11px] text-[#F2B8B8] hover:bg-[#4D2D2D] disabled:opacity-40"
          >
            <Trash2 size={12} /> 삭제
          </button>
          {(loading || busy) && <Loader2 size={14} className="ml-auto animate-spin text-[#5CD68D]" />}
        </div>

        {(error || message) && (
          <div
            role={error ? "alert" : "status"}
            className={`shrink-0 border-b px-3 py-1.5 text-[11px] ${
              error
                ? "border-[#613636] bg-[#3A2222] text-[#F2B8B8]"
                : "border-[#2F5A40] bg-[#1F3527] text-[#83DFA7]"
            }`}
          >
            {error || message}
          </div>
        )}

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[310px_1fr]">
          {/* Left: Asset tree */}
          <div className="flex min-h-0 flex-col border-b border-[#141414] bg-[#1F1F1F] md:border-b-0 md:border-r">
            <div className="flex shrink-0 items-center gap-1.5 border-b border-[#2C2C2C] p-2">
              <div className="relative flex-1">
                <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[#777]" />
                <input
                  type="search"
                  value={assetFilter}
                  onChange={(e) => setAssetFilter(e.target.value)}
                  placeholder="그룹 내 리소스 검색"
                  className="h-7 w-full rounded-[3px] border border-[#3A3A3A] bg-[#181818] pl-7 pr-2 text-[11px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
                />
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]">
              {Object.entries(KIND_META).map(([kind, meta]) => {
                const Icon = meta.icon;
                const items = groupedAssets[kind] || [];
                const isCollapsed = collapsed[kind];
                return (
                  <div key={kind} className="mb-1">
                    <button
                      type="button"
                      onClick={() => setCollapsed((prev) => ({ ...prev, [kind]: !prev[kind] }))}
                      className="flex w-full items-center gap-1 rounded-[2px] px-1.5 py-1 text-left font-semibold text-[#C8C8C8] hover:bg-[#2C2C2C]"
                    >
                      {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      <Icon size={12} className="text-[#8E8E8E]" />
                      <span>{meta.label}</span>
                      <span className="ml-auto text-[10px] font-normal text-[#7A7A7A]">{items.length}</span>
                    </button>
                    {!isCollapsed && (
                      <div className="pl-3">
                        {items.length === 0 ? (
                          <div className="px-2 py-1 text-[10px] text-[#666]">없음</div>
                        ) : (
                          items.map((item) => {
                            const key = `${item.kind}:${item.name}`;
                            const isSelected = key === selectedAssetKey;
                            return (
                              <div
                                key={key}
                                className={`group flex items-center gap-1 rounded-[2px] pr-1 ${
                                  isSelected
                                    ? "bg-[#253B2E] text-white ring-1 ring-[#3CA86B]/70"
                                    : "hover:bg-[#2D2D2D]"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => setSelectedAssetKey(key)}
                                  aria-pressed={isSelected}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-0.5 text-left"
                                >
                                  {item.thumbUrl ? (
                                    <img
                                      src={item.thumbUrl}
                                      alt=""
                                      loading="lazy"
                                      className="h-4 w-4 shrink-0 rounded-[1px] bg-[#141414] object-contain"
                                    />
                                  ) : (
                                    <span className="h-4 w-4 shrink-0" />
                                  )}
                                  <span className="min-w-0 flex-1 truncate" title={item.path}>
                                    {item.name}
                                  </span>
                                  {item.for3d && (
                                    <span
                                      title="Separate Texture Page (For3D) 활성화됨 — 실제 빌드 시 별도 페이지 사용"
                                      className="shrink-0 rounded-[2px] border border-[#3E6350] bg-[#21382B] px-1 text-[9px] text-[#83DFA7]"
                                    >
                                      3D
                                    </span>
                                  )}
                                </button>
                                {currentGroup?.name !== defaultGroup && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    title={`${defaultGroup} 그룹으로 되돌리기`}
                                    onClick={() => assignAssets(defaultGroup, [{ kind: item.kind, name: item.name }])}
                                    className="hidden shrink-0 rounded-[2px] p-0.5 text-[#9E9E9E] hover:bg-[#3F3F3F] hover:text-white group-hover:block"
                                  >
                                    <X size={11} />
                                  </button>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="shrink-0 border-t border-[#2C2C2C] p-2">
              <button
                type="button"
                disabled={busy || loading || !currentGroup}
                onClick={() => {
                  setPickerQuery("");
                  setPickerKind("all");
                  setPickerSelected(new Set());
                  setPickerOpen(true);
                }}
                className="flex h-7 w-full items-center justify-center gap-1 rounded-[3px] border border-[#424242] bg-[#333333] text-[11px] hover:bg-[#3D3D3D] disabled:opacity-50"
              >
                <Plus size={12} /> Add Asset
              </button>
            </div>
          </div>

          {/* Right: Summary + Preview grid + Group Settings */}
          <div className="flex min-h-0 flex-col overflow-y-auto bg-[#242424]">
            {/* Summary + thumbnail strip */}
            <div className="border-b border-[#141414] bg-[#1E1E1E] p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="rounded-[2px] border border-[#3A3A3A] bg-[#282828] px-2 py-0.5">
                  리소스 <strong className="text-white">{summary.count}</strong>개
                </span>
                <span className="rounded-[2px] border border-[#3A3A3A] bg-[#282828] px-2 py-0.5" title="스프라이트·타일셋 원본 기준 비압축 RGBA 추정치 (크롭·압축 전)">
                  추정 RGBA <strong className="text-white">{formatBytes(summary.bytes)}</strong>
                </span>
                {summary.for3d > 0 && (
                  <span className="rounded-[2px] border border-[#3E6350] bg-[#21382B] px-2 py-0.5 text-[#83DFA7]">
                    For3D 별도 페이지 <strong>{summary.for3d}</strong>개
                  </span>
                )}
                <span className="ml-auto text-[10px] text-[#777]">
                  실제 패킹 결과는 게임 빌드 시 gm-cli가 생성합니다.
                </span>
              </div>

              {previewItems.length === 0 ? (
                <div className="flex h-24 items-center justify-center rounded-[3px] border border-dashed border-[#363636] text-[11px] text-[#6E6E6E]">
                  미리보기할 2D 스프라이트/타일셋이 없습니다.
                </div>
              ) : (
                <div className="grid max-h-[168px] grid-cols-[repeat(auto-fill,minmax(52px,1fr))] gap-1.5 overflow-y-auto rounded-[3px] border border-[#303030] bg-[repeating-conic-gradient(#262626_0%_25%,#1f1f1f_0%_50%)_50%_/_14px_14px] p-2">
                  {previewItems.slice(0, 60).map((item) => {
                    const key = `${item.kind}:${item.name}`;
                    const isSelected = key === selectedAssetKey;
                    return (
                      <button
                        type="button"
                        key={key}
                        onClick={() => setSelectedAssetKey(key)}
                        title={`${item.name} (${item.width || 0}×${item.height || 0})`}
                        aria-pressed={isSelected}
                        className={`flex h-12 w-full items-center justify-center rounded-[2px] border p-0.5 ${
                          isSelected
                            ? "border-[#5CD68D] bg-[#253B2E]/70 ring-1 ring-[#5CD68D]"
                            : "border-[#3A3A3A]/70 bg-[#141414]/40 hover:border-[#6A6A6A]"
                        }`}
                      >
                        <img src={item.thumbUrl} alt={item.name} loading="lazy" className="max-h-full max-w-full object-contain" />
                      </button>
                    );
                  })}
                  {previewItems.length > 60 && (
                    <div className="flex h-12 items-center justify-center rounded-[2px] bg-[#2A2A2A] text-[10px] text-[#A8A8A8]">
                      +{previewItems.length - 60}
                    </div>
                  )}
                </div>
              )}

              {selectedAsset && (
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-[3px] border border-[#3CA86B]/60 bg-[#1B2620] px-2.5 py-1.5 text-[11px]">
                  {selectedAsset.thumbUrl && (
                    <img
                      src={selectedAsset.thumbUrl}
                      alt=""
                      className="h-7 w-7 shrink-0 rounded-[2px] border border-[#3A3A3A] bg-[#141414] object-contain"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-semibold text-white">{selectedAsset.name}</span>
                      <span className="shrink-0 rounded-[2px] border border-[#3A3A3A] bg-[#252525] px-1 text-[9px] text-[#AFAFAF]">
                        {KIND_META[selectedAsset.kind]?.label || selectedAsset.kind}
                      </span>
                      {selectedAsset.for3d && (
                        <span className="shrink-0 rounded-[2px] border border-[#3E6350] bg-[#21382B] px-1 text-[9px] text-[#83DFA7]">
                          For3D 별도 페이지
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-[#9E9E9E]" title={selectedAsset.path}>
                      {selectedAsset.kind === "sprite"
                        ? `${selectedAsset.width || 0}×${selectedAsset.height || 0} · ${selectedAsset.frameCount || 1}f · 추정 ${formatBytes(selectedAsset.estimatedBytes || 0)}`
                        : selectedAsset.kind === "tileset"
                          ? `타일 ${selectedAsset.tileWidth || 0}×${selectedAsset.tileHeight || 0}${selectedAsset.spriteName ? ` · ${selectedAsset.spriteName}` : ""}`
                          : `${selectedAsset.fontName || selectedAsset.name} · ${selectedAsset.size || 0}pt`}
                    </div>
                  </div>
                  {otherGroups.length > 0 && (
                    <div className="flex items-center gap-1">
                      <select
                        value={moveTargetGroup}
                        disabled={busy}
                        onChange={(e) => setMoveTargetGroup(e.target.value)}
                        aria-label="이동할 Texture Group"
                        className="h-6 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-1.5 text-[10px] text-[#DCDCDC]"
                      >
                        {otherGroups.map((g) => (
                          <option key={g.name} value={g.name}>{g.name}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={busy || !moveTargetGroup}
                        onClick={() => assignAssets(moveTargetGroup, [{ kind: selectedAsset.kind, name: selectedAsset.name }])}
                        className="h-6 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-2 text-[10px] font-medium text-white hover:bg-[#36A364] disabled:opacity-40"
                      >
                        이동
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedAssetKey("")}
                    title="선택 해제"
                    className="grid h-6 w-6 place-items-center rounded-[2px] text-[#9E9E9E] hover:bg-[#333333] hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </div>

            {/* Group settings */}
            {draft && currentGroup && (
              <div className="flex flex-1 flex-col gap-3 p-3.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <h3 className="text-[12px] font-semibold text-[#E6E6E6]">Group Settings</h3>
                  <span className="text-[10px] text-[#8E8E8E]">
                    {dirty ? "변경 사항 있음" : "저장됨"}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-x-5 gap-y-2.5 sm:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={draft.isScaled}
                        onChange={(e) => setDraft({ ...draft, isScaled: e.target.checked })}
                        className="accent-[#5CD68D]"
                      />
                      <span>Allow Scaling <small className="text-[#7A7A7A]">(isScaled)</small></span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={draft.autocrop}
                        onChange={(e) => setDraft({ ...draft, autocrop: e.target.checked })}
                        className="accent-[#5CD68D]"
                      />
                      <span>Automatically Crop <small className="text-[#7A7A7A]">(autocrop)</small></span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={draft.mipsToGenerate > 0}
                        onChange={(e) => setDraft({ ...draft, mipsToGenerate: e.target.checked ? Math.max(1, draft.mipsToGenerate || 1) : 0 })}
                        className="accent-[#5CD68D]"
                      />
                      <span>Generate mipmaps <small className="text-[#7A7A7A]">(mipsToGenerate)</small></span>
                    </label>
                    {draft.mipsToGenerate > 0 && (
                      <label className="flex items-center gap-2 pl-5 text-[#A8A8A8]">
                        <span>Mip Levels</span>
                        <input
                          type="number"
                          min={1}
                          max={16}
                          value={draft.mipsToGenerate}
                          onChange={(e) => setDraft({ ...draft, mipsToGenerate: Number(e.target.value) })}
                          className="h-7 w-20 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                        />
                      </label>
                    )}
                    <label className="flex items-center justify-between gap-2 pt-1">
                      <span>Border Size <small className="text-[#7A7A7A]">(border)</small></span>
                      <input
                        type="number"
                        min={0}
                        max={64}
                        value={draft.border}
                        onChange={(e) => setDraft({ ...draft, border: Number(e.target.value) })}
                        className="h-7 w-20 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                      />
                    </label>
                  </div>

                  <div className="flex flex-col gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[#A8A8A8]">Parent Texture Group</span>
                      <select
                        value={draft.groupParent}
                        onChange={(e) => setDraft({ ...draft, groupParent: e.target.value })}
                        className="h-7 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                      >
                        <option value="">None</option>
                        {groups
                          .filter((g) => !blockedParents.has(g.name))
                          .map((g) => (
                            <option key={g.name} value={g.name}>
                              {g.name}
                            </option>
                          ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-[#A8A8A8]">Texture Group Format</span>
                      <select
                        value={draft.compressFormat}
                        onChange={(e) => setDraft({ ...draft, compressFormat: e.target.value })}
                        className="h-7 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                      >
                        {formatOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-[#A8A8A8]">Texture Group Type</span>
                      <select
                        value={draft.loadType}
                        onChange={(e) => setDraft({ ...draft, loadType: e.target.value })}
                        className="h-7 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                      >
                        {loadTypeOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="flex flex-col gap-1">
                    <span className="text-[#A8A8A8]">Dynamic Group/Page Path</span>
                    <input
                      type="text"
                      value={draft.directory}
                      onChange={(e) => setDraft({ ...draft, directory: e.target.value })}
                      placeholder="(선택)"
                      className="h-7 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                    />
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="text-[#A8A8A8]">Custom Options</span>
                    <input
                      type="text"
                      value={draft.customOptions}
                      onChange={(e) => setDraft({ ...draft, customOptions: e.target.value })}
                      placeholder="(선택)"
                      className="h-7 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
                    />
                  </label>
                </div>

                <div className="mt-auto flex items-center gap-2 border-t border-[#323232] pt-3">
                  <span className="text-[10px] text-[#7A7A7A]">
                    Targets: {Number(draft.targets) === -1 ? "전체 플랫폼 (-1)" : String(draft.targets)}
                  </span>
                  <button
                    type="button"
                    disabled={!dirty || busy}
                    onClick={() => setDraft(settingsDraftFrom(currentGroup))}
                    className="ml-auto h-7 rounded-[3px] border border-[#424242] bg-[#333333] px-3 text-[11px] hover:bg-[#3D3D3D] disabled:opacity-40"
                  >
                    되돌리기
                  </button>
                  <button
                    type="button"
                    disabled={!dirty || busy}
                    onClick={saveSettings}
                    className="h-7 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 text-[11px] font-medium text-white hover:bg-[#36A364] disabled:opacity-40"
                  >
                    설정 저장
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline Name Dialog */}
      {nameDialog && (
        <div
          className="fixed inset-0 z-[60] grid place-items-center bg-[#080808]/70 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setNameDialog(null);
          }}
        >
          <form
            onSubmit={submitNameDialog}
            className="w-full max-w-[360px] rounded-[4px] border border-[#424242] bg-[#282828] p-4 shadow-xl"
          >
            <h3 className="mb-2 text-[13px] font-semibold">
              {nameDialog.mode === "rename"
                ? `그룹 이름 변경 (${currentGroup?.name})`
                : nameDialog.mode === "duplicate"
                  ? `그룹 복제 (${currentGroup?.name})`
                  : "새 Texture Group"}
            </h3>
            <input
              autoFocus
              required
              maxLength={64}
              pattern="[A-Za-z_][A-Za-z0-9_]*"
              placeholder="예: Stage1, UI, World3D"
              value={nameDialog.value}
              onChange={(e) => setNameDialog({ ...nameDialog, value: e.target.value })}
              className="mb-1.5 h-8 w-full rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2.5 text-[12px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
            />
            <p className="mb-3 text-[10px] text-[#8E8E8E]">영문 또는 밑줄(_)로 시작, 영문/숫자/밑줄만 허용</p>
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => setNameDialog(null)}
                className="h-7 rounded-[3px] border border-[#424242] bg-[#333333] px-3 text-[11px] hover:bg-[#3D3D3D]"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={busy || !nameDialog.value.trim()}
                className="h-7 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 text-[11px] font-medium text-white hover:bg-[#36A364] disabled:opacity-50"
              >
                확인
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Asset Picker */}
      {pickerOpen && currentGroup && (
        <div
          className="fixed inset-0 z-[60] grid place-items-center bg-[#080808]/70 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setPickerOpen(false);
          }}
        >
          <div className="flex h-[min(76dvh,560px)] w-full max-w-[520px] flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#282828] shadow-xl">
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
              <h3 className="text-[12px] font-semibold">Add Asset → {currentGroup.name}</h3>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="ml-auto grid h-6 w-6 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#3A3A3A] hover:text-white"
              >
                <X size={14} />
              </button>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 border-b border-[#333] p-2">
              <input
                type="search"
                autoFocus
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="리소스 또는 현재 그룹 검색"
                className="h-7 flex-1 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
              />
              <select
                value={pickerKind}
                onChange={(e) => setPickerKind(e.target.value)}
                className="h-7 rounded-[3px] border border-[#424242] bg-[#1E1E1E] px-2 text-[11px] text-[#DCDCDC]"
              >
                <option value="all">전체</option>
                <option value="sprite">Sprites</option>
                <option value="tileset">Tilesets</option>
                <option value="font">Fonts</option>
              </select>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]">
              {availableForPicker.length === 0 ? (
                <div className="p-4 text-center text-[#777]">이동할 수 있는 리소스가 없습니다.</div>
              ) : (
                availableForPicker.map((item) => {
                  const key = `${item.kind}:${item.name}`;
                  const checked = pickerSelected.has(key);
                  return (
                    <label
                      key={key}
                      className={`flex cursor-pointer items-center gap-2 rounded-[2px] px-2 py-1 hover:bg-[#333] ${
                        checked ? "bg-[#253B2E]" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setPickerSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(key)) next.delete(key);
                            else next.add(key);
                            return next;
                          });
                        }}
                        className="accent-[#5CD68D]"
                      />
                      {item.thumbUrl ? (
                        <img src={item.thumbUrl} alt="" loading="lazy" className="h-4 w-4 shrink-0 object-contain" />
                      ) : (
                        <span className="h-4 w-4 shrink-0" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      <span className="shrink-0 text-[10px] text-[#7E7E7E]">{item.kind}</span>
                      <span className="shrink-0 rounded-[2px] bg-[#1E1E1E] px-1.5 text-[10px] text-[#9E9E9E]">
                        {item.textureGroup}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            <div className="flex shrink-0 items-center justify-between border-t border-[#141414] bg-[#242424] px-3 py-2 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setPickerSelected((prev) => {
                    const next = new Set(prev);
                    for (const item of availableForPicker) next.add(`${item.kind}:${item.name}`);
                    return next;
                  });
                }}
                className="text-[10px] text-[#9E9E9E] hover:text-white"
              >
                검색 결과 전체 선택 ({availableForPicker.length})
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPickerOpen(false)}
                  className="h-7 rounded-[3px] border border-[#424242] bg-[#333333] px-3 hover:bg-[#3D3D3D]"
                >
                  취소
                </button>
                <button
                  type="button"
                  disabled={busy || pickerSelected.size === 0}
                  onClick={() => {
                    const chosen = [...pickerSelected].map((key) => {
                      const idx = key.indexOf(":");
                      return { kind: key.slice(0, idx), name: key.slice(idx + 1) };
                    });
                    void assignAssets(currentGroup.name, chosen);
                  }}
                  className="h-7 rounded-[3px] border border-[#3CA86B] bg-[#2D8A56] px-3 font-medium text-white hover:bg-[#36A364] disabled:opacity-40"
                >
                  배정 ({pickerSelected.size})
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
