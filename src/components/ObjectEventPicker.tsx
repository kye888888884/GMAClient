import { useTabEffect } from "../utils/tabActivity";
import { FloatingEditorRoot } from "../utils/useAutoSaveResource";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import GmObjectEventIcon from "./GmObjectEventIcon";
import ResourceTreePicker from "./ResourceTreePicker";
import { mapGmObjectEvent } from "../utils/gmObjectEvents";

type ObjectItem = {
  name: string;
  folder?: string;
  folderPath?: string;
};

type EventOption = {
  key: string;
  category: string;
  label: string;
  eventType: number;
  eventNum: number;
  collisionObjectName?: string;
};

type Props = {
  objectName: string;
  changeFrom?: string;
  supports?: (option: EventOption) => boolean;
  objectItems: ObjectItem[];
  folders: Array<string | { folderPath: string }>;
  hasEvent: (fileName: string) => boolean;
  onClose: () => void;
  onSelect: (eventType: number, eventNum: number, collisionObjectName?: string) => Promise<void>;
};

const mouseOptions = [
  [0, "Left Down"], [1, "Right Down"], [2, "Middle Down"], [3, "No Button"],
  [4, "Left Pressed"], [5, "Right Pressed"], [6, "Middle Pressed"],
  [7, "Left Released"], [8, "Right Released"], [9, "Middle Released"],
  [10, "Mouse Enter"], [11, "Mouse Leave"],
  [50, "Global Left Down"], [51, "Global Right Down"], [52, "Global Middle Down"],
  [53, "Global Left Pressed"], [54, "Global Right Pressed"], [55, "Global Middle Pressed"],
  [56, "Global Left Released"], [57, "Global Right Released"], [58, "Global Middle Released"],
  [60, "Mouse Wheel Up"], [61, "Mouse Wheel Down"]
] as const;

const otherOptions = [
  [0, "Outside Room"], [1, "Intersect Boundary"], [2, "Game Start"], [3, "Game End"],
  [4, "Room Start"], [5, "Room End"], [6, "No More Lives"], [7, "Animation End"],
  [8, "End Of Path"], [9, "No More Health"],
  ...Array.from({ length: 16 }, (_, index) => [10 + index, `User Event ${index}`]),
  [58, "Animation Update"], [59, "Animation Event"], [60, "Async - Image Loaded"],
  [62, "Async - HTTP"], [63, "Async - Dialog"], [66, "Async - In-App Purchase"],
  [67, "Async - Cloud"], [68, "Async - Networking"], [69, "Async - Steam"],
  [70, "Async - Social"], [71, "Async - Push Notifications"],
  [72, "Async - Save / Load"], [73, "Async - Audio Recording"],
  [74, "Async - Audio Playback"], [75, "Async - System"], [76, "Async - Broadcast Message"]
] as const;

const keyOptions = [
  [8, "Backspace"], [9, "Tab"], [13, "Enter"], [16, "Shift"], [27, "Esc"], [32, "Space"],
  [37, "Left Arrow"], [38, "Up Arrow"], [39, "Right Arrow"], [40, "Down Arrow"],
  ...Array.from({ length: 26 }, (_, index) => [65 + index, String.fromCharCode(65 + index)])
] as const;

const normalizeFolderPath = (path?: string) =>
  (path || "").trim().replace(/\\/g, "/").replace(/^folders\/|\.yy$/gi, "").replace(/^\/+|\/+$/g, "");

const categories = [
  { key: "Basic", label: "Basic", eventType: 0 },
  { key: "Step", label: "Step", eventType: 3 },
  { key: "Alarm", label: "Alarm", eventType: 2 },
  { key: "Draw", label: "Draw", eventType: 8 },
  { key: "Collision", label: "Collision", eventType: 4 },
  { key: "Key Down", label: "Key Down", eventType: 5 },
  { key: "Key Press", label: "Key Press", eventType: 9 },
  { key: "Key Release", label: "Key Release", eventType: 10 },
  { key: "Mouse", label: "Mouse", eventType: 6 },
  { key: "Other", label: "Other", eventType: 7 }
] as const;

