import type {
  BrowserControlState,
  CoreToExtensionMessage,
  ExtensionToCoreMessage,
} from "@rico/protocol";

const DEFAULT_WS_URL = "ws://127.0.0.1:3010/ws/extension";
const KEEPALIVE_ALARM = "rico_ws_keepalive";

let socket: WebSocket | null = null;
let controlState: BrowserControlState = "idle";
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let activeControlledTabId: number | null = null;
const backgroundTabIds = new Set<number>();

async function getConnectionSettings(): Promise<{ wsUrl: string; authToken: string }> {
  const stored = await chrome.storage.local.get(["ricoWsUrl", "ricoAuthToken"]);
  return {
    wsUrl:
      typeof stored.ricoWsUrl === "string" && stored.ricoWsUrl
        ? stored.ricoWsUrl
        : DEFAULT_WS_URL,
    authToken: typeof stored.ricoAuthToken === "string" ? stored.ricoAuthToken : "",
  };
}

function sendToCore(msg: ExtensionToCoreMessage): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(msg));
  }
}

async function resolveTargetTabId(explicitTabId?: number): Promise<number | null> {
  if (typeof explicitTabId === "number") return explicitTabId;
  if (activeControlledTabId !== null) {
    const existing = await chrome.tabs.get(activeControlledTabId).catch(() => null);
    if (existing?.id) return existing.id;
    activeControlledTabId = null;
  }
  // Prefer a normal web tab (not Rico's own localhost:3000/desktop tab if another tab is open)
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab?.id && !activeTab.url?.includes("localhost:3000/desktop") && !activeTab.url?.includes("127.0.0.1:3000/desktop")) {
    return activeTab.id;
  }
  const allTabs = await chrome.tabs.query({ lastFocusedWindow: true });
  const webTab = allTabs.find(
    (t) =>
      typeof t.id === "number" &&
      t.url &&
      /^https?:\/\//i.test(t.url) &&
      !t.url.includes("/desktop")
  );
  return webTab?.id ?? activeTab?.id ?? null;
}

async function ensureContentScriptAndSend(
  tabId: number,
  msg: CoreToExtensionMessage
): Promise<unknown> {
  const firstTry = await chrome.tabs.sendMessage(tabId, msg).catch(() => null);
  if (firstTry) return firstTry;

  // Inject content.js on-demand for tabs that were already open before extension loaded
  await chrome.scripting
    .executeScript({
      target: { tabId },
      files: ["content.js"],
    })
    .catch(() => null);

  return await chrome.tabs.sendMessage(tabId, msg).catch(() => null);
}

async function waitForTabComplete(tabId: number, timeoutMs = 10000): Promise<chrome.tabs.Tab | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.status === "complete") return tab;
    await new Promise((r) => setTimeout(r, 60));
  }
  return await chrome.tabs.get(tabId).catch(() => null);
}

async function broadcastControlState(nextState: BrowserControlState): Promise<void> {
  controlState = nextState;
  await chrome.storage.local.set({ ricoControlState: nextState });
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (typeof tab.id === "number") {
      chrome.tabs
        .sendMessage(tab.id, { type: "set_control_state", state: nextState })
        .catch(() => {
          // Ignore chrome:// tabs
        });
    }
  }
}

