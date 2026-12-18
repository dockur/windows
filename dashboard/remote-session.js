(() => {
  "use strict";

  function mount(container, options = {}) {
    const surface = options.surface;
    const sendInput = options.sendInput;
    if (!container || !surface || typeof sendInput !== "function" || !window.ApexRemoteInput) {
      throw new TypeError("A connected stream surface, input sender, and ApexRemoteInput are required.");
    }

    const requestedClient = options.client || new URLSearchParams(location.search).get("client");
    const mode = requestedClient === "xbox" ? "xbox" : "touch";
    const shell = document.createElement("section");
    shell.className = "apex-remote-session";
    shell.dataset.client = mode;
    const toolbar = document.createElement("div");
    toolbar.className = "apex-remote-toolbar";
    const hint = document.createElement("span");
    hint.className = "apex-remote-hint";
    hint.textContent = mode === "xbox"
      ? "Keyboard + mouse mode · Click the desktop to focus, then use your connected keyboard and mouse."
      : "Touch desktop · Tap to click, drag to move, use two fingers to scroll.";
    const fullscreen = document.createElement("button");
    fullscreen.type = "button";
    fullscreen.textContent = "Full screen";
    fullscreen.addEventListener("click", () => {
      if (shell.requestFullscreen) shell.requestFullscreen().catch(() => {});
    });
    toolbar.append(hint, fullscreen);

    const viewport = document.createElement("div");
    viewport.className = "apex-remote-viewport";
    viewport.setAttribute("role", "application");
    viewport.setAttribute("aria-label", "Remote Windows desktop");
    viewport.append(surface);

    const controls = document.createElement("div");
    controls.className = "apex-remote-touch-controls";
    for (const [label, button] of [["Left click", "left"], ["Right click", "right"], ["Middle click", "middle"]]) {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = label;
      control.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        bridge.sendButton(button, "down");
        bridge.sendButton(button, "up");
      });
      controls.append(control);
    }

    const keyboardToggle = document.createElement("button");
    keyboardToggle.type = "button";
    keyboardToggle.className = "apex-remote-keyboard-toggle";
    keyboardToggle.textContent = "Show on-screen keyboard";
    keyboardToggle.setAttribute("aria-expanded", "false");
    const keyboard = document.createElement("div");
    keyboard.className = "apex-remote-keyboard";
    keyboard.hidden = true;
    const keyRows = [
      [["1","Digit1"],["2","Digit2"],["3","Digit3"],["4","Digit4"],["5","Digit5"],["6","Digit6"],["7","Digit7"],["8","Digit8"],["9","Digit9"],["0","Digit0"]],
      [..."qwertyuiop"].map((key) => [key,"Key"+key.toUpperCase()]),
      [..."asdfghjkl"].map((key) => [key,"Key"+key.toUpperCase()]),
      [["Shift","ShiftLeft"], ...[..."zxcvbnm"].map((key) => [key,"Key"+key.toUpperCase()]), ["Backspace","Backspace"]],
      [["Enter","Enter"],["Space","Space"]]
    ];
    for (const rowData of keyRows) {
      const row = document.createElement("div");
      row.className = "apex-key-row";
      for (const [label, code] of rowData) {
        const key = document.createElement("button");
        key.type = "button";
        key.className = label.length > 1 ? "apex-key wide" : "apex-key";
        key.textContent = label === "Space" ? "Space" : label;
        const value = label === "Space" ? " " : label.length === 1 ? label : label;
        let pressed = false;
        key.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          if (pressed) return;
          pressed = true;
          bridge.sendKey(value, code, "down");
        });
        const release = () => {
          if (!pressed) return;
          pressed = false;
          bridge.sendKey(value, code, "up");
        };
        key.addEventListener("pointerup", release);
        key.addEventListener("pointercancel", release);
        key.addEventListener("lostpointercapture", release);
        row.append(key);
      }
      keyboard.append(row);
    }
    keyboardToggle.addEventListener("click", () => {
      keyboard.hidden = !keyboard.hidden;
      keyboardToggle.setAttribute("aria-expanded", String(!keyboard.hidden));
      keyboardToggle.textContent = keyboard.hidden ? "Show on-screen keyboard" : "Hide on-screen keyboard";
    });

    shell.append(toolbar, viewport, controls, keyboardToggle, keyboard);
    container.replaceChildren(shell);
    viewport.append(surface);

    const bridge = window.ApexRemoteInput.createRemoteInputBridge(surface, sendInput, { touch: mode !== "xbox" });
    const style = document.createElement("style");
    style.textContent = `
      .apex-remote-session{display:grid;gap:10px;width:100%;min-height:0}
      .apex-remote-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .apex-remote-hint{font-size:12px;color:#667188}
      .apex-remote-session button{min-height:44px;padding:10px 14px;border:0;border-radius:9px;background:#2864e8;color:#fff;font-weight:700;cursor:pointer;touch-action:manipulation}
      .apex-remote-viewport{position:relative;width:100%;min-height:240px;aspect-ratio:16/9;background:#101827;border-radius:12px;overflow:hidden;touch-action:none}
      .apex-remote-viewport>*{width:100%;height:100%;object-fit:contain;display:block}
      .apex-remote-viewport:focus-within{outline:2px solid #2864e8;outline-offset:2px}
      .apex-remote-touch-controls{display:flex;gap:8px;flex-wrap:wrap}
      .apex-remote-keyboard-toggle{justify-self:start}
      .apex-remote-keyboard{display:grid;gap:6px;padding:10px;background:#e9edf5;border-radius:12px;touch-action:manipulation}
      .apex-remote-keyboard[hidden]{display:none}
      .apex-key-row{display:flex;justify-content:center;gap:5px}
      .apex-key-row .apex-key{flex:1;min-width:0;max-width:72px;min-height:44px;padding:8px 5px;background:#fff;color:#263248;border:1px solid #d5dce8;box-shadow:0 2px 0 #c7cfdd}
      .apex-key-row .apex-key.wide{max-width:110px}
      .apex-remote-session[data-client=xbox] .apex-remote-touch-controls,
      .apex-remote-session[data-client=xbox] .apex-remote-keyboard-toggle,
      .apex-remote-session[data-client=xbox] .apex-remote-keyboard{display:none}
      @media(max-width:700px){.apex-remote-viewport{aspect-ratio:4/3;min-height:220px}.apex-remote-toolbar button{width:100%}.apex-key-row{gap:3px}.apex-key-row .apex-key{font-size:12px;padding:7px 2px}}
      @media(orientation:portrait) and (max-width:900px){.apex-remote-viewport{aspect-ratio:3/4}}
    `;
    shell.append(style);

    return {
      bridge,
      destroy() {
        bridge.destroy();
        container.replaceChildren();
      }
    };
  }

  window.ApexRemoteSession = Object.freeze({ mount });
})();
