export function hasEditingFocus(event: KeyboardEvent, owner?: Element | null) {
  if (event.isComposing || event.defaultPrevented) return true;
  if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"], [role="dialog"], dialog[open]')) {
    return true;
  }
  const target = event.target;
  if (owner && (!(target instanceof Element) || !owner.contains(target) || target.closest("[data-shell-tools]"))) return true;
  return target instanceof HTMLElement && (target.isContentEditable ||
    (!owner && Boolean(target.closest(".resource-shell"))) ||
    Boolean(target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false]),.cm-editor,[role=dialog],dialog")));
}
