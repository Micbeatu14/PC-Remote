// Connects to the PC Remote program running on this PC and passes remote
// buttons to the YouTube / Crunchyroll tab in the window you're looking at.
const SERVER = "ws://127.0.0.1:8765/ext";
let ws = null;
let retryTimer = null;

function connect() {
  if (ws && ws.readyState <= 1) return;           // connecting or open
  clearTimeout(retryTimer);
  try { ws = new WebSocket(SERVER); } catch { return retry(); }
  ws.onopen = () => ws.send(JSON.stringify({
    hello: navigator.userAgent.includes("Edg/") ? "Edge" : "Chrome",
  }));
  ws.onmessage = async (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m.id || !m.btn) return;
    const reply = await route(m.btn);
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, ...reply }));
  };
  ws.onclose = () => { ws = null; retry(); };
  ws.onerror = () => {};
}

function retry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, 3000);
}

async function route(btn) {
  let win;
  try {
    win = await chrome.windows.getLastFocused({ populate: true, windowTypes: ["normal", "popup", "app"] });
  } catch { return { handled: false }; }
  if (!win || !win.focused) return { handled: false };   // this browser isn't the window in front
  const tab = (win.tabs || []).find(t => t.active);
  if (!tab) return { handled: false };
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { btn }, { frameId: 0 });
    return r || { handled: false };
  } catch {
    return { handled: false };                           // not a YouTube / Crunchyroll page
  }
}

// Pages ping us so the service worker stays awake and connected.
chrome.runtime.onMessage.addListener((msg, _sender, send) => {
  if (msg === "ping") { connect(); send("pong"); }
});
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.create("pc-remote-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
connect();
