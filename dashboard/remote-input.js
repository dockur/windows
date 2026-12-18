(() => {
  "use strict";

  function createRemoteInputBridge(surface, send, options = {}) {
    if (!surface || typeof send !== "function") throw new TypeError("A surface and input sender are required.");
    const touchEnabled = options.touch !== false;
    const activePointers = new Map();
    const pointerState = new Map();
    let lastTwoFingerY = 0;

    const emit = (event) => {
      try { send(event); } catch { /* A disconnected stream must not crash the dashboard. */ }
    };
    const point = (event) => {
      const rect = surface.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))),
        y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)))
      };
    };
    const pointerButton = (button) => button === 2 ? "right" : button === 1 ? "middle" : "left";

    function onPointerDown(event) {
      if (event.pointerType === "touch" && !touchEnabled) return;
      surface.focus({ preventScroll: true });
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
      if (event.pointerType === "touch" && activePointers.size === 2) {
        for (const [id, state] of pointerState) {
          if (state.button) {
            const prior = activePointers.get(id);
            const rect = surface.getBoundingClientRect();
            emit({ type: "pointer", action: "up", x: (prior.x - rect.left) / Math.max(1, rect.width), y: (prior.y - rect.top) / Math.max(1, rect.height), button: state.button, pointerType: "touch" });
          }
          pointerState.set(id, { scrolling: true });
        }
        lastTwoFingerY = [...activePointers.values()].reduce((sum, item) => sum + item.y, 0) / 2;
        pointerState.set(event.pointerId, { scrolling: true });
        return;
      }
      if (activePointers.size > 1 && event.pointerType === "touch") return;
      const p = point(event);
      const button = event.pointerType === "touch" ? "left" : pointerButton(event.button);
      pointerState.set(event.pointerId, { button, startX: event.clientX, startY: event.clientY, moved: false });
      emit({ type: "pointer", action: "down", ...p, button, pointerType: event.pointerType });
      try { surface.setPointerCapture(event.pointerId); } catch { /* Capture is not available in every embedded surface. */ }
      if (event.pointerType === "touch") event.preventDefault();
    }

    function onPointerMove(event) {
      const prior = activePointers.get(event.pointerId);
      if (!prior) return;
      activePointers.set(event.pointerId, { ...prior, x: event.clientX, y: event.clientY });
      if (event.pointerType === "touch" && activePointers.size >= 2) {
        const avgY = [...activePointers.values()].reduce((sum, item) => sum + item.y, 0) / activePointers.size;
        const delta = lastTwoFingerY - avgY;
        if (Math.abs(delta) > 1) emit({ type: "scroll", deltaY: Math.round(delta * 1.5), deltaX: 0 });
        lastTwoFingerY = avgY;
        event.preventDefault();
        return;
      }
      const state = pointerState.get(event.pointerId);
      if (!state) return;
      if (Math.abs(event.clientX - state.startX) + Math.abs(event.clientY - state.startY) > 5) state.moved = true;
      emit({ type: "pointer", action: "move", ...point(event), pointerType: event.pointerType });
      if (event.pointerType === "touch") event.preventDefault();
    }

    function onPointerUp(event) {
      const state = pointerState.get(event.pointerId);
      if (state?.button) {
        emit({ type: "pointer", action: "up", ...point(event), button: state.button, pointerType: event.pointerType });
      }
      pointerState.delete(event.pointerId);
      activePointers.delete(event.pointerId);
    }

    function onWheel(event) {
      emit({ type: "scroll", deltaX: Math.round(event.deltaX), deltaY: Math.round(event.deltaY) });
      event.preventDefault();
    }

    function onKey(event, action) {
      if (event.target !== surface && !surface.contains(event.target)) return;
      // Keep browser/console navigation shortcuts local; forward ordinary desktop keys.
      if (event.ctrlKey || event.metaKey || (event.altKey && event.key === "Tab") || event.key === "F5" || event.key === "F11" || event.key === "Escape") return;
      emit({
        type: "key", action, key: event.key, code: event.code,
        shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey,
        repeat: event.repeat
      });
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " ", "PageUp", "PageDown", "Home", "End"].includes(event.key)) event.preventDefault();
    }

    surface.addEventListener("pointerdown", onPointerDown);
    surface.addEventListener("pointermove", onPointerMove);
    surface.addEventListener("pointerup", onPointerUp);
    surface.addEventListener("pointercancel", onPointerUp);
    surface.addEventListener("wheel", onWheel, { passive: false });
    const onKeyDown = (event) => onKey(event, "down");
    const onKeyUp = (event) => onKey(event, "up");
    const onContextMenu = (event) => event.preventDefault();
    surface.addEventListener("keydown", onKeyDown);
    surface.addEventListener("keyup", onKeyUp);
    surface.addEventListener("contextmenu", onContextMenu);
    surface.style.touchAction = "none";
    surface.tabIndex = surface.tabIndex >= 0 ? surface.tabIndex : 0;

    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const rect = surface.getBoundingClientRect();
      emit({ type: "viewport", width: Math.round(rect.width), height: Math.round(rect.height), pixelRatio: Math.min(window.devicePixelRatio || 1, 2) });
    }) : null;
    observer?.observe(surface);

    return {
      sendText(text) {
        if (typeof text === "string" && text.length <= 2000) emit({ type: "text", text });
      },
      sendButton(button, action) {
        if (["left", "right", "middle"].includes(button) && ["down", "up", "click"].includes(action)) {
          emit({ type: "pointer", action, button, x: 0.5, y: 0.5, pointerType: "virtual" });
        }
      },
      sendKey(key, code, action, modifiers = {}) {
        if (typeof key === "string" && typeof code === "string" && ["down", "up"].includes(action)) {
          emit({ type: "key", action, key, code, shift: Boolean(modifiers.shift), ctrl: false, alt: false, repeat: false });
        }
      },
      destroy() {
        observer?.disconnect();
        surface.removeEventListener("pointerdown", onPointerDown);
        surface.removeEventListener("pointermove", onPointerMove);
        surface.removeEventListener("pointerup", onPointerUp);
        surface.removeEventListener("pointercancel", onPointerUp);
        surface.removeEventListener("wheel", onWheel);
        surface.removeEventListener("keydown", onKeyDown);
        surface.removeEventListener("keyup", onKeyUp);
        surface.removeEventListener("contextmenu", onContextMenu);
        activePointers.clear();
        pointerState.clear();
      }
    };
  }

  window.ApexRemoteInput = Object.freeze({ createRemoteInputBridge });
})();
