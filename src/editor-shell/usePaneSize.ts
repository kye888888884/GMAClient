import { useLayoutEffect, useRef, useState } from "react";

// Observe the actual conditional node. Only the draw pass may resize a bitmap.
export function usePaneSize(active: boolean) {
  const [node, setNode] = useState<Element | null>(null);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const [size, setSize] = useState(sizeRef.current);
  useLayoutEffect(() => {
    if (!node || !active) return;
    function measure() {
      const { width, height } = node!.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const prev = sizeRef.current;
      if (!width || !height || (width === prev.width && height === prev.height && dpr === prev.dpr)) return;
      sizeRef.current = { width, height, dpr };
      setSize(sizeRef.current);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [node, active]);
  return { setNode, sizeRef, size, node };
}
