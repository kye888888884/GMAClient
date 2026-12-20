// Register a single controller for HTTP and trusted in-process callers.
// Only routes explicitly registered here are reachable, never a URL supplied by a model.
export function sharedControllers(app) {
  const handlers = new Map();
  const routes = {};
  for (const method of ["get", "put", "patch", "post", "delete"]) {
    routes[method] = (route, ...middleware) => {
      app[method](route, ...middleware);
      handlers.set(method.toUpperCase() + " " + route, middleware.at(-1));
    };
  }
  async function call(key, name, body = {}, query = {}) {
    const handler = handlers.get(key);
    if (!handler) throw new Error("등록되지 않은 편집 작업입니다. " + key);
    const params = typeof name === "object" ? name : { name };
    let status = 200, result;
    const res = {
      status(code) { status = code; return this; },
      set() { return this; },
      json(data) { result = data; return this; }
    };
    await handler({ agent: true, params, body, query, path: key.split(" ")[1] }, res);
    if (status >= 400 || result?.ok === false || result === undefined) {
      throw new Error(result?.error || key + " 작업 실패");
    }
    return result;
  }
  return { routes, call };
}
