const delays = [1000, 2000, 5000, 10000, 15000];
const retryDelay = failures => delays[Math.min(failures, delays.length - 1)];

export async function backgroundJson(url, signal, headers) {
  const response = await fetch(url, { signal, headers, priority: "low" });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response.json();
}

// Schedule from completion so slow requests never accumulate. A hidden page
// aborts its request and resumes only after that request has settled.
export function pollVisible(request, interval, timeout = 8000) {
  let stopped = false;
  let timer;
  let inFlight;
  let failures = 0;

  async function run() {
    if (stopped || document.hidden || inFlight) return;
    const controller = new AbortController();
    inFlight = controller;
    const deadline = setTimeout(() => controller.abort(), timeout);
    let delay = interval;
    try {
      await request(controller.signal);
      controller.signal.throwIfAborted();
      failures = 0;
      if (!interval) return stop();
    } catch (error) {
      if (error?.status === 401) return stop();
      delay = retryDelay(failures++);
    } finally {
      clearTimeout(deadline);
      inFlight = null;
      if (!stopped && !document.hidden) timer = setTimeout(run, delay);
    }
  }

  function visibility() {
    clearTimeout(timer);
    if (document.hidden || stopped) inFlight?.abort();
    else timer = setTimeout(run, 0);
  }
  function stop() {
    stopped = true;
    document.removeEventListener("visibilitychange", visibility);
    visibility();
  }
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return stop;
}

export function subscribeProject(onState, onDisconnect) {
  let source;
  let timer;
  let failures = 0;
  let stopped = false;

  function close() {
    clearTimeout(timer);
    source?.close();
    source = null;
  }
  function retry() {
    close(); // Disable EventSource's automatic retry before setting our own.
    onDisconnect();
    if (!stopped && !document.hidden) timer = setTimeout(connect, retryDelay(failures++));
  }
  function connect() {
    if (stopped || document.hidden || source) return;
    try {
      const current = new EventSource("/api/local/events");
      source = current;
      current.onerror = () => { if (current === source) retry(); };
      // The server always sends an initial snapshot, even on an idle project.
      timer = setTimeout(retry, 10000);
      current.onmessage = event => {
        if (current !== source) return;
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (!data?.status) return;
        clearTimeout(timer);
        failures = 0;
        onState(data);
      };
    } catch {
      retry();
    }
  }
  function visibility() {
    close();
    if (!document.hidden) timer = setTimeout(connect, 0);
  }
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", visibility);
    close();
  };
}

export function monitorGame(onStatus, onLogs) {
  let needsFinalLogs = false;
  let lastExit;
  let lastStatusJson = "";
  let lastLogsKey = "";
  return pollVisible(async signal => {
    const state = await backgroundJson("/api/local/game/status", signal);
    signal.throwIfAborted();
    const statusJson = JSON.stringify(state);
    if (statusJson !== lastStatusJson) {
      lastStatusJson = statusJson;
      onStatus(state);
    }
    const active = state.running || state.status === "building" || state.status === "running";
    // Include the last output on exit, even if a short run ended between polls.
    const exit = JSON.stringify([state.lastExitCode, state.lastError?.timestamp]);
    if (active || state.lastExitCode != null && exit !== lastExit) needsFinalLogs = true;
    if (!needsFinalLogs) return;
    const data = await backgroundJson("/api/local/game/logs", signal);
    signal.throwIfAborted();
    const logs = data.logs ?? [];
    const logsKey = `${logs.length}:${logs[0] ?? ""}:${logs[logs.length - 1] ?? ""}`;
    if (logsKey !== lastLogsKey) {
      lastLogsKey = logsKey;
      onLogs(logs);
    }
    lastExit = exit;
    needsFinalLogs = active;
  }, 500);
}
