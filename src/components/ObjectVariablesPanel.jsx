import { useLayoutEffect, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, Plus, Save, SlidersHorizontal, Trash2 } from "lucide-react";
import { TabActivity } from "../utils/tabActivity";
import { FloatingEditorRoot, useWorkspaceSave } from "../utils/useAutoSaveResource";

export const GM_VAR_TYPES = [
  { value: 0, label: "Real" },
  { value: 1, label: "Integer" },
  { value: 2, label: "String" },
  { value: 3, label: "Boolean" },
  { value: 4, label: "Expression" },
  { value: 5, label: "Asset" },
  { value: 6, label: "List" },
  { value: 7, label: "Colour" }
];

export function varTypeLabel(varType) {
  return GM_VAR_TYPES.find((item) => item.value === Number(varType))?.label ?? `Type ${varType}`;
}

function defaultValueForType(varType) {
  switch (Number(varType)) {
    case 0:
    case 1:
      return "0";
    case 3:
      return "false";
    case 7:
      return "$FFFFFFFF";
    default:
      return "";
  }
}

function cloneRow(prop, idx) {
  const name = String(prop?.name ?? "");
  return {
    _key: `${idx}:${name}:${Math.random().toString(36).slice(2, 7)}`,
    originalName: name,
    name,
    varType: Number.isInteger(Number(prop?.varType)) ? Number(prop.varType) : 0,
    value: prop?.value === undefined || prop?.value === null ? "" : String(prop.value),
    filters: Array.isArray(prop?.filters) ? prop.filters : [],
    listItems: Array.isArray(prop?.listItems) ? prop.listItems : [],
    multiselect: Boolean(prop?.multiselect),
    rangeEnabled: Boolean(prop?.rangeEnabled),
    rangeMin: Number.isFinite(Number(prop?.rangeMin)) ? Number(prop.rangeMin) : 0,
    rangeMax: Number.isFinite(Number(prop?.rangeMax)) ? Number(prop.rangeMax) : 10,
    ...(prop?.resource ? { resource: prop.resource } : {})
  };
}

function serializeForCompare(rows) {
  return JSON.stringify(
    rows.map(({ name, varType, value }) => ({ name: name.trim(), varType: Number(varType), value: String(value ?? "") }))
  );
}

