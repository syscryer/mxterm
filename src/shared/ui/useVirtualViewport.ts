import { useLayoutEffect, useState, type RefObject } from "react";

// Scroll offsets inside a single row do not change the rendered window.
export function useVirtualViewport(
  ref: RefObject<HTMLElement | null>,
  rowStep: number,
  itemCount: number,
) {
  const [viewport, setViewport] = useState({ scrollTop: 0, viewportHeight: 640 });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !itemCount) return;
    const sync = () => {
      const scrollTop = Math.floor(node.scrollTop / rowStep) * rowStep;
      const viewportHeight = node.clientHeight;
      setViewport((current) =>
        current.scrollTop === scrollTop && current.viewportHeight === viewportHeight
          ? current
          : { scrollTop, viewportHeight },
      );
    };
    sync();
    node.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", sync);
    };
  }, [itemCount, ref, rowStep]);

  return viewport;
}
