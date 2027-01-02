import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function menuTrigger(show, actions) {
  function open(event) {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget;
    const rect = anchor.getBoundingClientRect();
    const pointer = event.clientX || event.clientY;
    show({ anchor, actions, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom });
  }
  return {
    "aria-haspopup": "menu",
    onContextMenu: open,
    onKeyDown(event) {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) open(event);
    }
  };
}

export function ActionMenu({ menu, setMenu, label, className }) {
  const ref = useRef(null);
  function dismiss() {
    setMenu(null);
    menu.anchor.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const box = ref.current;
    box.style.left = Math.max(6, Math.min(menu.x, innerWidth - box.offsetWidth - 6)) + "px";
    box.style.top = Math.max(6, Math.min(menu.y, innerHeight - box.offsetHeight - 6)) + "px";
    box.firstElementChild.focus({ preventScroll: true });
    const close = () => setMenu(null);
    const outside = event => { if (!box.contains(event.target)) close(); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    // Ignore delayed scroll notifications from bringing the clicked row into view.
    const anchor = menu.anchor.getBoundingClientRect();
    const scrolled = () => {
      const rect = menu.anchor.getBoundingClientRect();
      if (rect.left !== anchor.left || rect.top !== anchor.top) close();
    };
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu, setMenu]);

  function keyDown(event) {
    event.stopPropagation();
    const items = [...ref.current.children];
    const index = items.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      dismiss();
    }
  }

  return createPortal(<div ref={ref} role="menu" aria-label={label} className={className}
    onKeyDown={keyDown} onContextMenu={event => event.preventDefault()}>
    {menu.actions.map(([Icon, label, action]) => <button type="button" role="menuitem" tabIndex={-1}
      key={label} onClick={() => { dismiss(); action(); }}>
      <Icon size={14}/>{label}
    </button>)}
  </div>, document.body);
}
