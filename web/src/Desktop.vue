<script setup lang="ts">
import { displayTransform, fixedResolution, performanceDisplay, loadWallpaper, saveWallpaper, loadRenderMode, saveRenderMode, renderModeOptions, type RenderMode, loadDisplayScale, saveDisplayScale, resolutionOptions, loadResolutionMode, saveResolutionMode } from "./display";
import FileStation from "./components/FileStation.vue";
import AppSelect from "./components/AppSelect.vue";
import { ElPopover } from "element-plus";
import { ref, computed, onMounted, onBeforeUnmount, watch, useId, nextTick } from "vue";
import Guacamole from "./vendor/guacamole.js";
import { bindTouchMouse } from "./touch-mouse";
import { sendClipboard, receiveClipboard, copyTextWithEvent } from "./clipboard";
import { beginFileOffer, clearFileOffer, finishFileOffer, fileClipboardMime, fileOffer } from "./file-clipboard";
import { hasFiles, localFiles } from "./local-files";
import { formatFileSize, useFileTransfer } from "./file-transfer";
import { fileManifest, uploadClipboardFiles } from "./clipboard-upload";
import { hashFile, droppedTransferEntries, pickTransferDirectory, selectedTransferEntries, useResumableTransfer } from "./resumable-transfer";
import { createScreenWindows } from "./rdp-screen-windows";
import type { SessionSettingChanges } from "./stores/app";
import { api, states, reasons, readCopiedSelection } from "./api";
import { Maximize, Unplug, Send, Monitor, SlidersHorizontal, X, Settings, Clipboard, ChevronRight, CircleHelp, Keyboard, FolderUp, LoaderCircle, Check } from "lucide-vue-next";
const props = defineProps<{
    sessionId: string;
    name: string;
    protocol: string;
    connectionId?: string;
    targetOs?: string;
    clipboard: boolean;
    vncClipboardEncoding?: string;
    fileClipboard?: boolean;
    fileTransfer?: boolean;
    rdpDualScreen?: boolean;
    rdpColorDepth?: string;
    rdpGraphics?: string;
    frameRateLimit?: number;
    vncCompression?: number | null;
    vncQuality?: number | null;
    toolbarTarget?: string;
    active?: boolean;
    renderMode?: RenderMode;
    initialResolutionMode?: string;
    wallpaper?: boolean;
  }>(),
  emit = defineEmits<{ "status-change": [status: string]; close: []; reconnect: [wallpaper?: boolean, settingChanges?: SessionSettingChanges, resolutionMode?: string]; progress: [stage: "connecting" | "waiting" | "ready" | "failed", message?: string] }>();
const textEnabled = ref(props.clipboard);
const initialEncoding = props.vncClipboardEncoding || "UTF-8";
const clipboardEncoding = ref(initialEncoding);
const filesEnabled = ref(!!props.fileClipboard);
const dualScreen = ref(!!props.rdpDualScreen);
const initialVNCQuality = String(props.vncQuality ?? "auto");
const vncQuality = ref(initialVNCQuality);
const initialVNCCompression = String(props.vncCompression ?? "auto");
const vncCompression = ref(initialVNCCompression);
const colorDepth = ref(props.rdpColorDepth ?? "");
const rdpGraphics = ref(props.rdpGraphics ?? "");
const initialFrameRateLimit = String(props.frameRateLimit ?? 0);
const frameRateLimit = ref(initialFrameRateLimit);
const frameRatePending = computed(() => frameRateLimit.value !== initialFrameRateLimit);
const frameRateOptions = [
  { value: "0", label: "自动" },
  ...[15, 30, 60].map(fps => ({ value: String(fps), label: `${fps} 帧/秒` })),
];
const colorDepthOptions = [
  { value: "", label: "自动" },
  { value: "32", label: "32 位" },
  { value: "16", label: "16 位 · 降低色深" },
];
const graphicsOptions = [
  { value: "", label: "跟随画质模式" },
  { value: "off", label: "关闭 GFX" },
];
const advancedQualityChanged = computed(() => vncQuality.value !== initialVNCQuality
  || vncCompression.value !== initialVNCCompression || colorDepth.value !== (props.rdpColorDepth ?? "")
  || rdpGraphics.value !== (props.rdpGraphics ?? ""));
const vncQualityOptions = [
  { value: "auto", label: "跟随画质模式" },
  ...Array.from({ length: 10 }, (_, level) => ({ value: String(level), label: String(level) })),
];
const settingChanges = computed<SessionSettingChanges>(() => ({
  ...(props.protocol === "rdp" && dualScreen.value !== !!props.rdpDualScreen ? { rdpDualScreen: dualScreen.value } : {}),
  ...(frameRatePending.value ? { frameRateLimit: Number(frameRateLimit.value) } : {}),
  ...(props.protocol === "rdp" && colorDepth.value !== (props.rdpColorDepth ?? "") ? { rdpColorDepth: colorDepth.value } : {}),
  ...(props.protocol === "rdp" && rdpGraphics.value !== (props.rdpGraphics ?? "") ? { rdpGraphics: rdpGraphics.value } : {}),
  ...(props.protocol === "vnc" && vncCompression.value !== initialVNCCompression
    ? { vncCompression: vncCompression.value === "auto" ? null : Number(vncCompression.value) } : {}),
  ...(props.protocol === "vnc" && vncQuality.value !== initialVNCQuality
    ? { vncQuality: vncQuality.value === "auto" ? null : Number(vncQuality.value) } : {}),
  ...(props.protocol === "vnc" && clipboardEncoding.value !== initialEncoding ? { vncClipboardEncoding: clipboardEncoding.value } : {}),
  ...(textEnabled.value !== props.clipboard ? { clipboard: textEnabled.value ? "text" as const : "disabled" as const } : {}),
  ...(props.protocol === "rdp" && filesEnabled.value !== !!props.fileClipboard ? { fileClipboard: filesEnabled.value } : {}),
}));
const connectionSettingsPending = computed(() => Object.keys(settingChanges.value).length > 0);
const clipboardPending = computed(() => ["clipboard", "fileClipboard", "vncClipboardEncoding"]
  .some(key => key in settingChanges.value));
const initialWallpaper = props.wallpaper ?? loadWallpaper();
const wallpaper = ref(initialWallpaper);
const wallpaperPending = computed(() => props.protocol === "rdp" && wallpaper.value !== initialWallpaper);
const initialRenderMode = props.renderMode || loadRenderMode(props.protocol);
const renderMode = ref<string>(initialRenderMode);
const renderModePending = computed(() => renderMode.value !== initialRenderMode);
function changeRenderMode() { saveRenderMode(props.protocol, renderMode.value); }
function applySettings(extra?: SessionSettingChanges) {
  // Save all selections together so one reconnect applies the current panel.
  saveRenderMode(props.protocol, renderMode.value);
  if (props.protocol === "rdp") saveDisplayScale(props.protocol, Number(displayScale.value));
  if (props.protocol === "rdp") saveWallpaper(wallpaper.value);
  const changes = { ...settingChanges.value, ...extra };
  emit("reconnect", wallpaper.value, Object.keys(changes).length ? changes : undefined, resolutionMode.value);
}
const resolutionMode = ref(props.initialResolutionMode ?? loadResolutionMode(props.protocol));
const resolutionChoice = ref(resolutionOptions.some(option => option.value === resolutionMode.value) ? resolutionMode.value : "custom");
const initialSize = fixedResolution(resolutionMode.value);
const customWidth = ref(String(initialSize?.width ?? 1920));
const customHeight = ref(String(initialSize?.height ?? 1080));
const customMode = computed(() => customWidth.value + "x" + customHeight.value);
const customValid = computed(() => !!fixedResolution(customMode.value));
const displayResolutionOptions = [...resolutionOptions, { value: "custom", label: "自定义…" }];
function chooseResolution(value: string) {
  if (value === "custom") return;
  resolutionMode.value = value;
  changeResolutionMode();
}
function applyCustomResolution() {
  if (props.rdpDualScreen || !customValid.value) return;
  chooseResolution(customMode.value);
}
const remoteResolution = ref({ width: 0, height: 0 });
const dualScreenReady = computed(() => !!props.rdpDualScreen && remoteResolution.value.width === 3840
  && remoteResolution.value.height === 1080);
const screenView = ref("both");
const screenWindows = createScreenWindows();
const screenWindowNotice = ref("");
function openScreenWindow(screen: number) {
  if (!connected || !dualScreenReady.value || !client) return;
  const opened = screenWindows.open(screen, props.name, client.getDisplay(), {
    key: (pressed, key) => { if (connected) sendKeyboardKey(pressed, key); },
    mouse: (x, y, mask) => { if (connected) tunnel?.sendMessage("mouse", x, y, mask); },
  });
  screenWindowNotice.value = opened ? "" : "浏览器拦截了弹出窗口，请允许后重试";
}
watch(dualScreenReady, (ready) => { if (!ready) screenWindows.close(); });
const screenViewOptions = [
  { value: "both", label: "全部屏幕" },
  { value: "primary", label: "屏幕 1" },
  { value: "secondary", label: "屏幕 2" },
];
const screenOffset = computed(() => dualScreenReady.value && screenView.value === "secondary" ? 1920 : 0);
watch(screenView, () => {
  if (canvas.value) canvas.value.scrollLeft = canvas.value.scrollTop = 0;
  fit();
});
function changeResolutionMode() {
  saveResolutionMode(props.protocol, resolutionMode.value);
  manualResize = fixedResolution(resolutionMode.value);
  queuedSize = undefined;
  clearTimeout(resizeRetry);
  updateViewport();
}
const initialContentScale = loadDisplayScale(props.protocol);
const displayScale = ref(String(initialContentScale));
const scalePending = computed(() => Number(displayScale.value) !== initialContentScale);
const resizeInfo = ref("");
const reconnectPending = computed(() => connectionSettingsPending.value || wallpaperPending.value || renderModePending.value || (props.protocol === "rdp" && scalePending.value) || resizeInfo.value.includes("未确认"));
const pendingLabels = computed(() => [dualScreen.value !== !!props.rdpDualScreen ? "屏幕布局" : "", advancedQualityChanged.value ? "高级画质" : "", frameRatePending.value ? "帧率上限" : "", clipboardPending.value ? "剪贴板" : "", wallpaperPending.value ? "桌面壁纸" : "", renderModePending.value ? "画质模式" : "", props.protocol === "rdp" && scalePending.value ? "内容大小" : "", resizeInfo.value.includes("未确认") ? "分辨率" : ""].filter(Boolean).join("、"));
function changeDisplayScale() {
  saveDisplayScale(props.protocol, Number(displayScale.value));
}
const localMac = /Mac|iPhone|iPad/.test(navigator.platform);
// iPad Safari can identify itself as a Mac when requesting desktop sites.
const showMobileKeyboard = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const pasteStorageKey = `remote-desktop.vnc-paste.${props.connectionId || props.sessionId}`;
function loadPasteModifier() {
  try { const saved=localStorage.getItem(pasteStorageKey);if(saved==='ctrl'||saved==='command')return saved; } catch {}
  // Preserve explicitly configured legacy Mac connections; new auto connections use Ctrl.
  return props.targetOs === 'macos' ? 'command' : 'ctrl';
}
const pasteModifier=ref(loadPasteModifier());
function savePasteModifier(){try{localStorage.setItem(pasteStorageKey,pasteModifier.value)}catch{}}
function remotePasteKey(){return props.protocol==='vnc' && pasteModifier.value==='command' ? 0xffe7 : 0xffe3;}

