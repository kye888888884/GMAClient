// A browser may disallow site storage or run out of quota. Keep editor
// preferences for this tab in that case. Project files live on the server.
const fallback = new Map<string, string | null>()

export function readPreference(key: string) {
  if (fallback.has(key)) return fallback.get(key) ?? null
  try { return localStorage.getItem(key) }
  catch { return null }
}

export function writePreference(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    fallback.delete(key)
  } catch {
    fallback.set(key, value)
  }
}
