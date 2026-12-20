export type GmlFunctionSpec = {
  name: string;
  minArgs: number;
  maxArgs: number | null;
  variadic: boolean;
  signature: string;
  returnType: string;
  description: string;
  params?: Array<{
    name: string;
    type?: string;
    optional?: boolean;
    description?: string;
  }>;
};

export type GmlVariableSpec = {
  name: string;
  type: string;
  description: string;
  deprecated?: boolean;
};

export type GmlConstantSpec = {
  name: string;
  type: string;
  description?: string;
  deprecated?: boolean;
};

export type GmlSpecResponse = {
  ok: boolean;
  source: "GmlSpec.xml" | "fnames" | "fallback" | string;
  sourcePath: string | null;
  counts: {
    functions: number;
    variables: number;
    constants: number;
  };
  functions: GmlFunctionSpec[];
  variables: GmlVariableSpec[];
  constants: GmlConstantSpec[];
};

type GmlSpecListener = (spec: GmlSpecResponse, loaded: boolean) => void;

const fallbackSpec: GmlSpecResponse = {
  ok: false,
  source: "fallback",
  sourcePath: null,
  counts: { functions: 0, variables: 0, constants: 0 },
  functions: [],
  variables: [],
  constants: []
};

export const functionMap = new Map<string, GmlFunctionSpec>();
export const variableMap = new Map<string, GmlVariableSpec>();
export const constantSet = new Set<string>();

let specState: GmlSpecResponse = { ...fallbackSpec };
let loaded = false;
let loadingPromise: Promise<GmlSpecResponse> | null = null;
const listeners = new Set<GmlSpecListener>();

function rebuildIndexes(spec: GmlSpecResponse) {
  functionMap.clear();
  variableMap.clear();
  constantSet.clear();
  for (const item of spec.functions) {
    if (item.name) functionMap.set(item.name, item);
  }
  for (const item of spec.variables) {
    if (item.name) variableMap.set(item.name, item);
  }
  for (const item of spec.constants) {
    if (item.name) constantSet.add(item.name);
  }
}

export function getGmlSpecState() {
  return { spec: specState, loaded };
}

export function subscribeGmlSpec(listener: GmlSpecListener) {
  listeners.add(listener);
  listener(specState, loaded);
  return () => {
    listeners.delete(listener);
  };
}

export function loadGmlSpec(refresh = false) {
  if (!refresh && loaded) return Promise.resolve(specState);
  if (!refresh && loadingPromise) return loadingPromise;
  loadingPromise = fetch(`/local/gml-spec${refresh ? "?refresh=1" : ""}`, { cache: "no-store" })
    .then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "GML 명세를 불러오지 못했습니다.");
      specState = {
        ok: data.ok === true,
        source: String(data.source || "fallback"),
        sourcePath: typeof data.sourcePath === "string" ? data.sourcePath : null,
        counts: {
          functions: Number(data.counts?.functions || data.functions?.length || 0),
          variables: Number(data.counts?.variables || data.variables?.length || 0),
          constants: Number(data.counts?.constants || data.constants?.length || 0)
        },
        functions: Array.from(data.functions || []),
        variables: Array.from(data.variables || []),
        constants: Array.from(data.constants || [])
      };
      rebuildIndexes(specState);
      loaded = true;
      for (const listener of listeners) listener(specState, true);
      return specState;
    })
    .catch((error) => {
      specState = { ...fallbackSpec };
      rebuildIndexes(specState);
      loaded = true;
      for (const listener of listeners) listener(specState, true);
      console.warn("GML spec load fallback:", error);
      return specState;
    })
    .finally(() => {
      loadingPromise = null;
    });
  return loadingPromise;
}
