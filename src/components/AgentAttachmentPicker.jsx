import { memo, useDeferredValue, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { formatGmFileLabel } from "../utils/gmFileLabel";

const FOLDER_LABELS = {
  animcurves: "Animation Curves",
  particles: "Particle Systems"
};

const DEFAULT_LIMIT = 80;

const AgentAttachmentPicker = memo(function AgentAttachmentPicker({
  projectMap,
  attachedPaths,
  position,
  containerRef,
  inputRef,
  onToggleObject,
  onTogglePath
}) {
  const [search, setSearch] = useState("");
  const [expandedFolders, setExpandedFolders] = useState({ Objects: true, Scripts: true });
  const [limits, setLimits] = useState({});
  const deferredSearch = useDeferredValue(search);

  const attachedSet = useMemo(() => new Set(attachedPaths), [attachedPaths]);

  const indexedFolders = useMemo(() => {
    const resources = projectMap?.resources || {};
    return Object.entries(resources).map(([dir, items]) => {
      const folderName = FOLDER_LABELS[dir] || (dir[0].toUpperCase() + dir.slice(1));
      const isObjects = folderName === "Objects";
      const list = Array.isArray(items) ? items : [];
      const entries = list.map((resource) => {
        if (isObjects) {
          const objEvents = (resource.events || []).map((event) => {
            const label = formatGmFileLabel(event.path);
            const rawName = event.name?.replace(/\.gml$/i, "") || "";
            return {
              event,
              label,
              search: `${resource.name} ${rawName} ${label} ${event.path || ""}`.toLowerCase()
            };
          });
          const objSearch = `${resource.name || ""} ${resource.path || ""}`.toLowerCase();
          return {
            resource,
            isObject: true,
            objSearch,
            events: objEvents,
            search: `${objSearch} ${objEvents.map((e) => e.search).join(" ")}`
          };
        }
        const label = formatGmFileLabel(resource.path);
        return {
          resource,
          isObject: false,
          label,
          search: `${resource.name || ""} ${label} ${resource.path || ""}`.toLowerCase()
        };
      });
      return { folderName, isObjects, entries };
    });
  }, [projectMap]);

  const normalizedSearch = useMemo(
    () => deferredSearch.toLowerCase().replace(/\.gml$/i, "").trim(),
    [deferredSearch]
  );

  const visibleFolders = useMemo(() => {
    if (!normalizedSearch) {
      return indexedFolders.map((folder) => ({
        ...folder,
        matched: folder.entries
      }));
    }
    const next = [];
    for (const folder of indexedFolders) {
      const matched = folder.entries.filter((entry) => entry.search.includes(normalizedSearch));
      if (matched.length > 0) next.push({ ...folder, matched });
    }
    return next;
  }, [indexedFolders, normalizedSearch]);

  const toggleFolder = (folderName) => {
    setExpandedFolders((current) => ({ ...current, [folderName]: !current[folderName] }));
  };

  const showMore = (folderName) => {
    setLimits((current) => ({
      ...current,
      [folderName]: (current[folderName] ?? DEFAULT_LIMIT) + 200
    }));
  };

  return createPortal(
    <div
      ref={containerRef}
      style={{ top: position.top, left: position.left }}
      className="fixed z-[100] w-[360px] max-w-[calc(100vw-24px)] rounded-[4px] border border-[#454545] bg-[#262626] p-3 shadow-none"
    >
      <div className="relative mb-2 flex items-center rounded-[3px] border border-[#424242] bg-[#333333] px-2">
        <Search size={13} className="mr-2 shrink-0 text-[#9E9E9E]" />
        <input
          ref={inputRef}
          className="h-8 min-w-0 flex-1 bg-transparent pr-8 text-xs text-[#DCDCDC] outline-none"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="파일 또는 오브젝트 검색"
        />
        {search.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              inputRef.current?.focus();
            }}
            className="absolute right-2 grid h-6 w-6 place-items-center rounded-[2px] text-[#9E9E9E] hover:bg-[#3D3D3D] hover:text-[#DCDCDC]"
            title="검색어 지우기"
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className="max-h-[360px] overflow-auto pr-2 text-xs">
        {visibleFolders.length === 0 ? (
          <p className="py-4 text-center text-[#8A8A8A]">일치하는 파일 또는 오브젝트가 없습니다.</p>
        ) : (
          visibleFolders.map(({ folderName, isObjects, matched }) => {
            const expanded = Boolean(normalizedSearch || expandedFolders[folderName]);
            const limit = limits[folderName] ?? DEFAULT_LIMIT;
            const sliced = expanded ? matched.slice(0, limit) : [];
            const remaining = expanded ? matched.length - sliced.length : 0;
            return (
              <div key={folderName} className="mb-1">
                <button
                  type="button"
                  onClick={() => toggleFolder(folderName)}
                  className="flex w-full items-center gap-1 py-1 text-[#DCDCDC]"
                >
                  {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span>{folderName}</span>
                  <span className="ml-auto text-[10px] text-[#7A7A7A]">{matched.length}</span>
                </button>
                {expanded && sliced.map((entry) => {
                  const { resource } = entry;
                  if (isObjects) {
                    const objMatched = !normalizedSearch || entry.objSearch.includes(normalizedSearch);
                    const eventsToShow = objMatched
                      ? entry.events
                      : entry.events.filter((ev) => ev.search.includes(normalizedSearch));
                    const objChecked = attachedSet.has(resource.path)
                      && (resource.events || []).every((ev) => attachedSet.has(ev.path));
                    return (
                      <div key={resource.name} className="ml-4">
                        <label className="flex items-center gap-2 py-1 text-[#DCDCDC]">
                          <input
                            className="accent-[#2D8A56]"
                            type="checkbox"
                            checked={objChecked}
                            onChange={() => onToggleObject(resource)}
                          />
                          <span className="truncate" title={resource.path || resource.name}>{resource.name}</span>
                        </label>
                        {eventsToShow.map(({ event, label }) => (
                          <label key={event.path} className="ml-5 flex items-center gap-2 py-1 text-[#9E9E9E]">
                            <input
                              className="accent-[#2D8A56]"
                              type="checkbox"
                              checked={attachedSet.has(event.path)}
                              onChange={() => onTogglePath(event.path)}
                            />
                            <span className="truncate" title={event.path}>{label}</span>
                          </label>
                        ))}
                      </div>
                    );
                  }
                  return (
                    <label key={resource.path} className="ml-5 flex items-center gap-2 py-1 text-[#9E9E9E]">
                      <input
                        className="accent-[#2D8A56]"
                        type="checkbox"
                        checked={attachedSet.has(resource.path)}
                        onChange={() => onTogglePath(resource.path)}
                      />
                      <span className="truncate" title={resource.path}>{entry.label}</span>
                    </label>
                  );
                })}
                {remaining > 0 && (
                  <button
                    type="button"
                    onClick={() => showMore(folderName)}
                    className="ml-4 mt-0.5 rounded px-2 py-1 text-[11px] text-[#98DDB3] hover:bg-[#333333]"
                  >
                    {remaining}개 더 보기
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>,
    document.body
  );
});

export default AgentAttachmentPicker;
