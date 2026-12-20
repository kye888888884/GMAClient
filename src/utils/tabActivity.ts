import { createContext, useContext, useEffect, type DependencyList, type EffectCallback } from "react";

// Components in floating windows may also run outside a workspace tab.
export const TabActivity = createContext(true);

export function useTabEffect(effect: EffectCallback, deps?: DependencyList) {
  const active = useContext(TabActivity);
  useEffect(() => {
    if (active) return effect();
  }, deps && [active, ...deps]);
}
