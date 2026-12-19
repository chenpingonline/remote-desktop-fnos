export type LongPressAction = "drag" | "right" | "double";
type Point = { x: number; y: number };
type Tap = { point: Point; time: number };
type Gesture = {
  id: number;
  start: Point;
  startedAt: number;
  doubleTap?: Point;
  mode: "pending" | "scroll" | "drag" | "handled";
  axis: "x" | "y";
  last: Point;
  remainder: number;
};

const tapSlop = 8;
const doubleTapTime = 300;
const holdTime = 300;
const scrollStep = 24;
// Guacamole mouse mask bits, also used for VNC buttons 4–7.
const wheel = { x: [32, 64], y: [8, 16] };

export function bindTouchMouse(
  element: HTMLElement,
  send: (point: Point, mask: number) => void,
  longPressAction: () => LongPressAction,
) {
  let gesture: Gesture | undefined;
  let lastTap: Tap | undefined;
  let holdTimer: number | undefined;
  let rightTap: { start: Point; startedAt: number; fingers: Map<number, Point> } | undefined;

  function reset() {
    clearTimeout(holdTimer);
    if (gesture?.mode === "drag") send(gesture.last, 0);
    gesture = undefined;
    rightTap = undefined;
    lastTap = undefined;
  }

  const pointOf = (touch: Touch): Point => ({ x: touch.clientX, y: touch.clientY });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  function click(point: Point, button: number) {
    send(point, 0);
    send(point, button);
    send(point, 0);
  }

  function handleHold() {
    if (gesture?.mode !== "pending") return;
    const action = longPressAction();
    if (action !== "drag") {
      // Consume the rest of this touch, including any movement and release.
      gesture.mode = "handled";
      const point = gesture.start;
      click(point, action === "right" ? 4 : 1);
      if (action === "double") click(point, 1);
      return;
    }
    gesture.mode = "drag";
    send(gesture.start, 0);
    send(gesture.start, 1);
  }

  function isRightTap(event: TouchEvent) {
    const tap = rightTap;
    return tap && event.timeStamp - tap.startedAt < holdTime
      && Array.from(event.changedTouches).every(touch => {
        const start = tap.fingers.get(touch.identifier);
        return start && distance(start, pointOf(touch)) <= tapSlop;
      });
  }

  element.addEventListener("touchstart", event => {
    event.preventDefault();
    if (event.touches.length !== 1) {
      const first = gesture;
      reset();
      if (event.touches.length === 2 && (first?.mode === "pending" || event.changedTouches.length === 2)) {
        const fingers = new Map(Array.from(event.touches, t => [t.identifier, pointOf(t)] as const));
        if (first) fingers.set(first.id, first.start);
        rightTap = {
          start: first?.start ?? pointOf(event.touches[0]),
          startedAt: first?.startedAt ?? event.timeStamp,
          fingers,
        };
      }
      return;
    }
    const touch = event.touches[0];
    const start = pointOf(touch);
    const doubleTap = lastTap && performance.now() - lastTap.time <= doubleTapTime
      && distance(start, lastTap.point) <= tapSlop ? lastTap.point : undefined;
    gesture = { id: touch.identifier, start, startedAt: event.timeStamp, doubleTap,
      mode: "pending", axis: "y", last: start, remainder: 0 };
    holdTimer = window.setTimeout(handleHold, holdTime);
    lastTap = undefined;
  }, { passive: false });

  element.addEventListener("touchmove", event => {
    event.preventDefault();
    if (rightTap) {
      if (!isRightTap(event)) reset();
      return;
    }
    const touch = event.touches[0];
    if (!gesture || event.touches.length !== 1 || touch.identifier !== gesture.id) return;
    const point = pointOf(touch);
    if (event.timeStamp - gesture.startedAt >= holdTime) handleHold();
    if (gesture.mode === "handled") return;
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
      send(gesture.start, 0);
      gesture.mode = "scroll";
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }

    // Move the page with the finger. Keep the cursor at the initial scroll target.
    const axis = gesture.axis;
    gesture.remainder += gesture.last[axis] - point[axis];
    gesture.last = point;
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
    if (rightTap) {
      if (!isRightTap(event)) reset();
      else if (!event.touches.length) {
        const { start } = rightTap;
        reset();
        click(start, 4);
      }
      return;
    }
    const touch = event.changedTouches[0];
    if (!gesture || event.touches.length || touch.identifier !== gesture.id) return;
    const point = pointOf(touch);
    if (event.timeStamp - gesture.startedAt >= holdTime) handleHold();
    const { start, mode, doubleTap } = gesture;
    if (mode === "drag" && distance(gesture.last, point) > 0) {
      gesture.last = point;
      send(point, 1);
    }
    reset();
    if (mode !== "pending" || distance(point, start) > tapSlop) return;
    click(doubleTap ?? point, 1);
    if (!doubleTap) lastTap = { point, time: performance.now() };
  }, { passive: false });
  element.addEventListener("touchcancel", reset);
  return reset;
}