function makeOptions(): EventOption[] {
  const options: EventOption[] = [];
  options.push({ key: "Create:0", category: "Create", label: "Create", eventType: 0, eventNum: 0 });
  options.push({ key: "Destroy:0", category: "Destroy", label: "Destroy", eventType: 1, eventNum: 0 });
  options.push({ key: "Clean Up:0", category: "Clean Up", label: "Clean Up", eventType: 12, eventNum: 0 });
  [["Step", 0], ["Begin Step", 1], ["End Step", 2]].forEach(([label, eventNum]) =>
    options.push({ key: `Step:${eventNum}`, category: "Step", label: String(label), eventType: 3, eventNum: Number(eventNum) }));
  for (let eventNum = 0; eventNum < 12; eventNum++) {
    options.push({ key: `Alarm:${eventNum}`, category: "Alarm", label: `Alarm ${eventNum}`, eventType: 2, eventNum });
  }
  [
    ["Draw", 0], ["Draw GUI", 64], ["Draw Begin", 72], ["Draw End", 73],
    ["Draw GUI Begin", 74], ["Draw GUI End", 75], ["Pre-Draw", 76], ["Post-Draw", 77]
  ].forEach(([label, eventNum]) =>
    options.push({ key: `Draw:${eventNum}`, category: "Draw", label: String(label), eventType: 8, eventNum: Number(eventNum) }));
  for (const category of ["Key Down", "Key Press", "Key Release"] as const) {
    const eventType = category === "Key Down" ? 5 : category === "Key Press" ? 9 : 10;
    keyOptions.forEach(([eventNum, label]) =>
      options.push({ key: `${category}:${eventNum}`, category, label: `${category} - ${label}`, eventType, eventNum: Number(eventNum) }));
  }
  mouseOptions.forEach(([eventNum, label]) =>
    options.push({ key: `Mouse:${eventNum}`, category: "Mouse", label: String(label), eventType: 6, eventNum: Number(eventNum) }));
  otherOptions.forEach(([eventNum, label]) =>
    options.push({ key: `Other:${eventNum}`, category: "Other", label: String(label), eventType: 7, eventNum: Number(eventNum) }));
  for (const base of [40, 50]) for (let i = 0; i < 8; i++) {
    options.push({ key: "Other:" + (base + i), category: "Other", eventType: 7, eventNum: base + i,
      label: (base === 40 ? "Outside View " : "Boundary View ") + i });
  }
  return options;
}

const allOptions = makeOptions();