const modifierStorageKey = `remote-desktop.keyboard-mapping.${props.protocol}`;
function savedModifierMode() {
  try {
    const saved = localStorage.getItem(modifierStorageKey);
    if (saved && ["native", "mac", "swap"].includes(saved)) return saved;
  } catch { /* Storage can be disabled in embedded browsers. */ }
  return localMac && props.protocol === "rdp" ? "mac" : "native";
}
const modifierMode = ref(savedModifierMode());
const heldModifiers = new Map<number, number>();
function mappedModifier(key: number) {
  if (modifierMode.value !== "native") {
    if (key === 0xffe7 || key === 0xffeb) return 0xffe3;
    if (key === 0xffe8 || key === 0xffec) return 0xffe4;
    if (modifierMode.value === "swap") {
      if (key === 0xffe3) return props.protocol === "rdp" ? 0xffeb : 0xffe7;
      if (key === 0xffe4) return props.protocol === "rdp" ? 0xffec : 0xffe8;
    }
  }
  return key;
}
function sendKeyboardKey(pressed: boolean, key: number) {
  const modifier = [0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffeb, 0xffec].includes(key);
  if (!modifier) { client.sendKeyEvent(pressed ? 1 : 0, key); return; }
  if (pressed) {
    if (heldModifiers.has(key)) return;
    const mapped = mappedModifier(key);
    const alreadyHeld = [...heldModifiers.values()].includes(mapped);
    heldModifiers.set(key, mapped);
    if (!alreadyHeld) client.sendKeyEvent(1, mapped);
  } else {
    const mapped = heldModifiers.get(key);
    heldModifiers.delete(key);
    if (mapped !== undefined && ![...heldModifiers.values()].includes(mapped)) client.sendKeyEvent(0, mapped);
  }
}
function changeModifierMode() {
  release();
  try { localStorage.setItem(modifierStorageKey, modifierMode.value); } catch { /* Session choice still works. */ }
}
const toolsOpen = ref(false), tools = ref<HTMLElement>(), settingsOpen = ref(false), settingsButton = ref<HTMLButtonElement>();
const settingsPanel = ref<HTMLElement>();
const measureDisplay = ref(false);
const displayRate = ref<{ updates: number; download: number }>();
let displayBytes = 0;
let displayUpdates = 0;
function toggleDisplayMeasurements(event: Event) {
  measureDisplay.value = (event.target as HTMLDetailsElement).open;
}
watch([settingsOpen, measureDisplay], ([open, measure], _previous, onCleanup) => {
  displayRate.value = undefined;
  if (!open || !measure) return;
  displayBytes = displayUpdates = 0;
  let previous = performance.now();
  const interval = setInterval(() => {
    const now = performance.now();
    const seconds = (now - previous) / 1000;
    if (status.value === "已连接") {
      displayRate.value = { updates: Math.round(displayUpdates / seconds), download: displayBytes * 8 / seconds / 1000000 };
    } else displayRate.value = undefined;
    displayBytes = displayUpdates = 0;
    previous = now;
  }, 1000);
  onCleanup(() => clearInterval(interval));
});
const settingsMaxHeight = ref<string>();
function updateSettingsBounds() {
  if (!settingsOpen.value || !settingsPanel.value || !panel.value) return;
  const top = settingsPanel.value.getBoundingClientRect().top;
  const bottom = Math.min(window.innerHeight, panel.value.getBoundingClientRect().bottom);
  settingsMaxHeight.value = `${Math.max(0, bottom - top - 8)}px`;
}
watch(settingsOpen, (open) => { if (open) nextTick(updateSettingsBounds); });
watch(() => props.active, (active) => {
  if (active === false) { stopKeyboardInput(); leaveCanvas(); closeTools(); clipboardOpen.value = transferOpen.value = false; }
  else if (props.fileClipboard && fileOffer()) nextTick(() => canvas.value?.focus({ preventScroll: true }));
});
const contentLabelId = useId();
const clipboardId = useId();
const stationOpen = ref(!props.clipboard);
const clipboardButton = ref<HTMLButtonElement>();
const transferOpen = ref(false);
const transferButton = ref<HTMLButtonElement>();
const transferHeading = ref<HTMLElement>();
const transferInput = ref<HTMLInputElement>();
const folderInput = ref<HTMLInputElement>();
const resumable = ref(false);
const advancedTransfer = useResumableTransfer(() => props.connectionId, () => props.sessionId);
const { uploads: stagedUploads, received: stagedDownloads, folders: downloadFolders, notice: stagedNotice,
  canSaveFolder, folderSaving, folderProgress } = advancedTransfer;
watch([transferOpen, resumable], ([open, enabled]) => {
  if (open && enabled) void advancedTransfer.refresh();
});
const transferId = useId();
const { rows: transferRows, notice: transferNotice, uploadAvailable, enqueue, receive, save, disconnect: disconnectTransfer } = useFileTransfer();
function openTransfer() {
  showTools();
  settingsOpen.value = clipboardOpen.value = false;
  transferOpen.value = true;
  nextTick(() => transferHeading.value?.focus());
}
function closeTransfer() {
  transferOpen.value = false;
  showTools();
  transferButton.value?.focus();
}
function uploadSelected(files: FileList | File[]) {
  if (!props.fileTransfer || !connected || !client || !uploadAvailable.value) return;
  const selected = Array.from(files);
  if (resumable.value) advancedTransfer.enqueue(selectedTransferEntries(selected));
  else void enqueue(client, selected);
}
async function selectTransferFolder() {
  try {
    const entries = await pickTransferDirectory();
    if (entries) advancedTransfer.enqueue(entries);
    else folderInput.value?.click();
  } catch (error) {
    if ((error as DOMException).name !== "AbortError") stagedNotice.value = (error as Error).message;
  }
}
function selectTransferFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files) uploadSelected(input.files);
  input.value = "";
}
function allowFileDrop(event: DragEvent, onDesktop = false) {
  if (props.protocol !== "rdp" || !event.dataTransfer || !hasFiles(event.dataTransfer)) return;
  event.preventDefault();
  const enabled = (onDesktop && props.fileClipboard) || (props.fileTransfer && uploadAvailable.value);
  event.dataTransfer.dropEffect = enabled && connected ? "copy" : "none";
}

const readyDownloads = computed(() => resumable.value ? stagedDownloads.value.length
  : transferRows.value.filter(row => row.state === "可下载").length);

async function dropFiles(event: DragEvent, onDesktop = false) {
  const data = event.dataTransfer;
  if (props.protocol !== "rdp" || !data || !hasFiles(data)) return;
  event.preventDefault();
  if (!connected || closed || props.active === false) return;
  const { files, entries, hasDirectory } = localFiles(data);
  if (onDesktop && props.fileClipboard && !hasDirectory) {
    // Paste into the focused Windows view without clicking the item under the pointer.
    clipboardOpen.value = transferOpen.value = false;
    closeTools();
    canvas.value?.focus({ preventScroll: true });
    release();
    pasteOrdinaryFiles(files);
    return;
  }

  openTransfer();
  if (!props.fileTransfer) return;
  if (!hasDirectory) {
    if (files.length) uploadSelected(files);
    else (resumable.value ? stagedNotice : transferNotice).value = "浏览器未提供文件内容，请使用上传文件";
    return;
  }
  if (!resumable.value) {
    transferNotice.value = "文件夹请压缩后上传";
    return;
  }
  try {
    advancedTransfer.enqueue(await droppedTransferEntries(entries));
  } catch (error) { stagedNotice.value = (error as Error).message; }
}
function toggleSettings() { showTools(); settingsOpen.value = !settingsOpen.value; if (settingsOpen.value) clipboardOpen.value = transferOpen.value = false; }
function toggleClipboard() {
  if (clipboardOpen.value) { closeClipboard(); return; }
  settingsOpen.value = transferOpen.value = false;
  clipboardOpen.value = true;
  nextTick(() => panel.value?.querySelector<HTMLElement>(stationOpen.value ? ".station .upload" : ".clipboard textarea")?.focus());
}
function closeClipboard() {
  clipboardOpen.value = false;
  showTools();
  clipboardButton.value?.focus();
}
function closeSettings() { settingsOpen.value = false; settingsButton.value?.focus(); }
function chooseContentSize(value: number) { displayScale.value = String(value); changeDisplayScale(); }
function contentSizeKey(event: KeyboardEvent) {
  const values = [0.75, 1, 1.5];
  let index = values.indexOf(Number(displayScale.value));
  if (index < 0) index = 1;
  if (["ArrowRight", "ArrowDown"].includes(event.key)) index = (index + 1) % values.length;
  else if (["ArrowLeft", "ArrowUp"].includes(event.key)) index = (index + values.length - 1) % values.length;
  else if (event.key === "Home") index = 0;
  else if (event.key === "End") index = values.length - 1;
  else return;
  event.preventDefault(); event.stopPropagation();
  chooseContentSize(values[index]);
  (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("[role=radio]")[index]?.focus();
}
const handleFaded = ref(false), panelSize = ref({ width: 0, height: 0 });
const handlePosition = ref({ x: 1, y: 0.22 });
try {
  const saved = JSON.parse(localStorage.getItem("remote-desktop.tools-position") || "null");
  if (saved && [saved.x, saved.y].every((v: unknown) => typeof v === "number" && v >= 0 && v <= 1)) handlePosition.value = saved;
} catch { /* Position is optional. */ }
const handleLeft = computed(() => 8 + Math.max(0, panelSize.value.width - 60) * handlePosition.value.x);
const handleTop = computed(() => 8 + Math.max(0, panelSize.value.height - 60) * handlePosition.value.y);
let toolsTimer: ReturnType<typeof setTimeout> | undefined,
  fadeTimer: ReturnType<typeof setTimeout> | undefined;
let handleDrag: { id: number; x: number; y: number; left: number; top: number } | undefined;
let draggedHandle = false;
function fadeHandleLater() {
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => { if (!toolsOpen.value && !handleDrag) handleFaded.value = true; }, 1800);
}
function wakeHandle() { clearTimeout(fadeTimer); handleFaded.value = false; }
function showTools() { clearTimeout(toolsTimer); wakeHandle(); toolsOpen.value = true; }
function closeTools() { toolsOpen.value = false; settingsOpen.value = false; fadeHandleLater(); }
let playbackContext: AudioContext | null = null;
function resumePlayback() {
  if (playbackContext && playbackContext.state !== "running") {
    void playbackContext.resume().catch(() => {});
  }
}
function operateDesktop() {
  closeTools();
  if (props.protocol === "vnc") syncLocalClipboard();
}
function closeToolsAndFocus() {
  closeTools();
  if (props.toolbarTarget) { settingsButton.value?.focus(); return; }
  panel.value?.querySelector<HTMLButtonElement>(".desktop-tools-handle")?.focus();
}
function toggleTools(event: MouseEvent) {
  if (draggedHandle && event.detail !== 0) { draggedHandle = false; return; }
  toolsOpen.value ? closeTools() : showTools();
}
function startHandleDrag(event: PointerEvent) {
  if (event.button !== 0) return;
  event.stopPropagation();
  wakeHandle();
  draggedHandle = false;
  handleDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: handleLeft.value, top: handleTop.value };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function moveHandle(event: PointerEvent) {
  if (!handleDrag || handleDrag.id !== event.pointerId) return;
  event.stopPropagation();
  const dx = event.clientX - handleDrag.x, dy = event.clientY - handleDrag.y;
  if (!draggedHandle && Math.hypot(dx, dy) < 5) return;
  draggedHandle = true;
  handlePosition.value = {
    x: Math.max(0, Math.min(1, (handleDrag.left + dx - 8) / Math.max(panelSize.value.width - 60, 1))),
    y: Math.max(0, Math.min(1, (handleDrag.top + dy - 8) / Math.max(panelSize.value.height - 60, 1))),
  };
}
function endHandleDrag(event: PointerEvent) {
  if (handleDrag?.id !== event.pointerId) return;
  event.stopPropagation();
  handleDrag = undefined;
  if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  if (draggedHandle) {
    try { localStorage.setItem("remote-desktop.tools-position", JSON.stringify(handlePosition.value)); } catch { /* Session position still works. */ }
  }
  fadeHandleLater();
}
function hideToolsLater() {
  if (props.toolbarTarget) return;
  clearTimeout(toolsTimer);
  toolsTimer = setTimeout(() => {
    if (status.value === "已连接" && !error.value && !tools.value?.contains(document.activeElement) && !tools.value?.matches(":hover")) closeTools();
  }, 1800);
}
const surface = ref<HTMLElement>();
let renderedScale = { x: 1, y: 1 };
const canvas = ref<HTMLElement>(),
  panel = ref<HTMLElement>(),
  status = ref("连接中"),
  error = ref(""),
  text = ref(""),
  zoom = ref("fit"),
  clipboardOpen = ref(false),
  initialClipboardInfo = (props.fileClipboard ? "已启用文件剪贴板" : "已启用文字双向同步");