export default function ObjectVariablesPanel({
  objectName,
  sprites = [],
  flushRef,
  onStatusChange,
  onCountChange,
  showNotice
}) {
  const [rows, setRows] = useState([]);
  const [savedSnapshot, setSavedSnapshot] = useState("[]");
  const [inherited, setInherited] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const expectedProperties = useRef([]);
  const rowsRef = useRef(rows);
  const dirtyRef = useRef(false);
  rowsRef.current = rows;

  const dirty = useMemo(
    () => serializeForCompare(rows) !== savedSnapshot,
    [rows, savedSnapshot]
  );
  dirtyRef.current = dirty;

  const load = useCallback(async (signal) => {
    if (!objectName) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/local/objects/${encodeURIComponent(objectName)}/variables`, {
        cache: "no-store",
        signal
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "정의된 변수를 불러오지 못했습니다.");
      if (signal?.aborted) return;
      expectedProperties.current = Array.isArray(data.properties) ? data.properties : [];
      const own = expectedProperties.current.map(cloneRow);
      setRows(own);
      setSavedSnapshot(serializeForCompare(own));
      setInherited(Array.isArray(data.inheritedProperties) ? data.inheritedProperties : []);
      onCountChange?.(own.length);
    } catch (err) {
      if (!signal?.aborted) setError(err.message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [objectName, onCountChange]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const active = useContext(TabActivity);

  const save = useCallback(async ({ silent = false } = {}) => {
    if (!objectName || saving) return false;
    if (!dirtyRef.current) return true;
    const sentSnapshot = serializeForCompare(rowsRef.current);
    setSaving(true);
    setError("");
    try {
      const payload = rowsRef.current.map((row) => ({
        originalName: row.originalName,
        name: row.name.trim(),
        varType: Number(row.varType),
        value: String(row.value ?? ""),
        filters: row.filters,
        listItems: row.listItems,
        multiselect: row.multiselect,
        rangeEnabled: row.rangeEnabled,
        rangeMin: row.rangeMin,
        rangeMax: row.rangeMax,
        ...(row.varType === 5 && row.resource ? { resource: row.resource } : {})
      }));
      const response = await fetch(`/local/objects/${encodeURIComponent(objectName)}/variables`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ properties: payload, expectedProperties: expectedProperties.current })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "정의된 변수를 저장하지 못했습니다.");
      expectedProperties.current = Array.isArray(data.properties) ? data.properties : [];
      const own = expectedProperties.current.map(cloneRow);
      // Only overwrite local rows if the user has not edited them while the PUT was in flight.
      if (serializeForCompare(rowsRef.current) === sentSnapshot) {
        setRows(own);
      }
      setSavedSnapshot(serializeForCompare(own));
      setInherited(Array.isArray(data.inheritedProperties) ? data.inheritedProperties : []);
      onCountChange?.(own.length);
      window.dispatchEvent(new CustomEvent("gma-object-variables-changed", { detail: { objectName } }));
      if (!silent) showNotice?.("정의된 변수를 저장했습니다.");
      return serializeForCompare(rowsRef.current) === sentSnapshot;
    } catch (err) {
      setError(err.message);
      if (!silent) showNotice?.(err.message);
      return false;
    } finally {
      setSaving(false);
    }
  }, [objectName, onCountChange, saving, showNotice]);

  const portal = useContext(FloatingEditorRoot);
  useLayoutEffect(() => {
    onStatusChange?.({ dirty, saving, error });
  }, [dirty, saving, error, onStatusChange]);
  useWorkspaceSave(() => save({ silent: true }), saving ? "saving" : error ? "error" : dirty ? "dirty" : "saved");

  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = () => save({ silent: true });
    return () => {
      flushRef.current = null;
    };
  }, [flushRef, save]);

  useEffect(() => {
    if (!active) return;
    function onKey(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      }
    }
    if (portal) return;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, save, portal]);

  const addVariable = () => {
    const existing = new Set(rows.map((r) => r.name.trim()));
    let n = rows.length + 1;
    let candidate = `var_${n}`;
    while (existing.has(candidate)) {
      n++;
      candidate = `var_${n}`;
    }
    setRows((prev) => [
      ...prev,
      cloneRow({ name: candidate, varType: 0, value: "0" }, prev.length)
    ]);
  };

  const updateRow = (key, patch) => {
    setRows((prev) =>
      prev.map((row) => {
        if (row._key !== key) return row;
        const next = { ...row, ...patch };
        if (Object.hasOwn(patch, "varType") && patch.varType !== row.varType) {
          if (patch.varType === 3 && !["true", "false"].includes(String(next.value).toLowerCase())) {
            next.value = "false";
          } else if (next.value === "") {
            next.value = defaultValueForType(patch.varType);
          }
          if (patch.varType !== 5) delete next.resource;
        }
        return next;
      })
    );
  };

  const removeRow = (key) => {
    setRows((prev) => prev.filter((row) => row._key !== key));
  };

  const spriteListId = `gma-obj-var-sprites-${objectName}`;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[#202020] text-[#DCDCDC]">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#141414] px-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h2 className="flex min-w-0 items-center gap-1.5 truncate text-[12px] font-bold text-[#EFEFEF]">
              <span className="shrink-0">{objectName}</span>
              <span className="shrink-0 text-[#777]">/</span>
              <SlidersHorizontal size={14} className="shrink-0 text-[#5CD68D]" />
              <span className="truncate">정의된 변수</span>
            </h2>
            {dirty && <span className="text-[13px] text-[#E7C36A]" title="저장되지 않은 변경사항">*</span>}
          </div>
        </div>
        <button
          type="button"
          onClick={addVariable}
          disabled={loading || saving}
          className="secondary-button ml-auto !h-8 !min-h-8 !px-2.5 text-[10px]"
        >
          <Plus size={13} /> 변수 추가
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={loading || saving || !dirty}
          className="primary-button !h-8 !min-h-8 !px-3 text-[10px]"
          title="Ctrl+S"
        >
          {saving ? (
            <><Loader2 size={13} className="animate-spin" /> 저장 중...</>
          ) : dirty ? (
            <><Save size={13} /> 저장 (Ctrl+S)</>
          ) : (
            <><Check size={13} /> 저장됨</>
          )}
        </button>
      </header>

      {error && (
        <div role="alert" className="shrink-0 border-b border-[#613636] bg-[#3A2222] px-3 py-1.5 text-[11px] text-[#F2B8B8]">
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="flex items-center gap-2 text-[11px] text-[#9E9E9E]">
            <Loader2 size={14} className="animate-spin text-[#5CD68D]" /> 정의된 변수 불러오는 중...
          </div>
        ) : (
          <div className="space-y-5">
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#9E9E9E]">
                  변수 정의 ({rows.length})
                </h3>
                <span className="text-[10px] text-[#777]">.yy properties (GMObjectProperty v2)</span>
              </div>

              {rows.length === 0 ? (
                <div className="rounded-[4px] border border-dashed border-[#3C3C3C] bg-[#1B1B1B] px-4 py-8 text-center text-[11px] text-[#8E8E8E]">
                  정의된 변수가 없습니다. 우측 상단 <strong className="text-[#DCDCDC]">+ 변수 추가</strong>로 추가하세요.
                </div>
              ) : (
                <div className="overflow-hidden rounded-[4px] border border-[#3A3A3A] bg-[#1B1B1B]">
                  <div className="grid grid-cols-[minmax(140px,1fr)_130px_minmax(180px,1.4fr)_36px] gap-2 border-b border-[#303030] bg-[#262626] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.06em] text-[#A0A0A0]">
                    <span>이름</span>
                    <span>형식</span>
                    <span>값</span>
                    <span className="text-center">삭제</span>
                  </div>
                  <div className="divide-y divide-[#2B2B2B]">
                    {rows.map((row) => (
                      <div
                        key={row._key}
                        className="grid grid-cols-[minmax(140px,1fr)_130px_minmax(180px,1.4fr)_36px] items-center gap-2 px-3 py-2"
                      >
                        <input
                          type="text"
                          value={row.name}
                          onChange={(e) => updateRow(row._key, { name: e.target.value })}
                          placeholder="var_name"
                          className="h-7 rounded-[3px] border border-[#3F3F3F] bg-[#161616] px-2 font-mono text-[11px] text-[#EFEFEF] focus:border-[#5CD68D] focus:outline-none"
                        />
                        <select
                          value={row.varType}
                          onChange={(e) => updateRow(row._key, { varType: Number(e.target.value) })}
                          className="h-7 rounded-[3px] border border-[#3F3F3F] bg-[#161616] px-2 text-[11px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
                        >
                          {GM_VAR_TYPES.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {Number(row.varType) === 3 ? (
                          <label className="flex h-7 cursor-pointer items-center gap-2 rounded-[3px] border border-[#3F3F3F] bg-[#161616] px-2 text-[11px]">
                            <input
                              type="checkbox"
                              checked={String(row.value).toLowerCase() === "true"}
                              onChange={(e) => updateRow(row._key, { value: e.target.checked ? "true" : "false" })}
                              className="accent-[#5CD68D]"
                            />
                            <span className="font-mono text-[#DCDCDC]">
                              {String(row.value).toLowerCase() === "true" ? "true" : "false"}
                            </span>
                          </label>
                        ) : Number(row.varType) === 6 && row.listItems.length > 0 && !row.multiselect ? (
                          <select
                            value={row.value}
                            onChange={(e) => updateRow(row._key, { value: e.target.value })}
                            className="h-7 rounded-[3px] border border-[#3F3F3F] bg-[#161616] px-2 text-[11px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
                          >
                            {row.listItems.map((item) => (
                              <option key={item} value={item}>
                                {item}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            list={Number(row.varType) === 5 ? spriteListId : undefined}
                            value={row.value}
                            onChange={(e) => updateRow(row._key, { value: e.target.value })}
                            placeholder={defaultValueForType(row.varType) || "값"}
                            className="h-7 rounded-[3px] border border-[#3F3F3F] bg-[#161616] px-2 font-mono text-[11px] text-[#DCDCDC] focus:border-[#5CD68D] focus:outline-none"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => removeRow(row._key)}
                          title={`${row.name || "변수"} 삭제`}
                          className="grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#5A2D2D] hover:text-[#FF9C9C]"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {inherited.length > 0 && (
              <section>
                <h3 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-[#9E9E9E]">
                  부모에서 상속된 변수 ({inherited.length})
                </h3>
                <div className="overflow-hidden rounded-[4px] border border-[#333333] bg-[#191919]">
                  <div className="grid grid-cols-[minmax(140px,1fr)_110px_minmax(160px,1.2fr)_130px] gap-2 border-b border-[#2C2C2C] bg-[#232323] px-3 py-1.5 text-[10px] font-bold text-[#8E8E8E]">
                    <span>이름</span>
                    <span>형식</span>
                    <span>기본값</span>
                    <span>부모 오브젝트</span>
                  </div>
                  <div className="divide-y divide-[#262626]">
                    {inherited.map((item) => (
                      <div
                        key={`${item.ownerName}:${item.name}`}
                        className="grid grid-cols-[minmax(140px,1fr)_110px_minmax(160px,1.2fr)_130px] items-center gap-2 px-3 py-1.5 text-[11px]"
                      >
                        <span className="truncate font-mono text-[#CCCCCC]">{item.name}</span>
                        <span className="text-[#8E8E8E]">{varTypeLabel(item.varType)}</span>
                        <span className="truncate font-mono text-[#BDBDBD]">{item.value}</span>
                        <span className="truncate rounded-[2px] border border-[#3B4A42] bg-[#222B26] px-1.5 py-0.5 text-[10px] text-[#8CCBA5]">
                          {item.ownerName}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      {sprites.length > 0 && (
        <datalist id={spriteListId}>
          {sprites.map((sprite) => (
            <option key={sprite.name} value={sprite.name} />
          ))}
        </datalist>
      )}
    </div>
  );
}
