import { useEffect, useMemo, useState } from "react";
import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { DeferredInput } from "./DeferredInput";
import { SequenceNumberInput as DeferredNumberInput } from "./SequencePropertyFields";
import { varTypeLabel } from "./ObjectVariablesPanel";

const variableCache = new Map();

async function fetchObjectVariables(objectName) {
  if (variableCache.has(objectName)) return variableCache.get(objectName);
  const promise = fetch(`/local/objects/${encodeURIComponent(objectName)}/variables`, {
    cache: "no-store"
  })
    .then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "변수 정보를 불러오지 못했습니다.");
      return Array.isArray(data.resolved) ? data.resolved : [];
    })
    .catch((err) => {
      variableCache.delete(objectName);
      throw err;
    });
  variableCache.set(objectName, promise);
  return promise;
}

export default function RoomInstanceVariablesPanel({
  instance,
  disabled = false,
  onChangeProperties
}) {
  const objectName = instance?.objectId?.name || "";
  const [defs, setDefs] = useState([]);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    function onUpdated(event) {
      const changed = event.detail?.objectName;
      if (!changed || changed === objectName) {
        if (changed) variableCache.delete(changed);
        else variableCache.clear();
        setRevision((r) => r + 1);
      }
    }
    window.addEventListener("gma-object-variables-changed", onUpdated);
    return () => window.removeEventListener("gma-object-variables-changed", onUpdated);
  }, [objectName]);

  useEffect(() => {
    if (!objectName) {
      setDefs([]);
      return;
    }
    let cancelled = false;
    fetchObjectVariables(objectName)
      .then((list) => {
        if (!cancelled) setDefs(list);
      })
      .catch(() => {
        if (!cancelled) setDefs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [objectName, revision]);

  const overrides = Array.isArray(instance?.properties) ? instance.properties : [];

  const rows = useMemo(() => {
    const overrideMap = new Map();
    for (const ov of overrides) {
      const propName = ov?.propertyId?.name;
      if (propName) overrideMap.set(propName, ov);
    }
    const list = defs.map((def) => {
      const ov = overrideMap.get(def.name);
      overrideMap.delete(def.name);
      return {
        ...def,
        overridden: Boolean(ov),
        currentValue: ov ? String(ov.value ?? "") : String(def.defaultValue ?? "")
      };
    });
    for (const [propName, ov] of overrideMap) {
      list.push({
        name: propName,
        varType: 2,
        defaultValue: "",
        ownerName: ov?.objectId?.name || objectName,
        ownerPath: ov?.propertyId?.path || `objects/${objectName}/${objectName}.yy`,
        inherited: false,
        listItems: [],
        multiselect: false,
        overridden: true,
        orphan: true,
        currentValue: String(ov?.value ?? "")
      });
    }
    return list;
  }, [defs, overrides, objectName]);

  if (!objectName || rows.length === 0) return null;

  const setVariableValue = (row, rawNextValue) => {
    const nextValue = String(rawNextValue ?? "");
    const nextProps = overrides.filter((p) => p?.propertyId?.name !== row.name);
    if (row.orphan || nextValue !== String(row.defaultValue ?? "")) {
      nextProps.push({
        $GMOverriddenProperty: "v1",
        "%Name": "",
        name: "",
        objectId: { name: instance.objectId.name, path: instance.objectId.path },
        propertyId: {
          name: row.name,
          path: row.ownerPath || `objects/${row.ownerName || objectName}/${row.ownerName || objectName}.yy`
        },
        resourceType: "GMOverriddenProperty",
        resourceVersion: "2.0",
        value: nextValue
      });
    }
    onChangeProperties(nextProps);
  };

  const resetVariable = (row) => {
    const nextProps = overrides.filter((p) => p?.propertyId?.name !== row.name);
    onChangeProperties(nextProps);
  };

  return (
    <div className="mt-2 space-y-1.5 rounded border border-[#3e4f47] bg-[#222826] p-2">
      <div className="flex items-center gap-1.5">
        <SlidersHorizontal size={11} className="text-[#5CD68D]" />
        <span className="text-[10px] font-bold text-[#c7e3d4]">
          정의된 변수 ({rows.length})
        </span>
      </div>

      <div className="space-y-1.5">
        {rows.map((row) => (
          <div key={`${row.ownerName}:${row.name}`} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1 text-[9px]">
              <span
                className={`truncate font-mono ${row.overridden ? "font-bold text-[#83DFA7]" : "text-[#C8C8C8]"}`}
                title={row.inherited ? `${row.name} (부모: ${row.ownerName})` : row.name}
              >
                {row.name}
              </span>
              <span className="shrink-0 text-[#7A7A7A]">{row.orphan ? "override" : varTypeLabel(row.varType)}</span>
              {row.overridden && !disabled && (
                <button
                  type="button"
                  title={row.orphan ? "오버라이드 삭제" : `기본값(${row.defaultValue})으로 복원`}
                  onClick={() => resetVariable(row)}
                  className="ml-auto shrink-0 rounded p-0.5 text-[#9E9E9E] hover:bg-[#3A3A3A] hover:text-white"
                >
                  <RotateCcw size={10} />
                </button>
              )}
            </div>

            {Number(row.varType) === 3 ? (
              <label className="flex h-6 cursor-pointer items-center gap-1.5 rounded border border-[#3D3D3D] bg-[#1A1A1A] px-1.5 text-[10px]">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={row.currentValue.toLowerCase() === "true"}
                  onChange={(e) => setVariableValue(row, e.target.checked ? "true" : "false")}
                  className="accent-[#5CD68D]"
                />
                <span className="font-mono text-[#DCDCDC]">
                  {row.currentValue.toLowerCase() === "true" ? "true" : "false"}
                </span>
              </label>
            ) : Number(row.varType) === 0 || Number(row.varType) === 1 ? (
              <DeferredNumberInput
                integer={Number(row.varType) === 1}
                disabled={disabled}
                className="field !mt-0 h-6 !px-1.5 font-mono !text-[10px]"
                value={Number.isFinite(Number(row.currentValue)) ? Number(row.currentValue) : 0}
                onCommit={(val) => {
                  if (Number.isFinite(val)) setVariableValue(row, String(val));
                }}
              />
            ) : Number(row.varType) === 6 && row.listItems?.length > 0 && !row.multiselect ? (
              <select
                disabled={disabled}
                value={row.currentValue}
                onChange={(e) => setVariableValue(row, e.target.value)}
                className="field !mt-0 h-6 !px-1.5 !text-[10px]"
              >
                {row.listItems.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            ) : (
              <DeferredInput
                disabled={disabled}
                className="field !mt-0 h-6 !px-1.5 font-mono !text-[10px]"
                value={row.currentValue}
                onCommit={(val) => setVariableValue(row, val)}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
