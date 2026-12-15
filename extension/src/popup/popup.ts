const statusPill = document.getElementById("status-pill");
const btnTakeover = document.getElementById("btn-takeover");
const btnHandback = document.getElementById("btn-handback");
const btnKill = document.getElementById("btn-kill");

async function refreshStatus(): Promise<void> {
  const response = (await chrome.runtime.sendMessage({ type: "get_status" }).catch(() => null)) as
    | { connected?: boolean; controlState?: string }
    | null;

  if (!statusPill) return;
  if (!response?.connected) {
    statusPill.textContent = "Desktop Offline";
    return;
  }
  statusPill.textContent = `Connected · ${response.controlState ?? "idle"}`;
}

btnTakeover?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "user_takeover", trigger: "popup_button" });
  await refreshStatus();
});

btnHandback?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "hand_back_to_rico" });
  await refreshStatus();
});

btnKill?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "emergency_kill_switch", trigger: "popup_button" });
  await refreshStatus();
});

void refreshStatus();
