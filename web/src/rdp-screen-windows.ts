import Guacamole from "./vendor/guacamole.js";

const screenWidth = 1920;
const screenHeight = 1080;
type DisplaySource = { flatten(): HTMLCanvasElement };
type RemoteInput = {
  key(pressed: boolean, key: number): void;
  mouse(x: number, y: number, mask: number): void;
};
type ScreenWindow = { window: Window; canvas: HTMLCanvasElement; release(): void };

export function createScreenWindows() {
  const screens = new Map<number, ScreenWindow>();
  let frame: ReturnType<typeof setTimeout> | undefined;
  let source: DisplaySource | undefined;

  function live(number: number, screen: ScreenWindow) {
    try {
      if (!screen.window.closed && screen.window.document === screen.canvas.ownerDocument) return true;
    } catch { /* The popup has navigated to another origin. */ }
    screen.release();
    screens.delete(number);
    return false;
  }

  function draw() {
    frame = undefined;
    if (!source || !screens.size) return;
    const frameSource = source.flatten();
    if (frameSource.width !== screenWidth * 2 || frameSource.height !== screenHeight) return;
    for (const [number, screen] of screens) {
      if (!live(number, screen)) continue;
      screen.canvas.getContext("2d")?.drawImage(frameSource, (number - 1) * screenWidth, 0,
        screenWidth, screenHeight, 0, 0, screenWidth, screenHeight);
    }
  }

  function update(display: DisplaySource) {
    if (!screens.size) return;
    source = display;
    if (!frame) frame = setTimeout(draw, 40);
  }

  function open(number: number, title: string, display: DisplaySource, input: RemoteInput) {
    const existing = screens.get(number);
    if (existing && live(number, existing)) {
      existing.window.focus();
      return true;
    }
    const popup = window.open("about:blank", "_blank", "popup,width=960,height=575");
    if (!popup) return false;
    const doc = popup.document;
    doc.title = `${title} · 屏幕 ${number}`;
    doc.documentElement.lang = "zh-CN";
    doc.body.style.cssText = "margin:0;height:100dvh;display:flex;flex-direction:column;background:#11161d;color:white;font:14px system-ui";
    const header = doc.createElement("header");
    header.style.cssText = "display:flex;align-items:center;justify-content:space-between;min-height:40px;padding:0 12px";
    const heading = doc.createElement("strong");
    heading.textContent = doc.title;
    const closeButton = doc.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "关闭分窗";
    closeButton.addEventListener("click", () => popup.close());
    header.append(heading, closeButton);
    const viewport = doc.createElement("main");
    viewport.style.cssText = "min-height:0;flex:1;display:grid;place-items:center;overflow:hidden";
    const canvas = doc.createElement("canvas");
    canvas.width = screenWidth;
    canvas.height = screenHeight;
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", `远程屏幕 ${number}`);
    canvas.style.cssText = "display:block;max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain;touch-action:none";
    viewport.append(canvas);
    doc.body.replaceChildren(header, viewport);

    const keyboard = new Guacamole.Keyboard(canvas);
    const held = new Set<number>();
    keyboard.onkeydown = (key: number) => {
      held.add(key);
      input.key(true, key);
      return false;
    };
    keyboard.onkeyup = (key: number) => {
      held.delete(key);
      input.key(false, key);
    };

    const buttons = [1, 2, 4, 0, 0];
    let mask = 0;
    let cursor = { x: (number - 1) * screenWidth, y: 0 };
    function point(event: MouseEvent | WheelEvent) {
      const bounds = canvas.getBoundingClientRect();
      const scale = Math.min(bounds.width / screenWidth, bounds.height / screenHeight);
      if (!scale) return;
      const localX = (event.clientX - bounds.left - (bounds.width - screenWidth * scale) / 2) / scale;
      const localY = (event.clientY - bounds.top - (bounds.height - screenHeight * scale) / 2) / scale;
      const clamp = (value: number, max: number) => Math.max(0, Math.min(max - 1, Math.floor(value)));
      cursor = { x: (number - 1) * screenWidth + clamp(localX, screenWidth), y: clamp(localY, screenHeight) };
    }
    function release() {
      keyboard.reset();
      for (const key of held) input.key(false, key);
      held.clear();
      if (mask) input.mouse(cursor.x, cursor.y, 0);
      mask = 0;
    }
    canvas.addEventListener("pointerdown", event => {
      const button = buttons[event.button] ?? 0;
      if (!button || event.pointerType !== "mouse") return;
      canvas.focus();
      canvas.setPointerCapture(event.pointerId);
      mask |= button;
      point(event);
      input.mouse(cursor.x, cursor.y, mask);
      event.preventDefault();
    });
    canvas.addEventListener("pointerup", event => {
      if (event.pointerType !== "mouse") return;
      mask &= ~(buttons[event.button] ?? 0);
      point(event);
      input.mouse(cursor.x, cursor.y, mask);
      event.preventDefault();
    });
    canvas.addEventListener("pointermove", event => {
      if (event.pointerType !== "mouse") return;
      point(event);
      input.mouse(cursor.x, cursor.y, mask);
    });
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("blur", release);
    canvas.addEventListener("contextmenu", event => event.preventDefault());
    canvas.addEventListener("wheel", event => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      point(event);
      input.mouse(cursor.x, cursor.y, mask | (event.deltaY < 0 ? 8 : 16));
      input.mouse(cursor.x, cursor.y, mask);
    }, { passive: false });
    popup.addEventListener("blur", release);
    popup.addEventListener("pagehide", () => {
      release();
      if (screens.get(number)?.window === popup) screens.delete(number);
    }, { once: true });
    screens.set(number, { window: popup, canvas, release });
    update(display);
    canvas.focus();
    return true;
  }

  function close() {
    clearTimeout(frame);
    frame = undefined;
    source = undefined;
    for (const [number, screen] of screens) {
      if (!live(number, screen)) continue;
      screen.release();
      screen.window.close();
    }
    screens.clear();
  }

  return { open, update, close, get active() { return screens.size > 0; } };
}
