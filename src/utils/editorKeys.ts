export function hasEditingFocus(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return true;
  const target = event.target;
  return target instanceof HTMLElement && (target.isContentEditable ||
    Boolean(target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false]),.cm-editor,[role=dialog],dialog")));
}
