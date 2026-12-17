(() => {
  "use strict";

  const machine = document.querySelector("#machines .machine");
  if (!machine) return;

  const style = document.createElement("style");
  style.textContent = `
    .apex-connect{margin-top:16px;padding:16px;border:1px solid #e5eaf3;border-radius:14px;background:#fff}
    .apex-connect h4{margin:0 0 5px;font-size:14px}
    .apex-connect p{margin:0 0 13px;color:#778198;font-size:12px}
    .apex-fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
    .apex-fields label{display:grid;gap:5px;color:#59657a;font-size:11px;font-weight:700}
    .apex-fields input{min-width:0;width:100%;padding:10px;border:1px solid #dfe5ef;border-radius:9px;color:#172033;background:#fff}
    .apex-connect button{border:0;border-radius:9px;padding:10px 13px;font-weight:700;font-size:12px;cursor:pointer}
    .apex-connect button:disabled{opacity:.5;cursor:not-allowed}
    .apex-primary{background:#2864e8;color:#fff}.apex-secondary{background:#eef2f8;color:#4f5b70}
    .apex-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
    .apex-status{margin-top:12px;padding:10px 12px;border-radius:9px;background:#f3f5f9;color:#657086;font-size:12px}
    .apex-status[data-kind="good"]{background:#eaf7f0;color:#176b49}
    .apex-status[data-kind="bad"]{background:#fff0ee;color:#a23a31}
    .apex-machine-state{font-weight:750}
    @media(max-width:650px){.apex-fields{grid-template-columns:1fr}}
  `;
  document.head.append(style);

  const panel = document.createElement("section");
  panel.className = "apex-connect";
  panel.innerHTML = `
    <h4>Apex Cloud connection</h4>
    <p>Connect this dashboard to your deployed Apex Cloud management API.</p>
    <div class="apex-fields">
      <label>API address<input id="apexApiUrl" type="url" inputmode="url" autocomplete="url" placeholder="https://your-api.example.com"></label>
      <label>Access token<input id="apexApiToken" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your API token"></label>
    </div>
    <div class="apex-row">
      <button class="apex-primary" id="apexConnect" type="button">Connect</button>
      <button class="apex-secondary" id="apexRefresh" type="button" disabled>Refresh status</button>
    </div>
    <div class="apex-status" id="apexMessage" role="status" aria-live="polite">Not connected. Your token is kept only in this page's memory.</div>
    <div class="apex-row" id="apexMachineActions" hidden>
      <button class="apex-primary" data-action="start" type="button">Start Windows</button>
      <button class="apex-secondary" data-action="restart" type="button">Restart</button>
      <button class="apex-secondary" data-action="stop" type="button">Stop</button>
    </div>
  `;
  machine.insertAdjacentElement("afterend", panel);

  const $ = (id) => document.getElementById(id);
  const urlInput = $("apexApiUrl");
  const tokenInput = $("apexApiToken");
  urlInput.value = window.location.origin;
  const message = $("apexMessage");
  const connectButton = $("apexConnect");
  const refreshButton = $("apexRefresh");
  const actionRow = $("apexMachineActions");
  let apiBase = "";
  let token = "";
  let busy = false;

  function show(text, kind = "") {
    message.textContent = text;
    message.dataset.kind = kind;
  }

  function normalizeBase(value) {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      throw new Error("For remote connections, use an HTTPS API address.");
    }
    return parsed.origin + parsed.pathname.replace(/\/$/, "");
  }

  async function request(path, options = {}) {
    const response = await fetch(apiBase + path, {
      ...options,
      headers: {
        ...(options.headers || {}),
        ...(token ? { Authorization: "Bearer " + token } : {})
      },
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "API request failed (" + response.status + ")");
    return data;
  }

  async function refreshStatus() {
    const status = await request("/api/status");
    const state = status.running ? "Running" : (status.state || "Stopped");
    const details = [
      status.cpuPercent == null ? null : "CPU " + status.cpuPercent + "%",
      status.memoryUsageBytes == null ? null : "Memory " + (status.memoryUsageBytes / 1073741824).toFixed(1) + " GB"
    ].filter(Boolean).join(" · ");
    const machineStatus = machine.querySelector(".status");
    if (machineStatus) {
      machineStatus.textContent = state + (details ? " · " + details : "");
      machineStatus.style.color = status.running ? "#16845b" : "#9a6a17";
    }
    show("Connected to " + (status.name || "Windows VM") + " · " + state + (details ? " · " + details : ""), "good");
    actionRow.hidden = false;
    refreshButton.disabled = false;
  }

  async function connect() {
    if (busy) return;
    busy = true;
    connectButton.disabled = true;
    try {
      apiBase = normalizeBase(urlInput.value.trim());
      token = tokenInput.value;
      if (!token) throw new Error("Enter the access token for your API.");
      show("Checking API and verifying access…");
      const health = await fetch(apiBase + "/api/health", { cache: "no-store" });
      if (!health.ok) throw new Error("The API health check failed (" + health.status + ").");
      await refreshStatus();
      tokenInput.value = "";
    } catch (error) {
      token = "";
      apiBase = "";
      actionRow.hidden = true;
      refreshButton.disabled = true;
      show(error.message || "Could not connect.", "bad");
    } finally {
      busy = false;
      connectButton.disabled = false;
    }
  }

  connectButton.addEventListener("click", connect);
  refreshButton.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    refreshButton.disabled = true;
    try { await refreshStatus(); }
    catch (error) { show(error.message || "Status refresh failed.", "bad"); }
    finally { busy = false; refreshButton.disabled = false; }
  });

  actionRow.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button || busy) return;
    busy = true;
    actionRow.querySelectorAll("button").forEach(item => item.disabled = true);
    try {
      const action = button.dataset.action;
      show("Sending " + action + " request…");
      await request("/api/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      });
      show("Request accepted. Checking machine status…");
      await new Promise(resolve => setTimeout(resolve, 1200));
      await refreshStatus();
    } catch (error) {
      show(error.message || "Machine action failed.", "bad");
    } finally {
      busy = false;
      actionRow.querySelectorAll("button").forEach(item => item.disabled = false);
    }
  });
})();
