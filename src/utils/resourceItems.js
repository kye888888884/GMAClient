// Reject malformed lists before updating selection or discarding an open draft.
export function resourceItems(items) {
  if (!Array.isArray(items) || items.some(item => typeof item?.name !== "string" || !item.name.trim())) {
    throw new Error("리소스 목록에 올바르지 않은 항목이 있습니다. 파일을 확인한 뒤 새로고침하세요.");
  }
  return items;
}