async function handleCoreMessage(msg: CoreToExtensionMessage): Promise<void> {
  switch (msg.type) {
    case "ping":
      sendToCore({ type: "pong", ts: Date.now() });
      return;

    case "set_control_state":
      await broadcastControlState(msg.state);
      return;

    case "emergency_stop":
      await broadcastControlState("killed");
      return;

    case "open_tab": {
      try {
        if (controlState === "killed") {
          await broadcastControlState("idle");
        }
        const isBackground = Boolean(msg.background);
        let tab: chrome.tabs.Tab | undefined;
        if (isBackground) {
          // Silent parallel background tab: active: false, ZERO window focus stealing!
          tab = await chrome.tabs.create({ url: msg.url, active: false });
          if (tab?.id) {
            backgroundTabIds.add(tab.id);
          }
        } else if (msg.newTab || activeControlledTabId === null) {
          tab = await chrome.tabs.create({ url: msg.url, active: true });
        } else {
          const existing = await chrome.tabs.get(activeControlledTabId).catch(() => null);
          if (existing?.id) {
            tab = await chrome.tabs.update(existing.id, { url: msg.url, active: true });
          } else {
            tab = await chrome.tabs.create({ url: msg.url, active: true });
          }
        }
        if (tab?.id) {
          if (!isBackground) {
            activeControlledTabId = tab.id;
            if (typeof tab.windowId === "number") {
              await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
            }
          }
          const loaded = await waitForTabComplete(tab.id, isBackground ? 8000 : 2200);
          sendToCore({
            type: "tab_opened",
            requestId: msg.requestId,
            ok: true,
            tabId: tab.id,
            url: loaded?.url || msg.url,
            title: loaded?.title || msg.url,
            active: !isBackground,
          });
          return;
        }
        sendToCore({
          type: "tab_opened",
          requestId: msg.requestId,
          ok: false,
          error: "FAILED_TO_OPEN_TAB",
        });
      } catch (err) {
        sendToCore({
          type: "tab_opened",
          requestId: msg.requestId,
          ok: false,
          error: err instanceof Error ? err.message : "OPEN_TAB_ERROR",
        });
      }
      return;
    }

    case "focus_tab": {
      try {
        const tab = await chrome.tabs.update(msg.tabId, { active: true });
        backgroundTabIds.delete(msg.tabId);
        activeControlledTabId = msg.tabId;
        if (tab && typeof tab.windowId === "number") {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        sendToCore({
          type: "tab_focused",
          requestId: msg.requestId,
          ok: true,
          tabId: msg.tabId,
        });
      } catch (err) {
        sendToCore({
          type: "tab_focused",
          requestId: msg.requestId,
          ok: false,
          tabId: msg.tabId,
          error: err instanceof Error ? err.message : "FOCUS_TAB_ERROR",
        });
      }
      return;
    }

    case "close_tab": {
      try {
        backgroundTabIds.delete(msg.tabId);
        if (activeControlledTabId === msg.tabId) {
          activeControlledTabId = null;
        }
        await chrome.tabs.remove(msg.tabId);
        sendToCore({
          type: "tab_closed",
          requestId: msg.requestId,
          ok: true,
          tabId: msg.tabId,
        });
      } catch (err) {
        sendToCore({
          type: "tab_closed",
          requestId: msg.requestId,
          ok: false,
          tabId: msg.tabId,
          error: err instanceof Error ? err.message : "CLOSE_TAB_ERROR",
        });
      }
      return;
    }

    case "list_tabs": {
      try {
        const tabs = await chrome.tabs.query({});
        sendToCore({
          type: "tabs_list",
          requestId: msg.requestId,
          ok: true,
          tabs: tabs
            .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === "number")
            .map((t) => ({
              tabId: t.id,
              windowId: t.windowId,
              url: t.url || "",
              title: t.title || "",
              active: Boolean(t.active),
              status: t.status,
            })),
        });
      } catch (err) {
        sendToCore({
          type: "tabs_list",
          requestId: msg.requestId,
          ok: false,
          tabs: [],
          error: err instanceof Error ? err.message : "LIST_TABS_ERROR",
        });
      }
      return;
    }

    case "capture_tab": {
      try {
        const tabId = await resolveTargetTabId(msg.tabId);
        const tab = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;
        if (!tab || typeof tab.windowId !== "number") {
          sendToCore({
            type: "tab_screenshot",
            requestId: msg.requestId,
            ok: false,
            error: "NO_VISIBLE_TAB",
          });
          return;
        }
        // Make sure target tab is active before capturing its visible pixels
        if (!tab.active && tab.id) {
          await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
          await new Promise((r) => setTimeout(r, 80));
        }
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: "jpeg",
          quality: 66,
        });
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, "");
        sendToCore({
          type: "tab_screenshot",
          requestId: msg.requestId,
          ok: true,
          base64,
          url: tab.url || "",
          title: tab.title || "",
        });
      } catch (err) {
        sendToCore({
          type: "tab_screenshot",
          requestId: msg.requestId,
          ok: false,
          error: err instanceof Error ? err.message : "CAPTURE_FAILED",
        });
      }
      return;
    }

    case "snapshot_dom":
    case "act":
    case "highlight": {
      const tabId = await resolveTargetTabId(msg.tabId);
      if (tabId === null) {
        if (msg.type === "act") {
          sendToCore({
            type: "act_result",
            requestId: msg.requestId,
            ok: false,
            error: "NO_ACTIVE_TAB",
          });
        } else if (msg.type === "snapshot_dom") {
          sendToCore({
            type: "dom_snapshot",
            requestId: msg.requestId,
            snapshot: {
              tabId: -1,
              url: "about:blank",
              title: "No active web tab",
              capturedAt: new Date().toISOString(),
              elements: [],
            },
          });
        }
        return;
      }

      if (msg.type === "act") {
        if (msg.action === "go_back") {
          await chrome.tabs.goBack(tabId).catch(() => {});
          sendToCore({ type: "act_result", requestId: msg.requestId, ok: true, summary: "Navigated back" });
          return;
        }
        if (msg.action === "go_forward") {
          await chrome.tabs.goForward(tabId).catch(() => {});
          sendToCore({ type: "act_result", requestId: msg.requestId, ok: true, summary: "Navigated forward" });
          return;
        }
        if (msg.action === "reload") {
          await chrome.tabs.reload(tabId).catch(() => {});
          sendToCore({ type: "act_result", requestId: msg.requestId, ok: true, summary: "Reloaded tab" });
          return;
        }
        if (msg.action === "navigate" && msg.url) {
          const isBg = Boolean(msg.background) || backgroundTabIds.has(tabId);
          await chrome.tabs.update(tabId, { url: msg.url, active: !isBg });
          await waitForTabComplete(tabId, 10000);
          sendToCore({ type: "act_result", requestId: msg.requestId, ok: true, summary: `Opened ${msg.url}` });
          return;
        }
      }

      const isBg =
        (msg.type === "act" && Boolean(msg.background)) ||
        (msg.type === "snapshot_dom" && Boolean(msg.background)) ||
        backgroundTabIds.has(tabId);
      const response = await ensureContentScriptAndSend(tabId, {
        ...msg,
        tabId,
        ...(msg.type === "act" || msg.type === "snapshot_dom" ? { background: isBg } : {}),
      } as CoreToExtensionMessage);
      if (response) {
        sendToCore(response as ExtensionToCoreMessage);
      } else if (msg.type === "act") {
        sendToCore({
          type: "act_result",
          requestId: msg.requestId,
          ok: false,
          error: "TAB_SCRIPT_UNREACHABLE",
        });
      } else if (msg.type === "snapshot_dom") {
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        sendToCore({
          type: "dom_snapshot",
          requestId: msg.requestId,
          snapshot: {
            tabId,
            url: tab?.url || "about:blank",
            title: tab?.title || "Restricted page",
            capturedAt: new Date().toISOString(),
            elements: [],
          },
        });
      }
      return;
    }

    case "blind_fill": {
      const response = await ensureContentScriptAndSend(msg.payload.tabId, msg);
      if (response) {
        sendToCore(response as ExtensionToCoreMessage);
      }
      return;
    }

    case "auth_ok":
      await chrome.storage.local.set({ ricoConnected: true });
      return;
  }
}

