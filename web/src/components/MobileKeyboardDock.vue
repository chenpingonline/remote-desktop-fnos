<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { Keyboard } from "lucide-vue-next";

defineProps<{ open: boolean }>();
const emit = defineEmits<{ toggle: [] }>();
const area = ref<HTMLElement>();
const storageKey = "remote-desktop.keyboard-dock";
const side = ref<"left" | "right">("right");
const fraction = ref(0.83);
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
  if ((saved?.side === "left" || saved?.side === "right") && Number.isFinite(saved.fraction)) {
    side.value = saved.side;
    fraction.value = Math.max(0, Math.min(1, saved.fraction));
  }
} catch { /* Keep the default when storage is unavailable. */ }

const size = 44;
const bounds = ref({ left: 0, right: 0, top: 0, travel: 0 });
const moving = ref<{ x: number; y: number }>();
const position = computed(() => moving.value ?? {
  x: bounds.value[side.value],
  y: bounds.value.top + fraction.value * bounds.value.travel,
});
const frame = window.frameElement as HTMLElement | null;
const outer = frame?.ownerDocument.defaultView?.visualViewport;
const viewport = window.visualViewport;
let observer: ResizeObserver | undefined;

// Some mobile browsers resize only the visual viewport when the IME opens.
// In an embedded fnOS window, the outer viewport may be smaller still.
function measure() {
  if (!area.value) return;
  const rect = area.value.getBoundingClientRect();
  let left = viewport?.offsetLeft ?? 0;
  let top = viewport?.offsetTop ?? 0;
  let right = left + (viewport?.width ?? innerWidth);
  let bottom = top + (viewport?.height ?? innerHeight);
  if (outer && frame && frame.offsetWidth && frame.offsetHeight) {
    const box = frame.getBoundingClientRect();
    const sx = box.width / frame.offsetWidth, sy = box.height / frame.offsetHeight;
    if (sx && sy) {
      const x = (outer.offsetLeft - box.left) / sx - frame.clientLeft;
      const y = (outer.offsetTop - box.top) / sy - frame.clientTop;
      left = Math.max(left, x);
      top = Math.max(top, y);
      right = Math.min(right, x + outer.width / sx);
      bottom = Math.min(bottom, y + outer.height / sy);
    }
  }
  left = Math.max(0, left - rect.left);
  top = Math.max(0, top - rect.top) + 8;
  bounds.value = {
    left, right: Math.max(left, Math.min(right, rect.right) - rect.left - size),
    top, travel: Math.max(0, Math.min(bottom, rect.bottom) - rect.top - top - size - 8),
  };
}

let drag: { id: number; x: number; y: number; left: number; top: number } | undefined;
function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || drag) return;
  event.preventDefault(); // Keep the active input focused while moving the button.
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: position.value.x, top: position.value.y };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function move(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!moving.value && Math.hypot(dx, dy) < 6) return;
  const { left, right, top, travel } = bounds.value;
  moving.value = {
    x: Math.max(left, Math.min(right, drag.left + dx)),
    y: Math.max(top, Math.min(top + travel, drag.top + dy)),
  };
}
function finish(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return;
  drag = undefined;
  const point = moving.value;
  moving.value = undefined;
  if (event.type !== "pointerup") return;
  if (!point) {
    emit("toggle");
    return;
  }
  const { left, right, top, travel } = bounds.value;
  side.value = point.x < (left + right) / 2 ? "left" : "right";
  if (travel) fraction.value = Math.max(0, Math.min(1, (point.y - top) / travel));
  try {
    localStorage.setItem(storageKey, JSON.stringify({ side: side.value, fraction: fraction.value }));
  } catch { /* The button still moves in private browsing. */ }
}
function handleClick(event: MouseEvent) {
  // Android Chrome can send a touch click with detail 0 after pointerup.
  // Only keyboard and accessibility activation need a separate toggle.
  if (event.detail === 0 && !("pointerType" in event && event.pointerType)) emit("toggle");
}

onMounted(() => {
  measure();
  observer = new ResizeObserver(measure);
  observer.observe(area.value!);
  for (const view of [viewport, outer]) {
    view?.addEventListener("resize", measure);
    view?.addEventListener("scroll", measure);
  }
});
onBeforeUnmount(() => {
  observer?.disconnect();
  for (const view of [viewport, outer]) {
    view?.removeEventListener("resize", measure);
    view?.removeEventListener("scroll", measure);
  }
});
</script>

<template>
  <div ref="area" class="keyboard-dock-area">
    <button type="button" class="keyboard-dock" :class="{ moving }" :data-side="side"
      :style="{ left: position.x + 'px', top: position.y + 'px' }"
      aria-label="键盘" :aria-pressed="open" title="轻点开关键盘，拖动可贴边停靠"
      @pointerdown="start" @pointermove="move" @pointerup="finish"
      @pointercancel="finish" @lostpointercapture="finish" @contextmenu.prevent
      @mousedown.prevent @click.stop.prevent="handleClick">
      <span><Keyboard :size="20" aria-hidden="true" /></span>
    </button>
  </div>
</template>

<style scoped>
.keyboard-dock-area {
  position: absolute;
  inset: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
  z-index: 10;
  pointer-events: none;
}
.keyboard-dock-area .keyboard-dock {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  position: absolute;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  cursor: grab;
}
.keyboard-dock[data-side="left"] { justify-content: flex-start; }
.keyboard-dock span {
  display: grid;
  place-items: center;
  width: 30px;
  height: 38px;
  border-radius: 14px 0 0 14px;
  background: #34445c;
  color: white;
  box-shadow: 0 1px 5px #101b3233;
  pointer-events: none;
}
.keyboard-dock[data-side="left"] span { border-radius: 0 14px 14px 0; }
.keyboard-dock[aria-pressed="true"] span { background: #285bb0; }
.keyboard-dock.moving span { width: 44px; height: 44px; border-radius: 50%; cursor: grabbing; }
.keyboard-dock:focus-visible { outline: 2px solid #4592ff; outline-offset: -2px; }
</style>
