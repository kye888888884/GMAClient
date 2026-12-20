import { forwardRef, useRef, useState } from "react";
import { flushWorkspace } from "../utils/useAutoSaveResource";

// The editor owns the raw value. A temporary string only exists during typing.
export const DeferredInput = forwardRef(function DeferredInput({
  value, onCommit, numeric = false, min, max, allowEmpty = false, ...props
}, ref) {
  const [draft, setDraft] = useState(null);
  const cancel = useRef(false);
  const display = String(value ?? "");
  function commit(event) {
    const raw = event.currentTarget.value.trim();
    setDraft(null);
    if (cancel.current || draft === null || raw === display || (!allowEmpty && !raw)) {
      cancel.current = false;
      return;
    }
    if (numeric) {
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return;
      const number = Number(raw);
      if (!Number.isFinite(number) || number < min || number > max ||
          (Number.isInteger(number) && !Number.isSafeInteger(number)) ||
          (display !== "" && number === Number(display))) return;
    }
    onCommit(raw);
  }
  return <input {...props} ref={ref} type="text" inputMode={numeric ? "decimal" : undefined}
    value={draft ?? display}
    onChange={event => setDraft(event.target.value)}
    onBlur={commit} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      const save = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
      if (!save && event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel.current = event.key === "Escape";
      event.currentTarget.blur();
      if (save) window.setTimeout(flushWorkspace, 0);
    }} />;
});