export default function ObjectEventPicker({
  objectName,
  changeFrom,
  supports,
  objectItems,
  folders,
  hasEvent,
  onClose,
  onSelect
}: Props) {
  const portal = useContext(FloatingEditorRoot);
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("Basic");
  const [collisionObjectName, setCollisionObjectName] = useState("");
  const [adding, setAdding] = useState(false);
  const title = changeFrom ? `이벤트 변경 — ${objectName} / ${changeFrom}` : `이벤트 추가 — ${objectName}`;
  const options = useMemo(() => supports ? allOptions.filter(supports) : allOptions, [supports]);

  useTabEffect(() => {
    const frame = window.requestAnimationFrame(() => searchRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useTabEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !adding) onClose();
    };
    if (!portal) document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, adding, portal]);

  const isExisting = (eventType: number, eventNum: number, collisionObjectName?: string) =>
    hasEvent(mapGmObjectEvent({ eventType, eventNum, collisionObjectName }).fileName);

  const addOption = async (option: EventOption) => {
    if (adding || isExisting(option.eventType, option.eventNum, option.collisionObjectName)) return;
    setAdding(true);
    try {
      await onSelect(option.eventType, option.eventNum, option.collisionObjectName);
      onClose();
    } finally {
      setAdding(false);
    }
  };

  const searchQuery = search.trim().toLocaleLowerCase();
  const filteredOptions = useMemo(() => {
    if (!searchQuery) return options;
    const matchedEvents = options.filter((option) =>
      `${option.category} ${option.label}`.toLocaleLowerCase().includes(searchQuery)
    );
    const collisionMatches = objectItems
      .filter((item) =>
        "collision".includes(searchQuery) ||
        item.name.toLocaleLowerCase().includes(searchQuery) ||
        normalizeFolderPath(item.folderPath ?? item.folder).toLocaleLowerCase().includes(searchQuery)
      )
      .filter((item) => item.name !== objectName)
      .map((item): EventOption => ({
        key: `Collision:${item.name}`,
        category: "Collision",
        label: `Collision - ${item.name}`,
        eventType: 4,
        eventNum: 0,
        collisionObjectName: item.name
      }));
    return [...matchedEvents, ...collisionMatches];
  }, [searchQuery, objectItems, objectName, options]);

  const categoryOptions = selectedCategory === "Basic"
    ? options.filter((option) => [0, 1, 12].includes(option.eventType))
    : options.filter((option) => option.category === selectedCategory);
  const selectedCategoryMeta = categories.find((category) => category.key === selectedCategory)!;

  const renderOption = (option: EventOption) => {
    const existing = isExisting(option.eventType, option.eventNum, option.collisionObjectName);
    return (
      <button
        key={option.key}
        type="button"
        disabled={existing || adding}
        onClick={() => void addOption(option)}
        className={`box-border flex min-h-10 w-full items-center gap-2 rounded-[4px] border px-3 py-2 text-left text-[12px] ${
          existing
            ? "cursor-not-allowed border-[#383838] bg-[#252525] text-[#777]"
            : "border-[#454545] bg-[#303030] text-[#E0E0E0] hover:border-[#5A5A5A] hover:bg-[#383838]"
        }`}
      >
        <GmObjectEventIcon eventType={option.eventType} size={17} />
        <span className="min-w-0 flex-1">
          {searchQuery && <span className="mb-0.5 block text-[9px] text-[#9E9E9E]">{option.category}</span>}
          <span className="block truncate">{option.label}</span>
        </span>
        {existing && <span className="rounded-[2px] border border-[#4B6357] bg-[#2C4437] px-1.5 py-0.5 text-[9px] text-[#75D69C]">추가됨</span>}
      </button>
    );
  };

  return createPortal(
    <div onKeyDown={event => { if (portal && event.key === "Escape") { event.stopPropagation(); if (!adding) onClose(); } }}
      className="fixed inset-0 grid place-items-center bg-black/65 p-4"
      style={{ zIndex: 10000 }}
      onMouseDown={(event) => {
        if (!adding && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="overflow-hidden rounded-[6px] border border-[#555555] bg-[#292929] shadow-2xl"
        style={{ width: 640, maxWidth: "92vw", maxHeight: "80vh" }}
      >
        <header className="border-b border-[#171717] px-4 pb-3 pt-3">
          <div className="mb-2 flex h-8 items-center">
            <h2 className="truncate text-[14px] font-bold text-[#EFEFEF]">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              disabled={adding}
              className="ml-auto grid h-8 w-8 place-items-center rounded-[3px] text-[#AAAAAA] hover:bg-[#3A3A3A] hover:text-[#EFEFEF]"
              aria-label="닫기"
            >
              <X size={17} />
            </button>
          </div>
          <div className="flex h-9 items-center rounded-[3px] border border-[#424242] bg-[#333333] px-2">
            <Search size={14} className="mr-2 shrink-0 text-[#9E9E9E]" />
            <input
              ref={searchRef}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="이벤트 이름 또는 카테고리 검색"
              className="h-8 min-w-0 flex-1 bg-transparent text-[12px] leading-5 text-[#EFEFEF] outline-none"
              style={{ boxSizing: "border-box" }}
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} className="grid h-7 w-7 place-items-center rounded-[3px] text-[#9E9E9E] hover:bg-[#454545]" aria-label="검색어 지우기">
                <X size={14} />
              </button>
            )}
          </div>
        </header>

        {searchQuery ? (
          <div className="grid max-h-[calc(80vh-112px)] gap-2 overflow-y-auto overscroll-contain p-3">
            {filteredOptions.map(renderOption)}
            {filteredOptions.length === 0 && (
              <div className="grid h-32 place-items-center text-[12px] text-[#9E9E9E]">일치하는 이벤트가 없습니다.</div>
            )}
          </div>
        ) : (
          <div className="grid h-[calc(80vh-112px)] min-h-[360px] grid-cols-[190px_minmax(0,1fr)]">
            <aside className="overflow-y-auto overscroll-contain border-r border-[#171717] bg-[#252525] p-2">
              {categories.map((category) => (
                <button
                  key={category.key}
                  type="button"
                  onClick={() => setSelectedCategory(category.key)}
                  className={`mb-1 box-border flex h-9 w-full items-center gap-2 rounded-[3px] px-2 text-left text-[12px] ${
                    selectedCategory === category.key
                      ? "bg-[#31483A] text-[#F0F5F2]"
                      : "text-[#DCDCDC] hover:bg-[#353535]"
                  }`}
                >
                  <GmObjectEventIcon eventType={category.eventType} size={16} />
                  <span className="truncate">{category.label}</span>
                </button>
              ))}
            </aside>
            <main className="min-h-0 overflow-y-auto overscroll-contain p-3">
              {selectedCategory === "Collision" ? (
                <div className="space-y-3">
                  <div>
                    <div className="mb-2 flex items-center gap-2 text-[12px] font-bold text-[#DCDCDC]">
                      <GmObjectEventIcon eventType={4} size={17} />
                      Collision 대상 오브젝트
                    </div>
                    <ResourceTreePicker
                      kind="object"
                      items={objectItems}
                      folders={folders}
                      selectedName={collisionObjectName || null}
                      defaultLabel="오브젝트 선택"
                      placeholder="오브젝트 또는 폴더 검색"
                      excludedNames={[objectName]}
                      onChange={(name) => setCollisionObjectName(name || "")}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!collisionObjectName || adding || isExisting(4, 0, collisionObjectName)}
                    onClick={() => void addOption({
                      key: `Collision:${collisionObjectName}`,
                      category: "Collision",
                      label: `Collision - ${collisionObjectName}`,
                      eventType: 4,
                      eventNum: 0,
                      collisionObjectName
                    })}
                    className="box-border flex min-h-10 w-full items-center gap-2 rounded-[4px] border border-[#454545] bg-[#303030] px-3 py-2 text-left text-[12px] text-[#E0E0E0] hover:border-[#5A5A5A] hover:bg-[#383838] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <GmObjectEventIcon eventType={4} size={17} />
                    <span className="min-w-0 flex-1 truncate">
                      {collisionObjectName ? `Collision - ${collisionObjectName}` : "Collision 대상 오브젝트를 선택하세요"}
                    </span>
                    {collisionObjectName && isExisting(4, 0, collisionObjectName) && (
                      <span className="rounded-[2px] border border-[#4B6357] bg-[#2C4437] px-1.5 py-0.5 text-[9px] text-[#75D69C]">추가됨</span>
                    )}
                  </button>
                </div>
              ) : (
                <div className="grid gap-2">
                  {categoryOptions.map(renderOption)}
                  {categoryOptions.length === 0 && (
                    <div className="grid h-32 place-items-center text-[12px] text-[#9E9E9E]">
                      {selectedCategoryMeta.label} 이벤트가 없습니다.
                    </div>
                  )}
                </div>
              )}
            </main>
          </div>
        )}
      </section>
    </div>,
    portal?.current ?? document.body
  );
}