const clipboardInfo = ref(initialClipboardInfo);
const clipboardAttention = ref(false);
const remoteClipboardTimedOut = ref(false);
const mobileKeyboardInput = ref<HTMLTextAreaElement>();
const mobileKeyboardFocused = ref(false);
let keyboardViewport: { size: Resolution; visualHeight: number; occluded: boolean } | undefined;
let keyboardRestoreTimer: ReturnType<typeof setTimeout> | undefined;
// Small viewport changes can come from browser chrome rather than the keyboard.
const keyboardOcclusionHeight = 100;
const keyboardRestoreTolerance = 48;
const keyboardSettleTime = 140;
const mobileInputMarker = "\u200b";
let mobileComposing = false;
let committedComposition = "";
let compositionTimer: ReturnType<typeof setTimeout> | undefined;

function resetMobileInput() {
  // A character before the caret lets soft keyboards send Backspace even with no local text.
  const field = mobileKeyboardInput.value;
  if (!field) return;
  field.value = mobileInputMarker;
  field.setSelectionRange(field.value.length, field.value.length);
}
function openMobileKeyboard() {
  const field = mobileKeyboardInput.value;
  if (!field || status.value !== "已连接" || props.active === false) return;
  settingsOpen.value = false;
  clipboardOpen.value = false;
  // A trusted button press can reopen the keyboard even if the browser kept focus.
  if (document.activeElement === field) field.blur();
  field.readOnly = false;
  resetMobileInput();
  field.focus({ preventScroll: true });
}
function focusMobileKeyboard() {
  const size = viewportSize();
  cancelKeyboardRestore();
  if (size && !keyboardViewport) {
    keyboardViewport = { size, visualHeight: visibleHeight(), occluded: false };
  }
  mobileKeyboardFocused.value = true;
}
function blurMobileKeyboard() {
  mobileKeyboardFocused.value = false;
  if (mobileKeyboardInput.value) mobileKeyboardInput.value.readOnly = true;
  resetMobileComposition();
  viewportSize();
}
function returnToCanvas() {
  mobileKeyboardInput.value?.blur();
  if (props.active !== false) canvas.value?.focus({ preventScroll: true });
}
function operateCanvas(event: PointerEvent) {
  if (stationDropPending) invalidateLocalFileDestination();
  if (mobileKeyboardFocused.value && event.pointerType === "touch") event.preventDefault();
  stopKeyboardInput();
  operateDesktop();
}
function preserveKeyboardFocus(event: MouseEvent) {
  // Let Guacamole receive the mouse event before cancelling the default focus change.
  if (mobileKeyboardFocused.value) event.preventDefault();
}
function resetMobileComposition() {
  mobileComposing = false;
  committedComposition = "";
  clearTimeout(compositionTimer);
}
function sendMobileKey(key: number) {
  if (!closed && connected && props.active !== false && status.value === "已连接" && mobileKeyboardFocused.value) {
    sendKeyboardKey(true, key);
    sendKeyboardKey(false, key);
  }
}
function sendMobileText(value: string) {
  for (const char of value.replace(/\r\n?/g, "\n")) {
    const codePoint = char.codePointAt(0)!;
    const key = char === "\n" ? 0xff0d : char === "\t" ? 0xff09 : codePoint <= 0xff ? codePoint : 0x01000000 | codePoint;
    sendMobileKey(key);
  }
}
function commitMobileComposition(event: CompositionEvent) {
  mobileComposing = false;
  sendMobileText(event.data);
  // Some browsers follow compositionend with another input carrying the same text.
  committedComposition = event.data;
  clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => { committedComposition = ""; }, 0);
  resetMobileInput();
}
function receiveMobileInput(event: InputEvent) {
  if (mobileComposing || event.isComposing) return;
  if (event.inputType === "deleteContentBackward") sendMobileKey(0xff08);
  else if (event.inputType === "deleteContentForward") sendMobileKey(0xffff);
  else if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") sendMobileKey(0xff0d);
  else if (event.inputType.startsWith("insert")) {
    const value = event.data ?? mobileKeyboardInput.value?.value.replace(/^\u200b/, "") ?? "";
    if (!committedComposition || value !== committedComposition) sendMobileText(value);
  }
  committedComposition = "";
  resetMobileInput();
}
watch([status, () => props.active], ([connectionStatus, active]) => {
  if (connectionStatus !== "已连接" || active === false) mobileKeyboardInput.value?.blur();
});
function setClipboardInfo(message: string, attention = false) {
  clipboardInfo.value = message;
  clipboardAttention.value = attention;
}
function reportLocalCopy(message: string) {
  setClipboardInfo(
    remoteClipboardTimedOut.value ? message + "，远端剪贴板仍未确认" : message,
    remoteClipboardTimedOut.value,
  );
}
watch(status, (value) => emit("status-change", value), { immediate: true });
type Resolution = { width: number; height: number };
let client: any,
  tunnel: any,
  keyboard: any,
  timer: ReturnType<typeof setInterval>,
  observer: ResizeObserver,
  closed = false,
  connected = false,
  firstFrame = false,
  resizeTimer: ReturnType<typeof setTimeout> | undefined,
  resizeRetry: ReturnType<typeof setTimeout> | undefined,
  requestedSize: Resolution | undefined,
  resizeSentAt = 0,
  queuedSize: Resolution | undefined,
  manualResize: Resolution | undefined;
watch([status, error], () => {
  if (error.value || status.value !== "已连接") showTools();
  else hideToolsLater();
});
function release() {
  keyboard?.reset();
  for (const mapped of new Set(heldModifiers.values())) client?.sendKeyEvent(0, mapped);
  heldModifiers.clear();
}
function visibleHeight() {
  return window.visualViewport?.height ?? window.innerHeight;
}
function cancelKeyboardRestore() {
  clearTimeout(keyboardRestoreTimer);
  keyboardRestoreTimer = undefined;
}
function viewportSize(): Resolution | undefined {
  const width = canvas.value?.clientWidth ?? 0;
  const height = canvas.value?.clientHeight ?? 0;
  if (!width || !height) return; // Inactive tabs have no usable viewport.
  const size = { width, height };
  const before = keyboardViewport;
  if (!before) return size;

  const visualHeight = visibleHeight();
  if (width !== before.size.width) {
    cancelKeyboardRestore();
    keyboardViewport = mobileKeyboardFocused.value ? { size, visualHeight, occluded: false } : undefined;
    return size;
  }
  // The canvas can resize in a WebView, while Safari may resize only the visual viewport.
  const occlusion = Math.max(before.size.height - height, before.visualHeight - visualHeight);
  before.occluded ||= occlusion >= keyboardOcclusionHeight;
  if (before.occluded) {
    // The viewport can reach its old height briefly while the keyboard and browser chrome settle.
    if (occlusion <= keyboardRestoreTolerance && keyboardRestoreTimer === undefined) {
      keyboardRestoreTimer = setTimeout(() => {
        keyboardRestoreTimer = undefined;
        keyboardViewport = undefined;
        mobileKeyboardInput.value?.blur();
        updateViewport();
      }, keyboardSettleTime);
    }
    return before.size;
  }
  if (occlusion > 1) return before.size;
  if (!mobileKeyboardFocused.value) {
    keyboardViewport = undefined;
  } else {
    before.size = size;
    before.visualHeight = visualHeight;
  }
  return size;
}
function trackKeyboardViewport() {
  if (!keyboardViewport) return;
  cancelKeyboardRestore();
  viewportSize();
}
function fit() {
  if (!client || !canvas.value) return;
  const d = client.getDisplay();
  if (!d.getWidth() || !d.getHeight()) return;
  const size = viewportSize();
  if (!size || !surface.value) return;
  const { width, height } = size;
  const displayWidth = dualScreenReady.value && screenView.value !== "both" ? 1920 : d.getWidth();
  renderedScale = displayTransform(width, height, displayWidth, d.getHeight(), zoom.value);
  // Own the scaled layout bounds. A CSS transform alone leaves the unscaled
  // Guacamole descendants contributing to scrollable overflow.
  if (d.getScale() !== 1) d.scale(1);
  const el = d.getElement();
  const transform = `translateX(${-screenOffset.value * renderedScale.x}px) scale(${renderedScale.x}, ${renderedScale.y})`;
  if (el.style.transform !== transform) {
    el.style.transformOrigin = "0 0";
    el.style.transform = transform;
  }
  const scaledWidth = displayWidth * renderedScale.x;
  surface.value.style.width = `${["fit", "fill"].includes(zoom.value) ? Math.min(width, scaledWidth) : scaledWidth}px`;
  surface.value.style.height = `${d.getHeight() * renderedScale.y}px`;
}
function sameResolution(a: Resolution, b?: Resolution) {
  return a.width === b?.width && a.height === b.height;
}
function remoteSizeMatches(size: Resolution) {
  const display = client.getDisplay();
  // RDP rounds width to a multiple of 2 or 4 pixels.
  return Math.abs(display.getWidth() - size.width) <= 4 &&
    Math.abs(display.getHeight() - size.height) <= 4;
}
function requestRemoteSize() {
  clearTimeout(resizeRetry);
  if (!connected || closed || props.rdpDualScreen || !canvas.value?.clientWidth || !canvas.value.clientHeight) return;
  if (requestedSize) {
    if (remoteSizeMatches(requestedSize)) {
      if (sameResolution(requestedSize, manualResize)) manualResize = undefined;
      requestedSize = undefined;
      resizeInfo.value = "";
    } else if (Date.now() - resizeSentAt < 8000) {
      resizeRetry = setTimeout(requestRemoteSize, 500);
      return;
    } else if (manualResize && !sameResolution(requestedSize, manualResize)) {
      // Give the latest selection its own online attempt before reconnecting.
      queuedSize = manualResize;
      requestedSize = undefined;
    } else {
      resizeInfo.value = "远端未确认分辨率，请重连应用";
      if (manualResize) {
        // Consume this explicit selection before the session is replaced.
        manualResize = undefined;
        queuedSize = undefined;
        emit("reconnect", undefined, undefined, resolutionMode.value);
      }
      return;
    }
  }
  if (!queuedSize) return;
  const size = queuedSize;
  if (remoteSizeMatches(size)) {
    if (sameResolution(size, manualResize)) manualResize = undefined;
    queuedSize = undefined;
    resizeInfo.value = "";
    return;
  }
  // Coalesce rapid selections and wait between acknowledged display updates.
  if (Date.now() - resizeSentAt < 1000) {
    resizeRetry = setTimeout(requestRemoteSize, 1000 - (Date.now() - resizeSentAt));
    return;
  }
  queuedSize = undefined;
  requestedSize = size;
  resizeSentAt = Date.now();
  resizeInfo.value = "正在调整分辨率";
  client.sendSize(size.width, size.height);
  resizeRetry = setTimeout(requestRemoteSize, 500);
}
function updateViewport() {
  cancelKeyboardRestore();
  nextTick(updateSettingsBounds);
  if (panel.value?.clientWidth && panel.value.clientHeight) panelSize.value = { width: panel.value.clientWidth, height: panel.value.clientHeight };
  fit();
  clearTimeout(resizeTimer);
  if (closed || !connected || props.protocol !== "rdp" || props.rdpDualScreen) {
    clearTimeout(resizeRetry);
    return;
  }
  resizeTimer = setTimeout(() => {
    if (closed || !connected) return;
    const size = viewportSize();
    if (!size) return;
    queuedSize = performanceDisplay(size.width, size.height, initialContentScale, resolutionMode.value, initialRenderMode);
    requestRemoteSize();
  }, 600);
}
async function disconnect() {
  closed = true;
  stopFiles();
  connected = false;
  stopClipboard();
  clearTimeout(resizeTimer);
  clearTimeout(resizeRetry);
  release();
  client?.disconnect();
  try {
    await api("/sessions/" + props.sessionId, "DELETE");
  } catch (e) {
    error.value = String(e);
  }
  status.value = "已断开";
}
function special(keys: number[]) {
  if (status.value !== "已连接") return;
  release();
  keys.forEach((k) => client.sendKeyEvent(1, k));
  [...keys].reverse().forEach((k) => client.sendKeyEvent(0, k));
}
async function fullscreen() {
  try {
    await panel.value?.requestFullscreen();
  } catch {
    error.value = "浏览器未允许全屏，请在独立标签页重试";
  }
}
let useRemoteClipboard = false;
let clipboardQueue = Promise.resolve(), clipboardRevision = 0;
const clipboardTransfers = new Set<() => void>();
function stopClipboard() {
  stopKeyboardInput();
  useRemoteClipboard = false;
  ++clipboardRevision;
  for (const cancel of clipboardTransfers) cancel();
  clipboardTransfers.clear();
}
let lastRemoteText: string | undefined;
let nextTextId = 0;
let textOfferFailed = false;
let awaitingText: { id: string; acknowledge: (accepted: boolean) => void } | undefined;
function textStatus(status: string) {
  const pending = awaitingText;
  if (!pending) return;
  if (status === pending.id + ":ok") pending.acknowledge(true);
  else if (status === pending.id + ":rejected") pending.acknowledge(false);
}
function canvasActive() {
  return props.active !== false && connected && !closed && !document.hidden &&
    document.hasFocus() && !!canvas.value?.getClientRects().length &&
    document.activeElement === canvas.value;
}
function clipboardActive() { return props.clipboard && canvasActive(); }

