(() => {
  "use strict";
  function mount(container, stream, options = {}) {
    if (!container || !stream || !window.Guacamole) throw new Error("The remote desktop client library or stream details are unavailable.");
    const mode = options.client || new URLSearchParams(location.search).get("client");
    const touchMode = mode !== "xbox";
    const shell = document.createElement("section");
    shell.className = "apex-guac-session";
    const toolbar = document.createElement("div");
    toolbar.className = "apex-guac-toolbar";
    const status = document.createElement("span");
    status.className = "apex-guac-status";
    status.textContent = "Connecting to your private Windows PC…";
    const fullscreen = document.createElement("button");
    fullscreen.type = "button";
    fullscreen.textContent = "Full screen";
    const disconnect = document.createElement("button");
    disconnect.type = "button";
    disconnect.className = "apex-guac-disconnect";
    disconnect.textContent = "Disconnect";
    toolbar.append(status, fullscreen, disconnect);
    const viewport = document.createElement("div");
    viewport.className = "apex-guac-viewport";
    const keyboard = document.createElement("div");
    keyboard.className = "apex-guac-keyboard";
    keyboard.hidden = !touchMode;
    const keyboardToggle = document.createElement("button");
    keyboardToggle.type = "button";
    keyboardToggle.textContent = "Show keyboard";
    keyboardToggle.hidden = !touchMode;
    const display = document.createElement("div");
    display.className = "apex-guac-display";
    viewport.append(display);
    shell.append(toolbar, viewport, keyboardToggle, keyboard);
    container.replaceChildren(shell);

    const tunnelUrl = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + stream.endpoint;
    const tunnel = new Guacamole.WebSocketTunnel(tunnelUrl);
    const client = new Guacamole.Client(tunnel);
    const element = client.getDisplay().getElement();
    element.style.width = "100%";
    element.style.height = "100%";
    element.style.display = "block";
    element.tabIndex = 0;
    display.append(element);
    display.addEventListener("click", () => element.focus());

    const mouse = new Guacamole.Mouse(element);
    mouse.onmousedown = mouse.onmouseup = mouse.onmousemove = (state) => client.sendMouseState(state);
    const touchpad = new Guacamole.Touchpad(element);
    touchpad.onmousedown = touchpad.onmouseup = touchpad.onmousemove = (state) => client.sendMouseState(state);
    const input = new Guacamole.Keyboard(element);
    input.onkeydown = (keysym) => client.sendKeyEvent(true, keysym);
    input.onkeyup = (keysym) => client.sendKeyEvent(false, keysym);

    const special = { Shift: 0xffe1, Ctrl: 0xffe3, Alt: 0xffe9, Backspace: 0xff08, Enter: 0xff0d, Space: 0x20 };
    const rows = [
      ["1","2","3","4","5","6","7","8","9","0"],
      ["q","w","e","r","t","y","u","i","o","p"],
      ["a","s","d","f","g","h","j","k","l"],
      ["Shift","z","x","c","v","b","n","m","Backspace"],
      ["Ctrl","Alt","Space","Enter"]
    ];
    for (const values of rows) {
      const row = document.createElement("div");
      row.className = "apex-guac-key-row";
      for (const label of values) {
        const key = document.createElement("button");
        key.type = "button";
        key.textContent = label === "Space" ? " " : label;
        key.className = label.length > 1 ? "apex-guac-key wide" : "apex-guac-key";
        const keysym = special[label] || label.codePointAt(0);
        let pressed = false;
        const down = (event) => {
          event.preventDefault();
          if (pressed) return;
          pressed = true;
          if (key.setPointerCapture) key.setPointerCapture(event.pointerId);
          client.sendKeyEvent(true, keysym);
        };
        const up = (event) => {
          if (event) event.preventDefault();
          if (!pressed) return;
          pressed = false;
          client.sendKeyEvent(false, keysym);
        };
        key.addEventListener("pointerdown", down);
        key.addEventListener("pointerup", up);
        key.addEventListener("pointercancel", up);
        key.addEventListener("lostpointercapture", up);
        row.append(key);
      }
      keyboard.append(row);
    }
    keyboardToggle.addEventListener("click", () => {
      keyboard.hidden = !keyboard.hidden;
      keyboardToggle.textContent = keyboard.hidden ? "Show keyboard" : "Hide keyboard";
    });
    fullscreen.addEventListener("click", () => {
      if (shell.requestFullscreen) shell.requestFullscreen().catch(() => {});
    });
    disconnect.addEventListener("click", () => client.disconnect());
    client.onerror = (error) => {
      status.textContent = "Desktop connection error: " + (error.message || "The remote PC disconnected.");
      status.dataset.kind = "bad";
    };
    client.onstatechange = (state) => {
      if (state === Guacamole.Client.State.CONNECTED) {
        status.textContent = touchMode ? "Connected · touch controls and on-screen keyboard ready" : "Connected · keyboard and mouse ready";
        status.dataset.kind = "good";
      } else if (state === Guacamole.Client.State.DISCONNECTING || state === Guacamole.Client.State.DISCONNECTED) {
        status.textContent = "Desktop disconnected.";
        status.dataset.kind = "";
      } else if (state === Guacamole.Client.State.CONNECTING) {
        status.textContent = "Connecting to your private Windows PC…";
      }
    };
    const rect = viewport.getBoundingClientRect();
    const params = new URLSearchParams({
      token: stream.authToken,
      GUAC_DATA_SOURCE: stream.dataSource,
      GUAC_ID: stream.connectionId,
      GUAC_TYPE: "c",
      GUAC_WIDTH: String(Math.max(640, Math.round(rect.width || 1280))),
      GUAC_HEIGHT: String(Math.max(480, Math.round(rect.height || 720))),
      GUAC_DPI: String(Math.round((window.devicePixelRatio || 1) * 96)),
      GUAC_TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    });
    params.append("GUAC_AUDIO", "audio/L16");
    params.append("GUAC_IMAGE", "image/png");
    params.append("GUAC_IMAGE", "image/jpeg");
    client.connect(params.toString());

    const style = document.createElement("style");
    style.textContent = [
      ".apex-guac-session{display:grid;gap:10px;width:100%;margin-top:14px}",
      ".apex-guac-toolbar{display:flex;align-items:center;gap:9px;flex-wrap:wrap}",
      ".apex-guac-status{flex:1;min-width:200px;font-size:12px;color:#657086}",
      ".apex-guac-status[data-kind=good]{color:#176b49}.apex-guac-status[data-kind=bad]{color:#a23a31}",
      ".apex-guac-session button{border:0;border-radius:9px;padding:10px 13px;min-height:42px;background:#2864e8;color:white;font:700 12px/1.2 system-ui;cursor:pointer;touch-action:manipulation}",
      ".apex-guac-session .apex-guac-disconnect{background:#eef2f8;color:#4f5b70}",
      ".apex-guac-viewport{width:100%;aspect-ratio:16/9;min-height:260px;max-height:75vh;overflow:hidden;background:#101827;border-radius:12px;touch-action:none}",
      ".apex-guac-display,.apex-guac-display>*{width:100%;height:100%;overflow:hidden;touch-action:none}",
      ".apex-guac-keyboard{display:grid;gap:6px;padding:10px;background:#e9edf5;border-radius:12px}",
      ".apex-guac-keyboard[hidden]{display:none}",
      ".apex-guac-key-row{display:flex;justify-content:center;gap:5px}",
      ".apex-guac-key-row .apex-guac-key{flex:1;min-width:0;max-width:72px;min-height:44px;padding:8px 5px;background:#fff;color:#263248;border:1px solid #d5dce8;box-shadow:0 2px 0 #c7cfdd}",
      ".apex-guac-key-row .apex-guac-key.wide{max-width:110px}",
      "@media(max-width:700px){.apex-guac-viewport{aspect-ratio:4/3;min-height:220px}.apex-guac-toolbar button{width:100%}.apex-guac-key-row{gap:3px}.apex-guac-key-row .apex-guac-key{font-size:12px;padding:7px 2px}}",
      "@media(orientation:portrait) and (max-width:900px){.apex-guac-viewport{aspect-ratio:3/4}}"
    ].join("");
    shell.append(style);
    return { client, disconnect() { client.disconnect(); container.replaceChildren(); } };
  }
  window.ApexGuacClient = Object.freeze({ mount });
})();