async function connectToDesktop(): Promise<void> {
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  const { wsUrl, authToken } = await getConnectionSettings();
  try {
    socket = new WebSocket(wsUrl);
  } catch {
    scheduleReconnect();
    return;
  }

  socket.onopen = () => {
    reconnectAttempts = 0;
    sendToCore({
      type: "hello",
      extensionVersion: chrome.runtime.getManifest().version,
      browserFamily: "chromium",
      authToken,
    });
  };

  socket.onmessage = (event) => {
    try {
      const parsed = JSON.parse(String(event.data)) as CoreToExtensionMessage;
      void handleCoreMessage(parsed);
    } catch {
      // Ignore malformed payloads
    }
  };

  socket.onclose = () => {
    socket = null;
    void chrome.storage.local.set({ ricoConnected: false });
    scheduleReconnect();
  };

  socket.onerror = () => {
    socket?.close();
  };
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectAttempts += 1;
  const delayMs = reconnectAttempts <= 3 ? 1000 : 2500;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectToDesktop();
  }, delayMs);
}

// Keep MV3 service worker always-on and auto-reconnected cleanly
chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      void connectToDesktop();
    } else {
      sendToCore({ type: "pong", ts: Date.now() });
    }
  }
});

chrome.runtime.onStartup.addListener(() => {
  void connectToDesktop();
});

chrome.windows.onFocusChanged.addListener(() => {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    void connectToDesktop();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  backgroundTabIds.delete(tabId);
  if (activeControlledTabId === tabId) {
    activeControlledTabId = null;
  }
});

chrome.tabs.onActivated.addListener(() => {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    void connectToDesktop();
  }
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;
  const typed = message as { type?: string; trigger?: string; tabId?: number };

  if (typed.type === "user_takeover") {
    void broadcastControlState("user_takeover");
    sendToCore({
      type: "user_takeover",
      tabId: sender.tab?.id ?? typed.tabId ?? -1,
      trigger:
        (typed.trigger as "pointermove" | "mousedown" | "keydown" | "popup_button") ??
        "pointermove",
      ts: Date.now(),
    });
    sendResponse({ ok: true });
    return true;
  }

  if (typed.type === "hand_back_to_rico") {
    void broadcastControlState("driving");
    sendToCore({
      type: "hand_back_to_rico",
      tabId: sender.tab?.id ?? typed.tabId ?? -1,
      ts: Date.now(),
    });
    sendResponse({ ok: true });
    return true;
  }

  if (typed.type === "emergency_kill_switch") {
    void broadcastControlState("killed");
    sendToCore({
      type: "emergency_kill_switch",
      trigger: (typed.trigger as "double_esc" | "popup_button") ?? "double_esc",
      ts: Date.now(),
    });
    sendResponse({ ok: true });
    return true;
  }

  if (typed.type === "get_status") {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      void connectToDesktop();
    }
    sendResponse({
      connected: socket?.readyState === WebSocket.OPEN,
      controlState,
    });
    return true;
  }

  return false;
});

void connectToDesktop();