let copyGestureAt = 0;
let resetTouchGesture: (() => void) | undefined;
function leaveCanvas() {
  invalidateLocalFileDestination();
  resetTouchGesture?.();
  useRemoteClipboard = false;
  ++clipboardRevision;
  ++pasteGeneration;
  release();
}
function onVisibilityChange() {
  if (document.hidden) leaveWorkspace();
}
function leaveWorkspace() {
  stopKeyboardInput();
  leaveCanvas();
  clearFileOffer();
  copyGestureAt = 0;
}
let installWait: { token: string; finish: (ok: boolean) => void } | undefined;
let pastePending = false;
const localFilePastePending = ref(false);
const readyLocalFiles = ref<{ token: string; count: number; manifest: string; digest: string }>();
const filePasteProgress = ref<number | "preparing" | "sent">();
const filePasteProgressLabel = computed(() => {
  const progress = filePasteProgress.value;
  if (typeof progress === "number") return "正在传输文件 " + progress + "%";
  if (progress === "preparing") return "正在准备粘贴";
  if (progress === "sent") return "已向 Windows 发送文件粘贴";
  return "";
});
const clipboardToolbarInfo = computed(() => filePasteProgressLabel.value || (readyLocalFiles.value
  ? readyLocalFiles.value.count + " 个文件已传完，待粘贴"
  : clipboardInfo.value));
let filePasteFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
function showFilePasteProgress(progress?: typeof filePasteProgress.value) {
  clearTimeout(filePasteFeedbackTimer);
  filePasteProgress.value = progress;
  if (progress === "sent") {
    filePasteFeedbackTimer = setTimeout(() => { filePasteProgress.value = undefined; }, 3500);
  }
}
let localFileDestination = 0;
let localFileConnection = 0;
let pasteGeneration = 0;
function stopFiles() {
  showFilePasteProgress();
  ++localFileConnection;
  readyLocalFiles.value = undefined;
  clearFileOffer(props.sessionId);
  installWait?.finish(false);
}
function fileMessage(message: string) {
  if (closed || !connected) return;
  const offer = fileOffer();
  if (message === "pending") {
    if (!document.hasFocus() || (props.active === false && Date.now() - copyGestureAt > 3000)) return;
    invalidateLocalFileDestination();
    beginFileOffer(props.sessionId);
    ++clipboardRevision;
    lastRemoteText = undefined;
    setClipboardInfo("正在从远端读取文件");
  } else if (/^[a-f0-9]{32}$/.test(message) && offer?.source === props.sessionId) {
    finishFileOffer(props.sessionId, props.sessionId + "/" + message);
    setClipboardInfo("文件已就绪，可切换到目标会话粘贴");
  } else if (message === "failed" || message === "clear") {
    clearFileOffer(props.sessionId);
    if (message === "failed") setClipboardInfo("文件复制失败；每次最多 64 个普通文件、合计 2 GiB", true);
  } else if (message === "rejected" || message === "installed:" + installWait?.token) {
    installWait?.finish(message !== "rejected");
  }
}
function installFileClipboard(token: string): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 10000);
    function finish(ok: boolean) {
      if (installWait?.finish !== finish) return;
      clearTimeout(timer);
      installWait = undefined;
      resolve(ok);
    }
    installWait = { token, finish };
    try {
      const stream = client.createClipboardStream(fileClipboardMime);
      sendClipboard(stream, token, () => finish(false));
    } catch {
      finish(false);
    }
  });
}

async function sendUploadedFiles(token: string, targetActive: () => boolean) {
  if (!targetActive()) return false;
  showFilePasteProgress("preparing");
  await clipboardQueue;
  if (!targetActive()) return false;
  const installed = await installFileClipboard(token);
  if (!targetActive()) return false;
  if (!installed)
    throw new Error("Windows 未接受文件剪贴板，请检查 RDP 剪贴板重定向设置");
  release();
  special([remotePasteKey(), 0x76]);
  setClipboardInfo("已向 Windows 发送文件粘贴");
  showFilePasteProgress("sent");
  return true;
}

async function pasteLocalFiles(files: File[]) {
  if (pastePending) {
    setClipboardInfo("正在处理上一批待粘贴文件", true);
    return;
  }
  const manifest = JSON.stringify(fileManifest(files));
  const batch = readyLocalFiles.value;
  if (batch && batch.manifest !== manifest) {
    setClipboardInfo("请先粘贴或移除上一批已传文件", true);
    return;
  }
  pastePending = true;
  localFilePastePending.value = true;
  const destination = ++localFileDestination;
  const connection = localFileConnection;
  prepareFilePaste();
  const sessionActive = () => connection === localFileConnection && connected && !closed;
  const targetActive = () => sessionActive() && destination === localFileDestination && canvasActive();
  try {
    if (batch) {
      showFilePasteProgress("preparing");
      if (await hashFile(new Blob(files)) !== batch.digest)
        throw new Error("文件内容不同，请先粘贴或移除上一批已传文件");
    } else {
      setClipboardInfo("正在传输 " + files.length + " 个文件");
      showFilePasteProgress(0);
      const route = "/sessions/" + encodeURIComponent(props.sessionId) + "/clipboard-files";
      const upload = await uploadClipboardFiles(route, files, showFilePasteProgress, sessionActive, true);
      if (!upload || !sessionActive()) return;
      readyLocalFiles.value = { ...upload, count: files.length, manifest };
    }
    const current = readyLocalFiles.value;
    if (!current || !sessionActive()) return;
    if (await sendUploadedFiles(current.token, targetActive)) readyLocalFiles.value = undefined;
    else if (sessionActive()) setClipboardInfo("文件已传完，请选好位置后粘贴");
  } catch (error) {
    if (sessionActive()) setClipboardInfo((error as Error).message || "文件粘贴失败", true);
  } finally {
    finishFilePaste();
  }
}

function prepareFilePaste() {
  ++pasteGeneration;
  ++clipboardRevision;
  clearFileOffer();
  useRemoteClipboard = false;
  lastRemoteText = undefined;
}
function finishFilePaste() {
  if (filePasteProgress.value !== "sent") showFilePasteProgress();
  localFilePastePending.value = false;
  pastePending = false;
}

function invalidateLocalFileDestination() {
  if (!localFilePastePending.value) return;
  ++localFileDestination;
  installWait?.finish(false);
}

function remotePoint(element: HTMLElement, point: { x: number; y: number }) {
  const position = Guacamole.Position.fromClientPosition(element, point.x, point.y);
  return {
    x: Math.floor(position.x / renderedScale.x) + screenOffset.value,
    y: Math.floor(position.y / renderedScale.y),
  };
}

let stationDropPending = false;
async function pasteReadyLocalFiles(stationToken?: string, point?: { x: number; y: number }) {
  const token = stationToken ?? readyLocalFiles.value?.token;
  if (!token || pastePending || !connected || closed || props.active === false) return;
  if (point && (!surface.value || !props.fileClipboard || !stationToken)) return;
  stationDropPending = !!point;
  pastePending = true;
  localFilePastePending.value = true;
  clipboardOpen.value = false;
  canvas.value?.focus({ preventScroll: true });
  prepareFilePaste();
  const destination = ++localFileDestination;
  const targetActive = () => destination === localFileDestination && canvasActive();
  try {
    if (point && surface.value && targetActive()) {
      // RDP exposes a framebuffer, not a Windows folder path. Focus the
      // window under the drop before installing the station clipboard.
      const { x, y } = remotePoint(surface.value, point);
      release();
      client.getDisplay().moveCursor(x, y);
      tunnel.sendMessage("mouse", x, y, 1);
      tunnel.sendMessage("mouse", x, y, 0);
    }
    if (await sendUploadedFiles(token, targetActive)) {
      if (!stationToken) readyLocalFiles.value = undefined;
    } else if (connected && !closed) {
      setClipboardInfo("文件仍待粘贴，请选好位置后重试", true);
    }
  } catch (error) {
    if (targetActive()) {
      setClipboardInfo((error as Error).message || "文件粘贴失败", true);
      if (stationToken) toggleClipboard();
    }
  } finally {
    stationDropPending = false;
    finishFilePaste();
  }
}

async function pasteFiles(offer: NonNullable<ReturnType<typeof fileOffer>>) {
  if (pastePending) return;
  pastePending = true;
  const generation = pasteGeneration;
  try {
    setClipboardInfo("正在等待源会话的文件");
    const token = await offer.ready;
    if (!token) {
      if (offer.detecting && !fileOffer() && generation === pasteGeneration && canvasActive()) {
        if (props.clipboard) await pasteWithControl();
        else special([remotePasteKey(), 0x76]);
      } else setClipboardInfo("源文件已失效，请重新复制", true);
      return;
    }
    if (fileOffer() !== offer || generation !== pasteGeneration || !canvasActive()) return;
    lastRemoteText = undefined;
    if (offer.source !== props.sessionId) {
      setClipboardInfo("正在准备远端粘贴");
      const installed = await installFileClipboard(token);
      if (!installed) {
        setClipboardInfo("目标会话未接受文件，请重新复制并检查 Windows 剪贴板重定向策略", true);
        return;
      }
    }
    if (fileOffer() === offer && generation === pasteGeneration && canvasActive()) {
      release();
      special([remotePasteKey(), 0x76]);
      setClipboardInfo("已在目标窗口执行文件粘贴");
    }
  } finally { pastePending = false; }
}
class ClipboardTimeoutError extends Error {}

