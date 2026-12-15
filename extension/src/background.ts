import type {
  BrowserControlState,
  CoreToExtensionMessage,
  ExtensionToCoreMessage,
} from "@rico/protocol";

const DEFAULT_WS_URL = "ws://127.0.0.1:3010/ws/extension";

let socket: WebSocket | null = null;
let controlState: BrowserControlState = "idle";
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

async function getConnectionSettings(): Promise<{ wsUrl: string; authToken: string }> {
  const stored = await chrome.storage.local.get(["ricoWsUrl", "ricoAuthToken"]);
  return {
    wsUrl: typeof stored.ricoWsUrl === "string" && stored.ricoWsUrl ? stored.ricoWsUrl : DEFAULT_WS_URL,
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
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return activeTab?.id ?? null;
}

async function broadcastControlState(nextState: BrowserControlState): Promise<void> {
  controlState = nextState;
  await chrome.storage.local.set({ ricoControlState: nextState });
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (typeof tab.id === "number") {
      chrome.tabs.sendMessage(tab.id, { type: "set_control_state", state: nextState }).catch(() => {
        // Ignore tabs without content script (chrome://, extensions, etc.)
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
    case "snapshot_dom":
    case "act":
    case "highlight": {
      const tabId = await resolveTargetTabId(msg.tabId);
      if (tabId === null) {
        if (msg.type === "act") {
          sendToCore({ type: "act_result", requestId: msg.requestId, ok: false, error: "NO_ACTIVE_TAB" });
        }
        return;
      }
      const response = await chrome.tabs.sendMessage(tabId, msg).catch(() => null);
      if (response) {
        sendToCore(response as ExtensionToCoreMessage);
      }
      return;
    }
    case "blind_fill": {
      const response = await chrome.tabs
        .sendMessage(msg.payload.tabId, msg)
        .catch(() => null);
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
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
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
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectToDesktop();
  }, 4000);
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;
  const typed = message as { type?: string; trigger?: string; tabId?: number };

  if (typed.type === "user_takeover") {
    void broadcastControlState("user_takeover");
    sendToCore({
      type: "user_takeover",
      tabId: sender.tab?.id ?? typed.tabId ?? -1,
      trigger: (typed.trigger as "pointermove" | "mousedown" | "keydown" | "popup_button") ?? "pointermove",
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
    sendResponse({
      connected: socket?.readyState === WebSocket.OPEN,
      controlState,
    });
    return true;
  }

  return false;
});

void connectToDesktop();
