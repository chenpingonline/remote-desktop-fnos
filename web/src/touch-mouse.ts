type Point = { x: number; y: number };
type Tap = { point: Point; time: number };
type Gesture = {
  id: number;
  start: Point;
  doubleTap?: Point;
  mode: "pending" | "scroll" | "drag";
  axis: "x" | "y";
  last: Point;
  remainder: number;
};

const tapSlop = 8;
const doubleTapTime = 300;
const scrollStep = 24;
// Guacamole mouse mask bits, also used for VNC buttons 4–7.
const wheel = { x: [32, 64], y: [8, 16] };

export function bindTouchMouse(element: HTMLElement, send: (point: Point, mask: number) => void) {
  let gesture: Gesture | undefined;
  let lastTap: Tap | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(holdTimer);
    if (gesture?.mode === "drag") send(gesture.last, 0);
    gesture = undefined;
    lastTap = undefined;
  }

  const pointOf = (touch: Touch): Point => ({ x: touch.clientX, y: touch.clientY });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  function click(point: Point, button: number) {
    send(point, 0);
    send(point, button);
    send(point, 0);
  }

  element.addEventListener("touchstart", event => {
    event.preventDefault();
    if (event.touches.length !== 1) {
      reset();
      return;
    }
    const touch = event.touches[0];
    const start = pointOf(touch);
    const doubleTap = lastTap && performance.now() - lastTap.time <= doubleTapTime
      && distance(start, lastTap.point) <= tapSlop ? lastTap.point : undefined;
    const next: Gesture = { id: touch.identifier, start, doubleTap, mode: "pending", axis: "y", last: start, remainder: 0 };
    gesture = next;
    lastTap = undefined;
    holdTimer = setTimeout(() => {
      if (doubleTap) {
        // A quick tap followed by a held touch keeps left-button dragging available.
        next.mode = "drag";
        next.last = doubleTap;
        send(doubleTap, 1);
      } else {
        click(start, 4);
        reset();
      }
    }, doubleTap ? 250 : 500);
  }, { passive: false });

  element.addEventListener("touchmove", event => {
    event.preventDefault();
    const touch = event.touches[0];
    if (!gesture || event.touches.length !== 1 || touch.identifier !== gesture.id) return;
    const point = pointOf(touch);
    if (gesture.mode === "drag") {
      gesture.last = point;
      send(point, 1);
      return;
    }

    const firstMove = gesture.mode === "pending";
    if (firstMove) {
      const dx = point.x - gesture.start.x;
      const dy = point.y - gesture.start.y;
      if (Math.hypot(dx, dy) <= tapSlop) return;
      clearTimeout(holdTimer);
      gesture.mode = "scroll";
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }

    // Move the page with the finger. Keep the cursor at the initial scroll target.
    const axis = gesture.axis;
    gesture.remainder += gesture.last[axis] - point[axis];
    gesture.last = point;
    if (firstMove) send(gesture.start, 0);
    let step = firstMove ? tapSlop : scrollStep;
    while (Math.abs(gesture.remainder) >= step) {
      const direction = Math.sign(gesture.remainder);
      send(gesture.start, wheel[axis][direction < 0 ? 0 : 1]);
      send(gesture.start, 0);
      gesture.remainder -= direction * step;
      step = scrollStep;
    }
  }, { passive: false });

  element.addEventListener("touchend", event => {
    event.preventDefault();
    const touch = event.changedTouches[0];
    if (!gesture || event.touches.length || touch.identifier !== gesture.id) return;
    const point = pointOf(touch);
    const tap = gesture.mode === "pending" && distance(point, gesture.start) <= tapSlop;
    const snapped = gesture.doubleTap;
    reset();
    if (!tap) return;
    click(snapped ?? point, 1);
    if (!snapped) lastTap = { point, time: performance.now() };
  }, { passive: false });
  element.addEventListener("touchcancel", reset);
  return reset;
}