function offerText(value: string, confirm: boolean): Promise<boolean> {
  return new Promise((resolve, reject) => {
    nextTextId = (nextTextId + 1) >>> 0 || 1;
    const id = nextTextId.toString(16).padStart(8, "0");
    const stream = client.createClipboardStream(confirm ? "text/plain;fnos-id=" + id : "text/plain");
    const finish = (accepted: boolean, error?: Error) => {
      if (awaitingText?.id === id) awaitingText = undefined;
      clearTimeout(timeout);
      clipboardTransfers.delete(cancel);
      stream.onack = () => {};
      if (error) reject(error);
      else resolve(accepted);
    };
    const cancel = () => finish(false, new Error("剪贴板发送已取消"));
    const timeout = setTimeout(() => finish(false, new ClipboardTimeoutError("远端剪贴板未确认，请重试")), 10000);
    clipboardTransfers.add(cancel);
    if (confirm) awaitingText = { id, acknowledge: accepted => finish(accepted) };
    sendClipboard(stream, value, error => finish(false, new Error(error)), () => { if (!confirm) finish(true); });
  });
}
function transferText(value: string, mode: "send" | "paste" | "sync" = "send") {
  const generation = pasteGeneration;
  const paste = mode === "paste";
  const stillActive = () => !keyboardPaste.value && generation === pasteGeneration && clipboardActive() && !(props.fileClipboard && fileOffer());
  const operation = clipboardQueue.catch(() => {}).then(async () => {
    if (!stillActive() || (mode === "sync" && remoteClipboardTimedOut.value)) return;
    if (props.protocol === "vnc" && initialEncoding === "ISO8859-1" && /[^\u0000-\u00ff]/u.test(value)) {
      setClipboardInfo("Latin-1 无法表示这段文字，已保留在剪贴板面板中", true);
      return;
    }
    const bytes = new TextEncoder().encode(value).length;
    // The gateway limits total base64 payload, including padding per 4096-byte chunk.
    const encodedBytes = Math.floor(bytes / 4096) * 5464 + Math.ceil((bytes % 4096) / 3) * 4;
    if (encodedBytes > 1 << 20) {
      setClipboardInfo("文字过长，未同步；请分段复制", true);
      return;
    }
    const confirm = props.protocol === "rdp";
    if (value !== lastRemoteText || (confirm && paste)) {
      lastRemoteText = undefined;
      textOfferFailed = true;
      // Windows can reject an offer temporarily. Retry only an explicit
      // rejection, with a new ID, while the original desktop remains active.
      const delays = [0, 80, 160, 320, 640, 1000];
      let accepted = false;
      for (const delay of delays) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!stillActive()) return;
        if (await offerText(value, confirm)) { accepted = true; break; }
      }
      if (!accepted) throw new Error("Windows 未接受此次剪贴板更新，请重试");
      remoteClipboardTimedOut.value = false;
      if (!stillActive()) return;
      textOfferFailed = false;
      lastRemoteText = value;
    }
    if (paste) special([remotePasteKey(), 0x76]);
    setClipboardInfo("文字已同步");
  });
  clipboardQueue = operation.catch((e) => {
    if (closed) return;
    if (e instanceof ClipboardTimeoutError) remoteClipboardTimedOut.value = true;
    setClipboardInfo(String(e.message || e), true);
  });
}
async function syncLocalClipboard() {
  if (localFilePastePending.value || keyboardPaste.value || remoteClipboardTimedOut.value || useRemoteClipboard || !clipboardActive() || (props.fileClipboard && fileOffer())) return;
  const revision = ++clipboardRevision;
  try {
    const value = await navigator.clipboard.readText();
    if (revision !== clipboardRevision || !clipboardActive()) return;
    text.value = value;
    transferText(value, "sync");
  } catch {
    if (revision === clipboardRevision && clipboardActive() && clipboardInfo.value === initialClipboardInfo) {
      setClipboardInfo("可直接在远程桌面粘贴，或使用面板发送文字");
    }
  }
}
function pasteOrdinaryFiles(files: File[]) {
  if (!files.length) {
    setClipboardInfo("浏览器未提供文件内容，请拖拽或使用上传文件", true);
    return;
  }
  void pasteLocalFiles(files);
}

