import { useLayoutEffect, useRef, useState } from "react";

// For event handlers only. Memoized children see stable functions that dispatch
// to the latest committed render. The keys must be fixed for the hook's lifetime.
export function useStableHandlers<T extends Record<string, (...args: any[]) => unknown>>(handlers: T): T {
  const current = useRef(handlers);
  useLayoutEffect(() => { current.current = handlers; });
  const [stable] = useState(() => Object.fromEntries(
    Object.keys(handlers).map(key => [key, (...args: unknown[]) => current.current[key](...args)])
  ) as T);
  return stable;
}
