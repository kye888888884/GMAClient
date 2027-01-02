export type ProjectFunctionParam = {
  name: string;
  optional: boolean;
  type?: string;
  description?: string;
};

export type ProjectFunctionSymbol = {
  name: string;
  isConstructor: boolean;
  params: ProjectFunctionParam[];
  signature: string;
  returnType?: string;
  description?: string;
  sourceScript?: string;
  members?: ProjectMemberSymbol[];
  parentName?: string;
};

export type ProjectMemberSymbol = {
  name: string;
  kind: "enumMember" | "method" | "property";
  detail?: string;
  params?: ProjectFunctionParam[];
  signature?: string;
  isMethod?: boolean;
  optional?: boolean;
  type?: string;
  description?: string;
  origin?: string;
};

export type ProjectAssetSymbol = {
  name: string;
  kind: string;
  detail: string;
  folder?: string;
};

export type ProjectObjectMetadata = {
  parentObject?: string;
  members: ProjectMemberSymbol[];
};

export type ProjectSymbolsResponse = {
  ok: boolean;
  version: number;
  functions: ProjectFunctionSymbol[];
  structs: string[];
  macros: Array<{ name: string; detail?: string; sourceScript?: string }>;
  enums: Array<{ name: string; members: string[]; sourceScript?: string }>;
  memberMap: Record<string, ProjectMemberSymbol[]>;
  objects: Record<string, ProjectMemberSymbol[]>;
  builtinInstanceMembers: ProjectMemberSymbol[];
  builtinStructMembers: Record<string, ProjectMemberSymbol[]>;
  assets: ProjectAssetSymbol[];
  objectMetadata: Record<string, ProjectObjectMetadata>;
};

type ProjectSymbolsListener = (symbols: ProjectSymbolsResponse, loaded: boolean) => void;

const fallbackSymbols: ProjectSymbolsResponse = {
  ok: false,
  version: 0,
  functions: [],
  structs: [],
  macros: [],
  enums: [],
  memberMap: {},
  objects: {},
  builtinInstanceMembers: [],
  builtinStructMembers: {},
  assets: [],
  objectMetadata: {}
};

export const functionMap = new Map<string, ProjectFunctionSymbol>();
export const memberMap = new Map<string, ProjectMemberSymbol[]>();
export const objects = new Map<string, ProjectMemberSymbol[]>();
export const builtinInstanceMembers = new Map<string, ProjectMemberSymbol>();
export const builtinStructMembers = new Map<string, ProjectMemberSymbol[]>();
export const macroMap = new Map<string, { name: string; detail?: string; sourceScript?: string }>();
export const enumMap = new Map<string, { name: string; members: string[]; sourceScript?: string }>();
export const assetMap = new Map<string, ProjectAssetSymbol>();
export const objectMetadataMap = new Map<string, ProjectObjectMetadata>();

let symbolsState: ProjectSymbolsResponse = { ...fallbackSymbols };
let loaded = false;
let loadingPromise: Promise<ProjectSymbolsResponse> | null = null;
const listeners = new Set<ProjectSymbolsListener>();

function rebuildIndexes(symbols: ProjectSymbolsResponse) {
  functionMap.clear();
  memberMap.clear();
  objects.clear();
  builtinInstanceMembers.clear();
  builtinStructMembers.clear();
  macroMap.clear();
  enumMap.clear();
  assetMap.clear();
  objectMetadataMap.clear();
  for (const item of symbols.functions) {
    if (item.name) functionMap.set(item.name, item);
  }
  for (const [name, members] of Object.entries(symbols.memberMap || {})) {
    if (name) memberMap.set(name, Array.from(members || []));
  }
  for (const [name, members] of Object.entries(symbols.objects || {})) {
    if (name) objects.set(name, Array.from(members || []));
  }
  for (const member of symbols.builtinInstanceMembers || []) {
    if (member.name) builtinInstanceMembers.set(member.name, member);
  }
  for (const [name, members] of Object.entries(symbols.builtinStructMembers || {})) {
    if (name) builtinStructMembers.set(name, Array.from(members || []));
  }
  for (const item of symbols.macros) {
    if (item.name) macroMap.set(item.name, item);
  }
  for (const item of symbols.enums) {
    if (item.name) enumMap.set(item.name, item);
  }
  for (const item of symbols.assets || []) {
    if (item.name) assetMap.set(item.name, item);
  }
  for (const [name, metadata] of Object.entries(symbols.objectMetadata || {})) {
    if (name) objectMetadataMap.set(name, metadata);
  }
}

export function getGmlProjectSymbolsState() {
  return { symbols: symbolsState, loaded };
}

export function subscribeGmlProjectSymbols(listener: ProjectSymbolsListener) {
  listeners.add(listener);
  listener(symbolsState, loaded);
  return () => listeners.delete(listener);
}

let symbolsController: AbortController | undefined;

// "updated" consumes pending changes on the server without forcing a full reindex.
export function loadProjectSymbols(force: boolean | "updated" = false) {
  if (!force && loaded) return Promise.resolve(symbolsState);
  if (!force && loadingPromise) return loadingPromise;
  symbolsController?.abort();
  const controller = new AbortController();
  symbolsController = controller;
  loadingPromise = fetch(`/local/gml/symbols${force === true ? "?refresh=1" : ""}`, {
    cache: "no-store", signal: controller.signal
  })
    .then(async (response) => {
      const data = await response.json();
      if (controller.signal.aborted) return symbolsState;
      if (!response.ok) throw new Error(data.error || "프로젝트 심볼을 불러오지 못했습니다.");
      symbolsState = {
        ok: data.ok === true,
        version: Number(data.version || 0),
        functions: Array.from(data.functions || []),
        structs: Array.from(data.structs || []),
        macros: Array.from(data.macros || []),
        enums: Array.from(data.enums || []),
        memberMap: data.memberMap && typeof data.memberMap === "object" ? data.memberMap : {},
        objects: data.objects && typeof data.objects === "object" ? data.objects : {},
        builtinInstanceMembers: Array.from(data.builtinInstanceMembers || []),
        builtinStructMembers: data.builtinStructMembers && typeof data.builtinStructMembers === "object"
          ? data.builtinStructMembers
          : {},
        assets: Array.from(data.assets || []),
        objectMetadata: data.objectMetadata && typeof data.objectMetadata === "object"
          ? data.objectMetadata
          : {}
      };
      rebuildIndexes(symbolsState);
      loaded = true;
      for (const listener of listeners) listener(symbolsState, true);
      return symbolsState;
    })
    .catch((error) => {
      if (controller.signal.aborted) return symbolsState;
      symbolsState = { ...fallbackSymbols };
      rebuildIndexes(symbolsState);
      loaded = true;
      for (const listener of listeners) listener(symbolsState, true);
      console.warn("GML project symbols load fallback:", error);
      return symbolsState;
    })
    .finally(() => {
      if (symbolsController === controller) {
        symbolsController = undefined;
        loadingPromise = null;
      }
    });
  return loadingPromise;
}