function pasteClipboard(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (props.protocol === "rdp" && canvasActive() && data && hasFiles(data)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    release();
    if (!props.fileClipboard) {
      setClipboardInfo("请在会话设置中开启文件剪贴板并重连", true);
      return;
    }
    const { files, hasDirectory } = localFiles(data);
    if (hasDirectory) {
      setClipboardInfo("文件夹请使用文件传输面板上传", true);
      return;
    }
    pasteOrdinaryFiles(files);
    return;
  }
  const offer = props.fileClipboard && fileOffer();
  if (offer && canvasActive()) {
    event.preventDefault();
    event.stopImmediatePropagation();
    void pasteFiles(offer);
    return;
  }
  if (!clipboardActive() || !event.clipboardData) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  release();
  ++clipboardRevision; // Discard any older read initiated by focus.
  if (!event.clipboardData.types.includes("text/plain")) {
    setClipboardInfo("仅支持文字剪贴板", true);
    return;
  }
  useRemoteClipboard = false;
  text.value = event.clipboardData.getData("text/plain");
  pasteLocalText(text.value);
}
function pasteLocalText(value: string) {
  invalidateLocalFileDestination();
  if (keyboardPaste.value) void sendKeyboardText(value);
  else transferText(value, "paste");
}
async function pasteWithControl() {
  const revision = ++clipboardRevision;
  try {
    // Read within the key gesture: Control+V does not generate native paste on Mac.
    const value = await navigator.clipboard.readText();
    if (revision !== clipboardRevision || !clipboardActive()) return;
    text.value = value;
    pasteLocalText(value);
  } catch {
    if (revision !== clipboardRevision || !clipboardActive()) return;
    if (keyboardPaste.value) {
      setClipboardInfo("无法读取本机文字，请在剪贴板面板粘贴后发送", true);
      return;
    }
    // A manual text offer may still be waiting for Windows on plain HTTP.
    await clipboardQueue;
    if (revision !== clipboardRevision || !clipboardActive() || textOfferFailed) return;
    // The remote clipboard may already contain text sent from the manual panel.
    special([remotePasteKey(), 0x76]);
    setClipboardInfo("无法读取本机文字；已执行远端粘贴，新文字请用 Command+V 或面板发送", true);
  }
}
function copyRdpSelection(modifier: number) {
  let sent = false;
  const copied = copyTextWithEvent(() => {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    tunnel.sendMessage("copy-selection", id);
    special([modifier, 0x63]);
    sent = true;
    return readCopiedSelection(props.sessionId, id);
  });
  if (!sent) special([modifier, 0x63]);
  if (copied) reportLocalCopy("远端文字已复制到本机");
}
function clipboardShortcut(event: KeyboardEvent) {
  if (stationDropPending) invalidateLocalFileDestination();
  if (!canvasActive()) return;
  const key = event.key.toLowerCase();
  const paste = ((event.ctrlKey || event.metaKey) && key === "v") || (event.shiftKey && key === "insert");
  if ((event.ctrlKey || event.metaKey) && ["c", "x"].includes(key)) {
    invalidateLocalFileDestination();
    if (props.fileClipboard) beginFileOffer(props.sessionId, true);
    else clearFileOffer();
    copyGestureAt = Date.now();
  }
  const offer = props.fileClipboard && fileOffer();
  if (paste && (!keyboardPaste.value || offer) && useRemoteClipboard && (!offer || offer.source === props.sessionId)) {
    // A copy/cut inside this focused RDP desktop belongs to the remote app.
    // Its native clipboard can already be pasted, even before text reaches us.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) special([remotePasteKey(), 0x76]);
    return;
  }
  if (paste && offer) {
    event.preventDefault();
    event.stopImmediatePropagation();
    release();
    if (!event.repeat) void pasteFiles(offer);
    return;
  }
  const nativeFilePaste = props.fileClipboard && key === "v" && (localMac ? event.metaKey : event.ctrlKey);
  if (!props.clipboard && !nativeFilePaste && !(props.fileClipboard && event.metaKey && ["c", "x"].includes(key))) return;
  if (((event.ctrlKey || event.metaKey) && key === "v") || (event.shiftKey && key === "insert")) {
    if (key === "v" && !event.altKey && ((localMac && event.ctrlKey && !event.metaKey) || (keyboardPaste.value && !localMac && event.metaKey))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      release();
      if (!event.repeat) void pasteWithControl();
      return;
    }
    // Allow the browser's native paste event, but keep Guacamole from sending V
    // before the clipboard stream has finished.
    event.stopImmediatePropagation();
  } else if (!event.altKey && !event.shiftKey && ["c", "x"].includes(key)) {
    const modifier = event.metaKey ? 0xffe7 : event.ctrlKey ? 0xffe3 : 0;
    if (!modifier) return;
    const mapped = mappedModifier(modifier);
    if (!(event.metaKey && props.protocol === "vnc") && mapped !== 0xffe3) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    if (props.protocol === "rdp" && props.clipboard) {
      useRemoteClipboard = true;
      ++clipboardRevision;
      ++pasteGeneration;
    }
    if (props.protocol === "rdp" && props.clipboard && key === "c" && !navigator.clipboard?.writeText)
      copyRdpSelection(mapped);
    else special([mapped, key.charCodeAt(0)]);
  }
}
async function receiveRemoteText(value: string) {
  if (closed || !connected) return;
  ++clipboardRevision;
  text.value = value;
  textOfferFailed = false;
  lastRemoteText = value;
  if (!clipboardActive()) { clearFileOffer(props.sessionId); return; }
  clearFileOffer();
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    else if (!copyTextWithEvent(value)) {
      setClipboardInfo("自动写入受限；请点击“复制到本机”", true);
      return;
    }
    reportLocalCopy("远端文字已复制到本机");
  } catch {
    setClipboardInfo("自动写入受限；请点击“复制到本机”", true);
  }
}
function sendText() {
  if (keyboardPaste.value) { void sendKeyboardText(text.value); return; }
  useRemoteClipboard = false;
  clearFileOffer();
  lastRemoteText = undefined;
  canvas.value?.focus({ preventScroll: true });
  ++clipboardRevision;
  transferText(text.value);
}
const keyboardPaste = ref(false);
const keyboardPasteAdvancedOpen = ref(false);
watch(keyboardPaste, () => {
  ++pasteGeneration;
  ++clipboardRevision;
  stopKeyboardInput();
  useRemoteClipboard = false;
  lastRemoteText = undefined;
}, { flush: "sync" });
const keyboardSending = ref(false);
let keyboardRun = 0;
let composingHex = false;
function stopKeyboardInput() {
  if (!keyboardSending.value) return;
  ++keyboardRun;
  if (composingHex && connected) {
    client.sendKeyEvent(1, 0xff1b);
    client.sendKeyEvent(0, 0xff1b);
  }
  composingHex = false;
  keyboardSending.value = false;
  setClipboardInfo("键盘输入已停止");
}
watch(clipboardOpen, open => { if (!open) stopKeyboardInput(); }, { flush: "sync" });
async function sendKeyboardText(value: string, method: "gtk" | "windows" = "gtk") {
  if (keyboardSending.value || props.protocol !== "rdp" || !connected || !value) return;
  const chars = Array.from(value.replace(/\r\n?/g, "\n"));
  if (chars.some(ch => ch !== "\t" && ch !== "\n" && /[\x00-\x1f\x7f-\x9f]/.test(ch))) {
    setClipboardInfo("文本含有无法通过键盘输入的控制字符", true);
    return;
  }
  ++pasteGeneration;
  ++clipboardRevision;
  release();
  const run = ++keyboardRun;
  const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const tap = (key: number) => { client.sendKeyEvent(1, key); client.sendKeyEvent(0, key); };
  clipboardOpen.value = true;
  keyboardSending.value = true;
  try {
    for (const [index, ch] of chars.entries()) {
      if (run !== keyboardRun) return;
      setClipboardInfo(`键盘输入 ${index} / ${chars.length}`);
      if (ch === "\n") tap(0xff0d);
      else if (method === "windows") {
        if (ch === "\t") tap(0xff09);
        // FreeRDP sends UTF-16 code units, including both halves of a surrogate pair.
        else for (let i = 0; i < ch.length; i++) tap(0x01000000 | ch.charCodeAt(i));
      } else {
        // GTK Unicode entry avoids layout-dependent punctuation and surrogate splitting.
        client.sendKeyEvent(1, 0xffe3);
        client.sendKeyEvent(1, 0xffe1);
        tap(0x55);
        client.sendKeyEvent(0, 0xffe1);
        client.sendKeyEvent(0, 0xffe3);
        composingHex = true;
        await pause(35);
        if (run !== keyboardRun) return;
        for (const digit of ch.codePointAt(0)!.toString(16)) tap(digit.charCodeAt(0));
        tap(0x20);
        composingHex = false;
      }
      if (method === "gtk" || index % 16 === 15) await pause(method === "gtk" ? 45 : 16);
    }
    if (run === keyboardRun) setClipboardInfo(`已通过键盘发送 ${chars.length} 个字符`);
  } catch {
    if (run === keyboardRun) { stopKeyboardInput(); setClipboardInfo("键盘发送中断，请检查远端已输入的内容", true); }
  } finally {
    if (run === keyboardRun) keyboardSending.value = false;
  }
}
async function copyText() {
  try {
    await navigator.clipboard.writeText(text.value);
    reportLocalCopy("已复制到本机");
  } catch {
    // User-triggered fallback for HTTP and browsers without the async API.
    const field = panel.value?.querySelector<HTMLTextAreaElement>(".clipboard textarea");
    field?.focus();
    field?.select();
    const copied = !!field && document.execCommand("copy");
    if (copied) reportLocalCopy("已复制到本机");
    else setClipboardInfo("请选中文字后复制", true);
  }
}
onMounted(async () => {
  fadeHandleLater();
  updateViewport();
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("blur", leaveWorkspace);
  window.addEventListener("focus", syncLocalClipboard);
  window.addEventListener("resize", updateViewport);
  window.visualViewport?.addEventListener("resize", trackKeyboardViewport);
  document.addEventListener("fullscreenchange", updateViewport);
  try {
    const t = await api("/sessions/" + props.sessionId + "/ticket", "POST", {});
    if (closed) return;
    resumable.value = !!t.resumableFileTransfer;
    tunnel = new Guacamole.WebSocketTunnel(t.webSocketPath);
    client = new Guacamole.Client(tunnel);
    const receiveInstruction = tunnel.oninstruction;
    const encoder = new TextEncoder();
    tunnel.oninstruction = (opcode: string, args: string[]) => {
      if (opcode === "file-ready") { advancedTransfer.scheduleRefresh(); return; }
      if (opcode === "file-notice") { stagedNotice.value = args[0] || ""; return; }
      if (settingsOpen.value && measureDisplay.value) {
        // Count incoming Guacamole instruction bytes, excluding WebSocket framing.
        displayBytes += opcode.length + String(opcode.length).length + 2;
        for (const arg of args) {
          const length = /^[\x00-\x7f]*$/.test(arg) ? arg.length : encoder.encode(arg).length;
          displayBytes += length + String(arg.length).length + 2;
        }
        if (opcode === "sync") displayUpdates++;
      }
      receiveInstruction?.call(tunnel, opcode, args);
    };
    tunnel.onstatechange = (state: number) => {
      if (closed) return;
      if (state === 0) emit('progress', 'connecting');
      if (state === 1) emit('progress', 'waiting');
      if (state === 2) {
        status.value = firstFrame ? '已中断' : '连接失败';
        disconnectTransfer();
        screenWindows.close();
      }
      if (state === 3) status.value = '连接不稳定';
    };
    const el = client.getDisplay().getElement();
    surface.value!.appendChild(el);
    client.onstatechange = (state: number) => {
      connected = state === 3; // Guacamole.Client.State.CONNECTED
      if (state === 1) emit('progress', 'connecting');

      if (!closed && state >= 4) status.value = firstFrame ? '已中断' : '连接失败';
      if (connected) updateViewport();
      else { clearTimeout(resizeTimer); clearTimeout(resizeRetry); stopClipboard(); stopFiles(); }
    };
    client.onsync = () => {
      if (closed || (firstFrame && !screenWindows.active)) return;
      // A sync only schedules rendering. Wait for the display queue to flush.
      client.getDisplay().flush(() => {
        if (!closed && connected && screenWindows.active) screenWindows.update(client.getDisplay());
        if (!closed && !firstFrame && connected && client.getDisplay().getWidth() > 0 && client.getDisplay().getHeight() > 0) {
          firstFrame = true;
          status.value = '已连接';
          emit('progress', 'ready');
        }
      });
    };
    client.onerror = () => {
      status.value = "连接失败";
      error.value = "桌面连接失败，正在读取详细状态";
      emit("progress", "failed", error.value);
      release();
    };
    client.getDisplay().onresize = () => {
      remoteResolution.value = { width: client.getDisplay().getWidth(), height: client.getDisplay().getHeight() };
      fit();
      if (connected && props.protocol === "rdp") requestRemoteSize();
    };
    if (props.protocol === "rdp" && props.fileTransfer) {
      client.onfile = receive;
    }
    client.onclipboard = (stream: any, mime: string) => {
      if (props.protocol === "rdp" && props.clipboard && mime === "application/x-fnos-rdp-text-status") {
        receiveClipboard(stream, textStatus);
        return;
      }
      if (props.fileClipboard && mime === fileClipboardMime) {
        receiveClipboard(stream, fileMessage);
        return;
      }
      if (!props.clipboard || mime !== "text/plain") {
        client.sendAck(stream.index, "不支持该类型", 256);
        return;
      }
      if (props.protocol === "rdp") {
        // A remote menu copy announces text before the payload arrives.
        // Paste can use the remote clipboard immediately. A later copy or
        // focus change invalidates these bytes for local synchronisation.
        const revision = ++clipboardRevision;
        if (clipboardActive()) {
          invalidateLocalFileDestination();
          useRemoteClipboard = true;
        }
        receiveClipboard(stream, value => {
          if (revision === clipboardRevision) void receiveRemoteText(value);
        });
      } else receiveClipboard(stream, receiveRemoteText);
    };
    keyboard = new Guacamole.Keyboard(canvas.value);
    keyboard.onkeydown = (k: number) => {
      if (status.value === "已连接") sendKeyboardKey(true, k);
      return false;
    };
    keyboard.onkeyup = (k: number) => sendKeyboardKey(false, k);
    // Pointer coordinates start at the visible viewport, independently of
    // the transform used to crop the combined RDP framebuffer.
    const pointerSurface = surface.value!;
    const pointerEvents = ["mousedown", "mouseup", "mousemove"];
    const pointerReady = () => {
      if (closed || status.value !== "已连接") return false;
      if (!mobileKeyboardFocused.value) canvas.value?.focus({ preventScroll: true });
      return true;
    };
    const mouse = new Guacamole.Mouse(pointerSurface);
    mouse.onEach(pointerEvents, (e: any) => {
      if (!pointerReady()) return;
      if (e.type === "mousedown") resetTouchGesture?.();
      const remote = new Guacamole.Mouse.State(e.state);
      remote.x = remote.x / renderedScale.x + screenOffset.value;
      remote.y /= renderedScale.y;
      client.sendMouseState(remote);
    });
    resetTouchGesture = bindTouchMouse(pointerSurface, (point, mask) => {
      if (!pointerReady()) return;
      const { x, y } = remotePoint(pointerSurface, point);
      client.getDisplay().moveCursor(x, y);
      // The vendored client only encodes the five vertical/basic mouse buttons.
      tunnel.sendMessage("mouse", x, y, mask);
    });
    observer = new ResizeObserver(updateViewport);
    observer.observe(canvas.value!);
    const query = new URLSearchParams({ ticket: t.ticket });
    if (resumable.value) query.set("transfer", "resumable");
    if (props.protocol === "rdp") {
      playbackContext = Guacamole.AudioContextFactory.getAudioContext();
      if (playbackContext) {
        query.set("audio", "pcm");
        resumePlayback();
        client.onaudio = (stream: any, mime: string) => {
          const player = Guacamole.AudioPlayer.getInstance(stream, mime);
          if (player) {
            // Drop live audio while autoplay is blocked to avoid replaying old sound on click.
            const play = stream.onblob;
            stream.onblob = (data: string) => {
              if (playbackContext?.state === "running") play(data);
            };
          }
          return player;
        };
      }
    }
    client.connect(query.toString());
    timer = setInterval(async () => {
      try {
        const s = await api("/sessions/" + props.sessionId);
        status.value = s.state === "ACTIVE" && !connected ? "已中断" : states[s.state] || s.state;
        if (["FAILED", "CLOSED", "INTERRUPTED"].includes(s.state)) {
          error.value = reasons[s.endReason] || s.endReason || "连接已结束";
          emit("progress", "failed", error.value);
          release();
          client?.disconnect();
          clearInterval(timer);
        }
      } catch (e) {
        error.value = String(e);
      }
    }, 1000);
  } catch (e) {
    error.value = String(e);
    status.value = "连接失败";
    emit("progress", "failed", (e as Error).message || String(e));
  }
});
onBeforeUnmount(() => {
  resetTouchGesture?.();
  closed = true;
  disconnectTransfer();
  screenWindows.close();
  advancedTransfer.dispose();
  cancelKeyboardRestore();
  resetMobileComposition();
  stopFiles();
  clearTimeout(toolsTimer);
  clearTimeout(fadeTimer);
  handleDrag = undefined;
  stopClipboard();
  clearInterval(timer);
  clearTimeout(resizeTimer);
  clearTimeout(resizeRetry);
  observer?.disconnect();
  window.visualViewport?.removeEventListener("resize", trackKeyboardViewport);
  window.removeEventListener("resize", updateViewport);
  document.removeEventListener("fullscreenchange", updateViewport);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("blur", leaveWorkspace);
  window.removeEventListener("focus", syncLocalClipboard);
  release();
  client?.disconnect();
  api("/sessions/" + props.sessionId, "DELETE").catch(() => {});
});
</script>
<template>
  <section ref="panel" class="desktop-panel" @click.capture="resumePlayback" @keydown.capture="resumePlayback" @pointerup.capture="resumePlayback">
    <button v-if="!toolbarTarget" class="desktop-tools-handle" :class="{ 'handle-faded': handleFaded && !toolsOpen, 'handle-behind-settings': settingsOpen }"
      :style="{ left: handleLeft + 'px', top: handleTop + 'px' }"
      :aria-label="toolsOpen ? '收起桌面工具栏' : '显示桌面工具栏'" :aria-expanded="toolsOpen"
      title="桌面工具 · 拖动可移动位置" @click="toggleTools"
      @pointerdown="startHandleDrag" @pointermove="moveHandle" @pointerup="endHandleDrag" @pointercancel="endHandleDrag"
      @pointerenter="wakeHandle" @pointerleave="fadeHandleLater" @focus="wakeHandle" @blur="fadeHandleLater">
      <X v-if="toolsOpen" :size="18"/><SlidersHorizontal v-else :size="18"/>
    </button>
    <div ref="tools" role="region" aria-label="桌面工具" :aria-hidden="!toolbarTarget && !toolsOpen" @keydown.esc.stop.prevent="closeToolsAndFocus" class="desktop-overlay" :class="{ 'tools-open': toolsOpen || toolbarTarget, 'integrated-overlay': toolbarTarget }" @mouseenter="showTools" @mouseleave="hideToolsLater" @focusin="showTools" @focusout="hideToolsLater">
      <Teleport :to="toolbarTarget || 'body'" :disabled="!toolbarTarget">
      <div v-show="!toolbarTarget || active" class="desktop-tools" :class="{ 'integrated-tools': toolbarTarget }">
        <div v-if="!toolbarTarget" class="desktop-identity"><Monitor v-if="!toolbarTarget" :size="18"/><strong v-if="!toolbarTarget">{{ name }}</strong><span class="status" :class="{ good: status === '已连接' }">{{ status }}</span></div>
        <div class="desktop-actions">
          <button ref="settingsButton" aria-label="会话设置" title="会话设置" :class="{ 'session-settings-active': settingsOpen }" :aria-expanded="settingsOpen" @click="toggleSettings"><Settings :size="16" aria-hidden="true"/><span v-if="!toolbarTarget">会话设置</span></button>
          <button v-if="clipboard || fileClipboard" ref="clipboardButton" type="button" aria-label="剪贴板"
            :class="{ 'session-settings-active': clipboardOpen }" :title="'剪贴板 · ' + clipboardToolbarInfo"
            :aria-description="clipboardToolbarInfo" :aria-expanded="clipboardOpen" :aria-controls="clipboardId + '-panel'" @click="toggleClipboard">
            <span class="clipboard-indicator" aria-hidden="true">
              <span v-if="typeof filePasteProgress === 'number'" class="clipboard-percent">{{ filePasteProgress }}%</span>
              <LoaderCircle v-else-if="filePasteProgress === 'preparing'" :size="16" class="clipboard-placing" />
              <Check v-else-if="filePasteProgress === 'sent'" :size="16" class="clipboard-sent" />
              <template v-else>
                <Clipboard :size="16"/>
                <span v-if="readyLocalFiles || clipboardAttention || remoteClipboardTimedOut"
                  class="clipboard-attention" :class="{ 'clipboard-files-ready': readyLocalFiles }"/>
              </template>
            </span>
            <span v-if="!toolbarTarget" class="secondary-label">剪贴板</span>
          </button>
          <AppSelect v-if="dualScreenReady" v-model="screenView" :options="screenViewOptions" aria-label="切换远程屏幕" class="desktop-screen-select" />
          <button v-if="protocol === 'rdp'" ref="transferButton" type="button"
            :class="{ 'session-settings-active': transferOpen }"
            :aria-controls="transferId" :aria-expanded="transferOpen" aria-label="文件传输" :title="readyDownloads ? '有文件可下载' : '文件传输'"
            :aria-description="readyDownloads ? readyDownloads + ' 个文件可下载' : undefined"
            @click="transferOpen ? closeTransfer() : openTransfer()">
            <FolderUp :size="16" aria-hidden="true"/><span v-if="!toolbarTarget">文件传输</span>
            <span v-if="readyDownloads" class="clipboard-attention" aria-hidden="true"/>
          </button>
          <button v-if="showMobileKeyboard" type="button" class="mobile-keyboard-button" :class="{ 'session-settings-active': mobileKeyboardFocused }"
            :disabled="status !== '已连接'" aria-label="键盘" title="打开本机键盘" @click="openMobileKeyboard">
            <Keyboard :size="16" aria-hidden="true"/><span class="mobile-keyboard-label">键盘</span>
          </button>
          <button v-if="!toolbarTarget" aria-label="全屏" @click="fullscreen"><Maximize :size="16"/></button>
          <button v-if="!toolbarTarget" aria-label="断开" @click="disconnect"><Unplug :size="16"/><span class="secondary-label">断开</span></button>
          <button v-if="!toolbarTarget && ['已断开', '连接失败', '已中断'].includes(status)" @click="emit('reconnect')">重新连接</button>
        </div>
      </div>
      </Teleport>
      <div v-if="error" class="desktop-message error" role="alert">{{ error }}</div>
      <section ref="settingsPanel" v-show="settingsOpen" class="session-settings" :style="{ maxHeight: settingsMaxHeight }" role="dialog" aria-label="会话设置" aria-modal="false" @keydown.esc.stop.prevent="closeSettings">
        <div class="session-settings-heading"><h2>会话设置</h2><button aria-label="关闭会话设置" @click="closeSettings"><X :size="16"/></button></div>
        <div class="session-settings-body">
          <section class="session-settings-group"><h3>画质与性能</h3>
            <label class="session-row">画质模式<AppSelect v-model="renderMode" @change="changeRenderMode" aria-label="画质模式" :options="renderModeOptions"/></label>
            <p class="session-settings-hint">{{ renderMode === 'clear' ? '无损画面，适合文字和代码；视频可能较慢。' : renderMode === 'smooth' ? (protocol === 'rdp' ? '优先动态画面；自动分辨率最高 1920 × 1080，固定分辨率保持所选尺寸。' : '降低图像质量与压缩负担，优先动态画面。') : '自动平衡画面清晰度和传输速度，适合日常操作。' }}</p>
            <label class="session-row">帧率上限<AppSelect v-model="frameRateLimit"
              aria-label="帧率上限" :options="frameRateOptions"/></label>
            <details class="session-scale-details quality-options">
              <summary>高级画质</summary>
              <template v-if="protocol === 'rdp'">
                <label class="session-row">色深<AppSelect v-model="colorDepth" aria-label="RDP 色深" :options="colorDepthOptions"/></label>
                <label class="session-row">图形管线<AppSelect v-model="rdpGraphics" aria-label="RDP 图形管线"
                  :disabled="colorDepth === '16' || renderMode === 'clear'" :options="graphicsOptions"/></label>
              </template>
              <template v-else>
                <label v-if="renderMode !== 'clear'" class="session-row">JPEG 画质<AppSelect v-model="vncQuality" aria-label="JPEG 画质" :options="vncQualityOptions"/></label>
                <label class="session-row">压缩级别<AppSelect v-model="vncCompression" aria-label="VNC 压缩级别" :options="vncQualityOptions"/></label>
              </template>
            </details>
            <details class="session-scale-details" @toggle="toggleDisplayMeasurements">
              <summary>传输统计</summary>
              <dl class="display-rate" v-if="measureDisplay && displayRate">
                <dt>接收流量</dt><dd>{{ displayRate.download.toFixed(2) }} Mbps</dd>
                <dt>画面更新</dt><dd>{{ displayRate.updates }} 次/秒</dd>
              </dl>
              <p v-else-if="measureDisplay" class="session-settings-hint">正在等待会话数据</p>
            </details>
          </section>
          <section class="session-settings-group"><h3>显示</h3>
            <label v-if="protocol === 'rdp'" class="session-row">桌面壁纸<input class="session-wallpaper-switch" type="checkbox" role="switch" aria-label="桌面壁纸" v-model="wallpaper" @change="saveWallpaper(wallpaper)" /></label>
            <label class="session-row">画面适配<AppSelect v-model="zoom" @change="updateViewport" aria-label="画面缩放"
              :options="[
                { value: 'fit', label: '适应窗口（保持比例）' }, { value: 'fill', label: '铺满窗口（拉伸）' }, { value: '1', label: '像素原始尺寸' },
                { value: '1.25', label: '放大 125%' }, { value: '1.5', label: '放大 150%' },
                { value: '2', label: '放大 200%' }, { value: '0.75', label: '缩小 75%' }, { value: '0.5', label: '缩小 50%' },
              ]"/></label>
            <label v-if="protocol === 'rdp'" class="session-row">屏幕布局<AppSelect :model-value="dualScreen ? 'dual' : 'single'" @change="dualScreen = $event === 'dual'" aria-label="屏幕布局"
              :options="[{ value: 'single', label: '单屏' }, { value: 'dual', label: '双屏（每屏 1920 × 1080）' }]"/></label>
            <div v-if="dualScreenReady && !showMobileKeyboard" class="session-row">
              <span>独立窗口</span>
              <div class="session-key-actions">
                <button type="button" @click="openScreenWindow(1)">打开屏幕 1</button>
                <button type="button" @click="openScreenWindow(2)">打开屏幕 2</button>
              </div>
            </div>
            <p v-if="screenWindowNotice" class="session-settings-hint" role="status">{{ screenWindowNotice }}</p>
            <label v-if="protocol === 'rdp' && !rdpDualScreen" class="session-row">分辨率<AppSelect v-model="resolutionChoice" @change="chooseResolution" aria-label="分辨率" :options="displayResolutionOptions"/></label>
            <form v-if="protocol === 'rdp' && !rdpDualScreen && resolutionChoice === 'custom'" class="custom-resolution" @submit.prevent="applyCustomResolution">
              <div class="custom-resolution-fields">
                <label>宽度<input v-model="customWidth" inputmode="numeric" maxlength="4" aria-label="分辨率宽度" /></label>
                <label>高度<input v-model="customHeight" inputmode="numeric" maxlength="4" aria-label="分辨率高度" /></label>
              </div>
              <p v-if="!customValid" class="session-settings-hint">宽度 320–4096，高度 200–2160</p>
              <button type="submit" :disabled="!customValid">应用分辨率</button>
            </form>
            <div class="session-row session-resolution-readout"><span>实际分辨率</span><output aria-label="实际分辨率">{{ remoteResolution.width && remoteResolution.height ? `${remoteResolution.width} × ${remoteResolution.height}` : '等待远端返回' }}{{ resizeInfo ? ` · ${resizeInfo}` : '' }}{{ rdpDualScreen && status === '已连接' && !dualScreenReady ? ' · 远端未应用双屏尺寸' : '' }}</output></div>
            <div v-if="protocol === 'rdp' && !rdpDualScreen" class="session-row session-content-size"><span :id="contentLabelId">内容大小</span><fieldset title="内容大小保存后，通过重连应用；Windows 将按匹配的显示比例绘制">
              <div class="content-size-options" role="radiogroup" :aria-labelledby="contentLabelId" @keydown="contentSizeKey">
                <button v-for="preset in [{ value: 0.75, label: '小' }, { value: 1, label: '标准' }, { value: 1.5, label: '大' }]" :key="preset.value" role="radio" :aria-checked="Number(displayScale) === preset.value" @click="chooseContentSize(preset.value)">{{ preset.label }}</button>
              </div>
              <details class="session-scale-details"><summary>更多比例<span>{{ Math.round(Number(displayScale) * 100) }}%</span></summary>
                <AppSelect v-model="displayScale" @change="changeDisplayScale" aria-label="显示缩放" :options="[
                  { value: '0.5', label: '50% · 更多内容' }, { value: '0.75', label: '75%' },
                  { value: '1', label: '100% · 标准' }, { value: '1.25', label: '125%' },
                  { value: '1.5', label: '150% · 大字' }, { value: '1.75', label: '175%' }, { value: '2', label: '200%' },
                ]"/>
              </details>
            </fieldset></div>
          </section>
          <section class="session-settings-group"><h3>剪贴板</h3>
            <div class="session-clipboard-options">
              <div class="session-clipboard-option">
                <label :for="clipboardId + '-text'">文本剪贴板</label>
                <input :id="clipboardId + '-text'" class="session-wallpaper-switch" type="checkbox" role="switch" v-model="textEnabled" />
              </div>
              <div v-if="protocol === 'rdp'" class="session-clipboard-option">
                <label :for="clipboardId + '-files'">文件剪贴板</label>
                <input :id="clipboardId + '-files'" class="session-wallpaper-switch" type="checkbox" role="switch" v-model="filesEnabled" />
              </div>
            </div>
            <div v-if="protocol === 'rdp' && clipboard" class="session-scale-details">
              <div class="flex items-center gap-1">
                <button type="button" class="session-clipboard-disclosure"
                  :aria-expanded="keyboardPasteAdvancedOpen" :aria-controls="clipboardId + '-advanced'"
                  @click="keyboardPasteAdvancedOpen = !keyboardPasteAdvancedOpen">
                  <ChevronRight :size="12" :class="{ 'rotate-90': keyboardPasteAdvancedOpen }" aria-hidden="true" />
                  高级选项
                </button>
                <ElPopover v-if="settingsOpen" trigger="click" placement="top-start" :append-to="panel"
                  width="min(288px, calc(100vw - 32px))">
                  <template #reference>
                    <button type="button" class="session-clipboard-help" aria-label="键盘粘贴说明">
                      <CircleHelp :size="15" aria-hidden="true" />
                    </button>
                  </template>
                  <p class="m-0 leading-relaxed">仅在远端使用 Linux GTK 应用时开启。Windows 上粘贴中文可能会打出一串十六进制字符，请关闭此选项并使用文本剪贴板。键盘粘贴较慢，换行会按下回车。</p>
                </ElPopover>
              </div>
              <div v-show="keyboardPasteAdvancedOpen" :id="clipboardId + '-advanced'" class="session-clipboard-option">
                <label :for="clipboardId + '-keyboard'">使用键盘粘贴</label>
                <input :id="clipboardId + '-keyboard'" v-model="keyboardPaste" class="session-wallpaper-switch" type="checkbox" role="switch" />
              </div>
            </div>
            <label v-if="protocol === 'vnc' && textEnabled" class="session-row"><span class="font-semibold text-ink">文本编码</span><AppSelect
              v-model="clipboardEncoding" aria-label="剪贴板文本编码"
              :options="[{ value: 'UTF-8', label: 'UTF-8' }, { value: 'ISO8859-1', label: 'Latin-1（旧服务器）' }]"
            /></label>
          </section>
          <section class="session-settings-group"><h3>键盘</h3>
            <label class="session-row">按键映射<AppSelect v-model="modifierMode" @change="changeModifierMode" aria-label="键盘映射" :options="[
              { value: 'native', label: '沿用本机设置' }, { value: 'mac', label: 'Command / Win 作为 Ctrl' },
              { value: 'swap', label: '交换 Ctrl 与 Command / Win' },
            ]"/></label>
            <label v-if="protocol==='vnc'" class="session-row">远端粘贴快捷键<AppSelect v-model="pasteModifier" @change="savePasteModifier" aria-label="远端粘贴快捷键" :options="[{value:'ctrl',label:'Ctrl+V · Windows / Linux'},{value:'command',label:'Command+V · macOS'}]"/></label>
            <div class="session-row"><span>特殊按键</span><div class="session-key-actions">
              <button :disabled="status !== '已连接'" @click="special([0xffe3, 0xffe9, 0xffff])">Ctrl+Alt+Del</button>
              <button :disabled="status !== '已连接'" @click="special([protocol === 'rdp' ? 0xffeb : 0xffe7])">{{ protocol === 'rdp' ? 'Win' : 'Win / Command' }}</button>
              <button :disabled="status !== '已连接'" @click="special([0xffe9])">{{ protocol === 'rdp' ? 'Alt' : 'Option' }}</button>
            </div></div>
          </section>
        </div>
        <footer v-if="reconnectPending" class="session-settings-footer">
          <p>{{ pendingLabels }}待应用</p>
          <button @click="applySettings()">重新连接并应用</button>
        </footer>
      </section>
    </div>
    <div
      ref="canvas"
      tabindex="0"
      class="remote-canvas"
      @dragover="allowFileDrop($event, true)" @drop="dropFiles($event, true)"
      :class="{ 'remote-canvas-fit': zoom === 'fit' || zoom === 'fill' }"
      aria-label="远程桌面画布"
      @pointerdown="operateCanvas"
      @mousedown="preserveKeyboardFocus"
      @blur="leaveCanvas"
      @focus="syncLocalClipboard"
      @keydown.capture="clipboardShortcut"
      @paste.capture="pasteClipboard"
    ><div ref="surface" class="remote-surface" /></div>
    <textarea v-if="showMobileKeyboard" ref="mobileKeyboardInput" class="mobile-keyboard-input" tabindex="-1"
      aria-label="远程键盘输入" readonly inputmode="text" enterkeyhint="enter" autocomplete="off"
      autocapitalize="off" autocorrect="off" spellcheck="false"
      @focus="focusMobileKeyboard" @blur="blurMobileKeyboard"
      @input="receiveMobileInput" @compositionstart="mobileComposing = true" @compositionend="commitMobileComposition"
      @keydown.esc.prevent.stop="returnToCanvas" />
    <section v-if="transferOpen" :id="transferId" class="clipboard file-transfer" role="dialog"
      :aria-labelledby="transferId + '-heading'" aria-modal="false"
      @keydown.esc.stop.prevent="closeTransfer" @dragover="allowFileDrop" @drop="dropFiles">
      <div class="clipboard-heading">
        <h2 :id="transferId + '-heading'" ref="transferHeading" tabindex="-1">文件传输</h2>
        <button type="button" aria-label="关闭传输面板" @click="closeTransfer"><X :size="16" /></button>
      </div>
      <div v-if="!fileTransfer" class="clipboard-body">
        <p>开启后会重新连接，Windows 会显示「fnOS Transfer」盘。</p>
        <div class="clipboard-actions">
          <button type="button" class="primary" :disabled="status !== '已连接'" @click="applySettings({ fileTransfer: true })">开启并重连</button>
        </div>
      </div>
      <div v-else class="clipboard-body file-transfer-body">
        <div class="clipboard-actions">
          <input ref="transferInput" type="file" multiple hidden @change="selectTransferFiles" />
          <button type="button" class="primary" :disabled="status !== '已连接' || !uploadAvailable" @click="transferInput?.click()">
            <FolderUp :size="16" aria-hidden="true" />上传文件
          </button>
          <input v-if="resumable" ref="folderInput" type="file" webkitdirectory multiple hidden @change="selectTransferFiles" />
          <button v-if="resumable" type="button" :disabled="status !== '已连接'" @click="selectTransferFolder">上传文件夹</button>
          <button type="button" :disabled="status !== '已连接'" @click="applySettings({ fileTransfer: false })">停用并重连</button>
        </div>
        <details>
          <summary>传输方法</summary>
          <p v-if="resumable">把文件或文件夹拖入本面板，上传到「fnOS Transfer」盘。下载时，把远端内容复制到「fnOS Transfer」盘中的 Download 文件夹。单个文件或文件夹最多 2 GiB，文件夹最多 512 项。未传完的上传和待下载文件暂存 24 小时。</p>
          <p v-if="resumable && !canSaveFolder">当前浏览器可逐个下载文件。保留目录结构保存到本机需要支持文件夹选择的浏览器。</p>
          <p v-if="!resumable">把文件拖入本面板，上传到「fnOS Transfer」盘，单个文件最多 2 GiB。从远端下载时，把文件复制到「fnOS Transfer」盘中的 Download 文件夹。</p>
        </details>
        <p v-if="resumable && stagedNotice" class="transfer-notice" role="status">{{ stagedNotice }}</p>
        <ul v-if="resumable && stagedUploads.length" class="transfer-list">
          <li v-for="row in stagedUploads" :key="row.id">
            <div class="transfer-row">
              <strong :title="row.name">{{ row.name }}</strong>
              <button v-if="row.state === '待续传'" type="button" :disabled="status !== '已连接'" @click="advancedTransfer.resume(row)">继续</button>
              <button v-if="row.state === '待续传'" type="button" @click="advancedTransfer.discard(row)">移除</button>
            </div>
            <div class="transfer-meta"><span>{{ row.state }} · {{ formatFileSize(row.size) }}</span></div>
            <progress v-if="row.state === '传输中' && row.size" :aria-label="'上传进度 ' + row.name" :value="row.bytes" :max="row.size" />
            <p v-if="row.message" class="transfer-notice" role="status">{{ row.message }}</p>
          </li>
        </ul>
        <ul v-if="resumable && canSaveFolder && downloadFolders.length" class="transfer-list">
          <li v-for="folder in downloadFolders" :key="folder" class="transfer-row">
            <strong :title="folder">{{ folder }}</strong>
            <button type="button" :disabled="!!folderSaving" @click="advancedTransfer.saveFolder(folder)">
              {{ folderSaving === folder ? `已处理 ${folderProgress} 项` : '保存文件夹' }}
            </button>
          </li>
        </ul>
        <ul v-if="resumable && stagedDownloads.some(item => !item.directory)" class="transfer-list">
          <li v-for="item in stagedDownloads.filter(item => !item.directory)" :key="item.id">
            <div class="transfer-row">
              <strong :title="item.path">{{ item.path }}</strong>
              <a :href="advancedTransfer.downloadURL(item)" :download="item.path.split('/').pop()" :aria-label="'下载 ' + item.path">下载</a>
              <button type="button" :aria-label="'清除暂存 ' + item.path" @click="advancedTransfer.forget(item)">清除</button>
            </div>
            <div class="transfer-meta"><span>{{ formatFileSize(item.size) }}</span></div>
          </li>
        </ul>
        <p v-if="!resumable && transferNotice" class="transfer-notice" role="status">{{ transferNotice }}</p>
        <ul v-if="!resumable && transferRows.length" class="transfer-list">
          <li v-for="row in transferRows" :key="row.id">
            <div class="transfer-row">
              <strong :title="row.name">{{ row.name }}</strong>
              <button v-if="row.state === '可下载'" type="button" :aria-label="'下载 ' + row.name" @click="save(row)">下载</button>
            </div>
            <div class="transfer-meta">
              <span>{{ row.direction }} · {{ row.state }} · {{ formatFileSize(row.size) }}</span>
              <span v-if="row.state === '传输中' && row.size">{{ Math.floor(row.bytes / row.size * 100) }}%</span>
            </div>
            <progress v-if="row.state === '传输中' && row.size" :aria-label="row.direction + '进度 ' + row.name" :value="row.bytes" :max="row.size" />
            <p v-if="row.message" class="transfer-notice" role="status">{{ row.message }}</p>
          </li>
        </ul>
      </div>
    </section>
    <section v-if="clipboardOpen" :id="clipboardId + '-panel'" class="clipboard" role="dialog" :aria-labelledby="clipboardId + '-title'" aria-modal="false" @keydown.esc.stop.prevent="closeClipboard">
      <div class="clipboard-heading">
        <h2 :id="clipboardId + '-title'">{{ !clipboard ? '文件中转站' : fileClipboard ? '剪贴板' : '文本剪贴板' }}</h2>
        <span class="clipboard-status" role="status">{{ filePasteProgressLabel || clipboardInfo }}</span>
        <button type="button" aria-label="关闭剪贴板" @click="closeClipboard"><X :size="16" /></button>
      </div>
      <div class="clipboard-body">
        <div v-if="readyLocalFiles" class="clipboard-actions">
          <button type="button" class="primary" :disabled="localFilePastePending || status !== '已连接'" @click="pasteReadyLocalFiles()">
            粘贴已传文件（{{ readyLocalFiles.count }}）
          </button>
          <button type="button" :disabled="localFilePastePending" @click="readyLocalFiles = undefined; setClipboardInfo('已移除待粘贴文件')">移除</button>
        </div>
        <div v-if="fileClipboard && clipboard" class="clipboard-modes">
          <button type="button" :aria-pressed="!stationOpen" @click="stationOpen = false">文本</button>
          <button type="button" :aria-pressed="stationOpen" @click="stationOpen = true">文件中转站</button>
        </div>
        <FileStation v-if="fileClipboard && stationOpen" :target="name" :drop-surface="surface"
          :disabled="localFilePastePending || status !== '已连接'" @paste-file="pasteReadyLocalFiles" />
        <template v-else>
          <textarea v-if="clipboard"
            :id="clipboardId"
            aria-label="剪贴板文本"
            v-model="text"
            maxlength="262144"
            :readonly="keyboardSending"
            placeholder="粘贴文本后发送到远端"
            @focus="release"
          />
          <div v-if="clipboard" class="clipboard-actions">
            <button class="primary" :disabled="keyboardSending || status !== '已连接'" @click="sendText">
              <Send :size="16" />发送到远端
            </button>
            <button v-if="keyboardSending" @click="stopKeyboardInput">停止输入</button>
            <button @click="copyText">复制到本机</button>
          </div>
          <button v-if="clipboard && remoteClipboardTimedOut && targetOs === 'windows' && !keyboardSending"
            type="button" class="clipboard-direct-input" :disabled="!text || status !== '已连接'"
            title="通过键盘输入，换行会按下回车"
            @click="sendKeyboardText(text, 'windows')">直接输入到远端</button>
        </template>
      </div>
    </section>
  </section>
</template>
