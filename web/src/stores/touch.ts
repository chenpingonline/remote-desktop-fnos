import { ref } from "vue";
import type { LongPressAction } from "../touch-mouse";

const storageKey = "remote-desktop.touch.long-press";
export const longPressOptions = [
  { value: "drag", label: "拖动" },
  { value: "right", label: "右键" },
  { value: "double", label: "双击" },
] as const;

function savedAction(): LongPressAction {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "right" || saved === "double") return saved;
  } catch { /* Browser storage may be disabled. */ }
  return "drag";
}

// The gesture preference applies to all desktops open in this workspace.
export const longPressAction = ref<LongPressAction>(savedAction());
export function chooseLongPress(action: LongPressAction) {
  longPressAction.value = action;
  try { localStorage.setItem(storageKey, action); } catch { /* Keep the in-memory preference. */ }
}
