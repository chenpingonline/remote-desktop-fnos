<script setup lang="ts">
import { displayScales, displayTransform, fixedResolution, performanceDisplay, loadWallpaper, saveWallpaper, loadRenderMode, saveRenderMode, renderModeOptions, type RenderMode, loadDisplayScale, saveDisplayScale, qualityPresets, loadResolutionMode, saveResolutionMode } from "./display";
import SessionResolution from "./components/SessionResolution.vue";
import MobileKeyboardDock from "./components/MobileKeyboardDock.vue";
import DiskMapping from "./components/DiskMapping.vue";
import FileStation from "./components/FileStation.vue";
import AppSelect from "./components/AppSelect.vue";
import { ref, computed, onMounted, onBeforeUnmount, watch, useId, nextTick } from "vue";
import Guacamole from "./vendor/guacamole.js";
import { bindTouchMouse } from "./touch-mouse";
import { longPressOptions, longPressAction, chooseLongPress } from "./stores/touch";
import { sendClipboard, receiveClipboard, copyTextWithEvent } from "./clipboard";
import { beginFileOffer, clearFileOffer, finishFileOffer, fileClipboardMime, fileOffer } from "./file-clipboard";
import { useRemoteFiles } from "./remote-files";
import { hasFiles, localFiles } from "./local-files";
import { formatFileSize } from "./file-transfer";
import { stationFiles, stationError, uploadToStation } from "./stores/file-station";
import { droppedTransferEntries, useDownloads, type SourceEntry } from "./resumable-transfer";
import { createScreenWindows } from "./rdp-screen-windows";
import type { SessionSettingChanges } from "./stores/app";
import { api, states, reasons, readCopiedSelection } from "./api";
import { Maximize, Unplug, Send, Monitor, SlidersHorizontal, X, Settings, Clipboard, ChevronRight, CircleHelp, Keyboard, Folder, LoaderCircle, Check } from "lucide-vue-next";
const props = defineProps<{
    sessionId: string;
    name: string;
    protocol: string;
    connectionId?: string;
    targetOs?: string;
    clipboard: boolean;
    vncClipboardEncoding?: string;
    fileClipboard?: boolean;
    diskPath?: string;
    diskWrite?: boolean;
    rdpDualScreen?: boolean;
    rdpColorDepth?: string;
    rdpGraphics?: string;
    frameRateLimit?: number;
    vncCompression?: number | null;
    vncQuality?: number | null;
    toolbarTarget?: string;
    toolbarPinned?: boolean;
    active?: boolean;
    renderMode?: RenderMode;
    initialResolutionMode?: string;
    wallpaper?: boolean;
  }>(),
  emit = defineEmits<{ "status-change": [status: string]; close: []; reconnect: [wallpaper?: boolean, settingChanges?: SessionSettingChanges, resolutionMode?: string]; progress: [stage: "connecting" | "waiting" | "ready" | "failed", message?: string] }>();
const textEnabled = ref(props.clipboard);
const initialEncoding = props.vncClipboardEncoding || "UTF-8";
const clipboardEncoding = ref(initialEncoding);
const diskPath = ref(props.diskPath || "");
const diskWrite = ref(!!props.diskWrite);
const diskUnavailable = ref(false);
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
  ...[15, 30, 60, 120].map(fps => ({ value: String(fps), label: `${fps} 帧/秒` })),
  { value: "-1", label: "不限制" },
];
const colorDepthOptions = [
  { value: "", label: "自动" },
  { value: "32", label: "标准" },
  { value: "16", label: "精简" },
];
const graphicsOptions = [
  { value: "", label: "自动（优先 GFX）" },
  { value: "off", label: "兼容模式" },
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
  ...(props.protocol === "rdp" && (diskPath.value !== (props.diskPath || "") || diskWrite.value !== !!props.diskWrite)
    ? { diskPath: diskPath.value, diskWrite: diskWrite.value } : {}),
  ...(props.protocol === "rdp" && filesEnabled.value !== !!props.fileClipboard ? { fileClipboard: filesEnabled.value } : {}),
}));
const connectionSettingsPending = computed(() => Object.keys(settingChanges.value).length > 0);
const clipboardPending = computed(() => ["clipboard", "fileClipboard", "vncClipboardEncoding"]
  .some(key => key in settingChanges.value));
const initialWallpaper = props.wallpaper ?? loadWallpaper();
const wallpaper = ref(initialWallpaper);
const wallpaperPending = computed(() => props.protocol === "rdp" && wallpaper.value !== initialWallpaper);
const initialRenderMode = props.renderMode || loadRenderMode(props.protocol, props.connectionId);
const renderMode = ref<string>(initialRenderMode);
const compatibilityRequired = computed(() => colorDepth.value === "16" || renderMode.value === "clear");
const renderModePending = computed(() => renderMode.value !== initialRenderMode);
function changeRenderMode() { saveRenderMode(props.protocol, renderMode.value, props.connectionId); }
function applySettings(extra?: SessionSettingChanges) {
  // Save all selections together so one reconnect applies the current panel.
  saveRenderMode(props.protocol, renderMode.value, props.connectionId);
  if (props.protocol === "rdp") saveDisplayScale(props.protocol, Number(displayScale.value));
  if (props.protocol === "rdp") saveWallpaper(wallpaper.value);
  const changes = { ...settingChanges.value, ...extra };
  if (resolutionPending.value) saveResolutionMode(props.protocol, targetResolution.value, props.connectionId);
  emit("reconnect", wallpaper.value, Object.keys(changes).length ? changes : undefined, targetResolution.value);
}
const resolutionMode = ref(props.initialResolutionMode ?? loadResolutionMode(props.protocol, props.connectionId));
// Presets are applied together on reconnect. Keep the live viewport unchanged in the meantime.
const showPresets = computed(() => props.protocol === "rdp" && !dualScreen.value);
const presetResolution = ref<string>();
const targetResolution = computed(() => showPresets.value ? presetResolution.value ?? resolutionMode.value : resolutionMode.value);
const resolutionPending = computed(() => targetResolution.value !== resolutionMode.value);
const editingQuality = ref(false);
const activePreset = computed(() => editingQuality.value ? undefined : qualityPresets.find(preset =>
  preset.resolution === targetResolution.value && preset.fps === frameRateLimit.value && preset.renderMode === renderMode.value));
const presetOptions = [
  ...qualityPresets.map(preset => ({
    value: preset.id,
    label: preset.id === "auto" ? "自动 · 推荐" : `${preset.label} · ${preset.format}`,
  })),
  { value: "custom", label: "自定义" },
];
function choosePreset(id: string) {
  const preset = qualityPresets.find(option => option.id === id);
  editingQuality.value = id === "custom";
  if (!preset) return;
  presetResolution.value = preset.resolution;
  frameRateLimit.value = preset.fps;
  renderMode.value = preset.renderMode;
}
function chooseResolution(value: string) {
  presetResolution.value = undefined;
  resolutionMode.value = value;
  changeResolutionMode();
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
  saveResolutionMode(props.protocol, resolutionMode.value, props.connectionId);
  manualResize = fixedResolution(resolutionMode.value);
  queuedSize = undefined;
  clearTimeout(resizeRetry);
  updateViewport();
}
const initialContentScale = loadDisplayScale(props.protocol);
const displayScale = ref(String(initialContentScale));
const scalePending = computed(() => Number(displayScale.value) !== initialContentScale);
const resizeInfo = ref("");
const pendingLabels = computed(() => {
  const presetPending = showPresets.value && activePreset.value && (resolutionPending.value || frameRatePending.value || renderModePending.value);
  return [
    dualScreen.value !== !!props.rdpDualScreen && "屏幕布局",
    presetPending && "画质预设",
    advancedQualityChanged.value && "高级画质",
    !presetPending && frameRatePending.value && "帧率上限",
    clipboardPending.value && "剪贴板",
    "diskPath" in settingChanges.value && "磁盘映射",
    wallpaperPending.value && "桌面壁纸",
    !presetPending && renderModePending.value && "画质模式",
    props.protocol === "rdp" && scalePending.value && "内容大小",
    ((!presetPending && resolutionPending.value) || resizeInfo.value.includes("未确认")) && "分辨率",
  ].filter(Boolean).join("、");
});
const reconnectPending = computed(() => connectionSettingsPending.value || !!pendingLabels.value);
function changeDisplayScale() {
  saveDisplayScale(props.protocol, Number(displayScale.value));
}
const localMac = /Mac|iPhone|iPad/.test(navigator.platform);
// iPad Safari can identify itself as a Mac when requesting desktop sites.
const showMobileKeyboard = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const floatingKeyboard = computed(() => showMobileKeyboard && !!props.toolbarTarget && !props.toolbarPinned);
const pasteStorageKey = `remote-desktop.vnc-paste.${props.connectionId || props.sessionId}`;
function loadPasteModifier() {
  try { const saved=localStorage.getItem(pasteStorageKey);if(saved==='ctrl'||saved==='command')return saved; } catch {}
  // Preserve explicitly configured legacy Mac connections; new auto connections use Ctrl.
  return props.targetOs === 'macos' ? 'command' : 'ctrl';
}
const pasteModifier=ref(loadPasteModifier());
function savePasteModifier(){try{localStorage.setItem(pasteStorageKey,pasteModifier.value)}catch{}}
function remotePasteKey(){return props.protocol==='vnc' && pasteModifier.value==='command' ? 0xffe7 : 0xffe3;}

const longPressId = useId();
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
const settingsTabs = [
  { id: "common", label: "显示" },
  { id: "quality", label: "画质" },
  ...(props.protocol === "rdp" ? [{ id: "disk", label: "磁盘映射" } as const] : []),
  { id: "input", label: "操控" },
] as const;
const settingsTab = ref<typeof settingsTabs[number]["id"]>("common");
const scaleOptions = displayScales.map(value => ({ value: String(value), label: Math.round(value * 100) + "%" }));
const status = ref("连接中");
const measureDisplay = ref(false);
const keyboardPasteHelp = ref(false);
watch([settingsOpen, settingsTab], () => { keyboardPasteHelp.value = false; });
watch(settingsTab, () => { measureDisplay.value = false; });
const displayRate = ref<{ fps: number; download: number; latency?: number }>();
const drawingOps = new Set(["img", "png", "jpeg", "webp", "copy", "cfill", "transfer", "lfill", "video"]);
let sampleId = 0;
let measurements: {
  receive: (opcode: string, args: string[]) => void;
  flush: () => void;
} | undefined;
function toggleDisplayMeasurements(event: Event) {
  const details = event.currentTarget as HTMLDetailsElement;
  measureDisplay.value = details.open;
  if (details.open) nextTick(() => details.scrollIntoView({ block: "nearest" }));
}
watch([settingsOpen, measureDisplay, status], ([open, measure, state], _previous, onCleanup) => {
  displayRate.value = undefined;
  if (!open || !measure || state !== "已连接") return;
  let previous = performance.now();
  let bytes = 0, frames = 0, repaint = 0;
  let dirty = false;
  let latency: number | undefined;
  let pending: { id: string; sent: number } | undefined;
  const encoder = new TextEncoder();
  function probe() {
    if (pending && performance.now() - pending.sent < 5000) return;
    pending = { id: String(++sampleId), sent: performance.now() };
    tunnel.sendMessage("latency", pending.id);
  }
  const meter = {
    receive(opcode: string, args: string[]) {
      if (opcode === "latency") {
        if (pending && args[0] === pending.id) {
          latency = Math.round(performance.now() - pending.sent);
          pending = undefined;
        }
        return;
      }
      // Count the Guacamole payload without WebSocket framing. Image blobs are ASCII.
      bytes += opcode.length + String(opcode.length).length + 2;
      for (const arg of args) {
        const ascii = opcode === "blob" || /^[\x00-\x7f]*$/.test(arg);
        bytes += ascii ? arg.length : encoder.encode(arg).length;
        bytes += String(ascii ? arg.length : Array.from(arg).length).length + 2;
      }
      if (drawingOps.has(opcode)) dirty = true;
    },
    flush() {
      if (!dirty) return;
      dirty = false;
      // Count completed draws once per browser repaint, ignoring empty syncs.
      client.getDisplay().flush(() => {
        if (measurements !== meter || repaint) return;
        repaint = requestAnimationFrame(() => { frames++; repaint = 0; });
      });
    },
  };
  measurements = meter;
  probe();
  const interval = setInterval(() => {
    const now = performance.now();
    const seconds = (now - previous) / 1000;
    displayRate.value = { fps: Math.round(frames / seconds), download: bytes * 8 / seconds / 1000000, latency };
    previous = now;
    bytes = frames = 0;
    latency = undefined;
    probe();
  }, 1000);
  onCleanup(() => {
    measurements = undefined;
    cancelAnimationFrame(repaint);
    clearInterval(interval);
  });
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
const displayId = useId();
const clipboardId = useId();
const transferTabs = [
  { id: "upload", label: "上传文件" },
  { id: "download", label: "下载文件" },
] as const;
type TransferTab = typeof transferTabs[number]["id"];
const transferTab = ref<TransferTab>("upload");
function navigatePanelTabs(event: KeyboardEvent) {
  const tabs = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.findIndex(tab => tab.getAttribute("aria-selected") === "true");
  const last = tabs.length - 1;
  const positions = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last };
  if (!Object.hasOwn(positions, event.key)) return;
  event.preventDefault();
  const next = positions[event.key as keyof typeof positions];
  tabs[next].click();
  tabs[next].focus();
}
const clipboardButton = ref<HTMLButtonElement>();
const transferOpen = ref(false);
const transferButton = ref<HTMLButtonElement>();
const transferHeading = ref<HTMLElement>();
const downloads = useDownloads(() => props.connectionId);
const { received: stagedDownloads, notice: stagedNotice, canSaveFolder, folderSaving, folderProgress } = downloads;
watch(transferOpen, open => {
  if (open && props.fileClipboard) void downloads.refresh();
});
const transferId = useId();
function openTransfer(tab?: TransferTab) {
  transferTab.value = tab ?? (readyLocalFiles.value || fileWarning.value ? "upload"
    : readyDownloads.value || copyNotice.value ? "download" : transferTab.value);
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
function allowFileDrop(event: DragEvent, onDesktop = false) {
  if (props.protocol !== "rdp" || !event.dataTransfer || !hasFiles(event.dataTransfer)) return;
  event.preventDefault();
  const enabled = (onDesktop || transferTab.value === "upload")
    && props.fileClipboard;
  event.dataTransfer.dropEffect = enabled && connected ? "copy" : "none";
}

const remoteFiles = useRemoteFiles(() => props.sessionId,
  (command, fail) => sendClipboard(client.createClipboardStream(fileClipboardMime), command, fail));
const { files: copiedFiles, busy: readingFile, progress: readProgress, notice: copyNotice } = remoteFiles;
const unstagedFiles = computed(() => copiedFiles.value.filter(file =>
  !file.staged || !stagedDownloads.value.some(item => item.id === file.staged)));
const readyDownloads = computed(() => unstagedFiles.value.length);
async function stageCopied(index: number) {
  const item = await remoteFiles.download(index);
  if (!item || closed) return;
  void downloads.refresh();
  return item;
}
async function downloadCopied(index: number) {
  const item = await stageCopied(index);
  if (!item) return;
  const link = document.createElement("a");
  link.href = downloads.downloadURL(item);
  link.download = item.path;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function sessionVisible() { return props.active !== false; }
async function dropFiles(event: DragEvent, onDesktop = false) {
  const data = event.dataTransfer;
  if (props.protocol !== "rdp" || !data || !hasFiles(data)) return;
  event.preventDefault();
  if (!connected || closed || props.active === false || (!onDesktop && transferTab.value !== "upload")) return;
  const { files, entries, hasDirectory } = localFiles(data);
  if (!props.fileClipboard) { openTransfer("upload"); return; }
  try {
    const batch = hasDirectory ? await droppedTransferEntries(entries) : files;
    if (closed || !connected || !sessionVisible()) return;
    if (!batch.length) { setFileInfo("浏览器未提供文件内容，请使用上传文件", true); return; }
    if (onDesktop) {
      clipboardOpen.value = transferOpen.value = false;
      closeTools();
      canvas.value?.focus({ preventScroll: true });
      release();
      void pasteLocalFiles(batch);
    } else {
      setFileInfo("");
      openTransfer("upload");
      void uploadToStation(batch);
    }
  } catch (error) { stationError.value = (error as Error).message; openTransfer("upload"); }
}
function toggleSettings() { showTools(); settingsOpen.value = !settingsOpen.value; if (settingsOpen.value) clipboardOpen.value = transferOpen.value = false; }
function toggleClipboard() {
  if (clipboardOpen.value) { closeClipboard(); return; }
  settingsOpen.value = transferOpen.value = false;
  clipboardOpen.value = true;
  nextTick(() => panel.value?.querySelector<HTMLElement>(".clipboard textarea")?.focus());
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
  error = ref(""),
  text = ref(""),
  zoom = ref("fit"),
  clipboardOpen = ref(false),
  initialClipboardInfo = "已启用文字双向同步";
const autoResolution = computed(() => props.protocol === "rdp" && !props.rdpDualScreen && targetResolution.value === "auto");
const zoomOptions = computed(() => [
  { value: "fit", label: "适应窗口（保持比例）" },
  ...(autoResolution.value ? [] : [
    { value: "fill", label: "铺满窗口（拉伸）" },
    { value: "1", label: "像素原始尺寸" },
  ]),
  { value: "1.25", label: "放大 125%" },
  { value: "1.5", label: "放大 150%" },
  { value: "2", label: "放大 200%" },
  { value: "0.75", label: "缩小 75%" },
  { value: "0.5", label: "缩小 50%" },
]);
watch(zoomOptions, (options) => {
  if (!options.some(option => option.value === zoom.value)) {
    zoom.value = "fit";
    nextTick(fit);
  }
});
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
function toggleMobileKeyboard() {
  const field = mobileKeyboardInput.value;
  if (!field || status.value !== "已连接" || props.active === false) return;
  if (mobileKeyboardFocused.value) return returnToCanvas();
  settingsOpen.value = false;
  clipboardOpen.value = transferOpen.value = false;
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
let closingMobileKeyboard = false;
function returnToCanvas() {
  // Restoring focus is local. Safari can block dismissal on a clipboard permission prompt.
  closingMobileKeyboard = true;
  try {
    mobileKeyboardInput.value?.blur();
    if (props.active !== false) canvas.value?.focus({ preventScroll: true });
  } finally {
    closingMobileKeyboard = false;
  }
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
  lastToolbarPinned = props.toolbarPinned,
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
// An embedded session's own visual viewport can stay fixed when the OS keyboard closes.
const keyboardVisualViewport = window.frameElement?.ownerDocument.defaultView?.visualViewport ?? window.visualViewport;
function visibleHeight() {
  return keyboardVisualViewport?.height ?? window.innerHeight;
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
  // Guacamole defers display updates within 500 ms. Keep manual selections spaced out.
  const interval = resolutionMode.value === "auto" ? 550 : 1000;
  const remaining = interval - (Date.now() - resizeSentAt);
  if (remaining > 0) {
    resizeRetry = setTimeout(requestRemoteSize, remaining);
    return;
  }
  queuedSize = undefined;
  requestedSize = size;
  resizeSentAt = Date.now();
  resizeInfo.value = "正在调整分辨率";
  client.sendSize(size.width, size.height);
  resizeRetry = setTimeout(requestRemoteSize, 500);
}
function queueViewportSize() {
  if (closed || !connected) return;
  const size = viewportSize();
  if (!size) return;
  queuedSize = performanceDisplay(size.width, size.height, initialContentScale, resolutionMode.value, initialRenderMode);
  requestRemoteSize();
}
function updateViewport() {
  cancelKeyboardRestore();
  nextTick(updateSettingsBounds);
  if (panel.value?.clientWidth && panel.value.clientHeight) panelSize.value = { width: panel.value.clientWidth, height: panel.value.clientHeight };
  fit();
  const pinChanged = lastToolbarPinned !== props.toolbarPinned;
  lastToolbarPinned = props.toolbarPinned;
  clearTimeout(resizeTimer);
  if (closed || !connected || props.protocol !== "rdp" || props.rdpDualScreen) {
    clearTimeout(resizeRetry);
    return;
  }
  // ResizeObserver sees the finished layout on pin/unpin. Only window drags need settling.
  const auto = resolutionMode.value === "auto";
  if (auto) queuedSize = undefined;
  if (auto && pinChanged) queueViewportSize();
  else resizeTimer = setTimeout(queueViewportSize, auto && firstFrame ? 200 : 600);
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
const readyLocalFiles = ref<{ token: string; count: number }>();
watch(stationFiles, items => {
  if (readyLocalFiles.value && !items.some(item => item.token === readyLocalFiles.value?.token))
    readyLocalFiles.value = undefined;
});
const filePasteProgress = ref<number | "preparing" | "sent">();
const filePasteProgressLabel = computed(() => {
  const progress = filePasteProgress.value;
  if (typeof progress === "number") return "正在传输文件 " + progress + "%";
  if (progress === "preparing") return "正在准备粘贴";
  if (progress === "sent") return "已向 Windows 发送文件粘贴";
  return "";
});
const fileFeedback = ref("");
const fileWarning = ref("");
function setFileInfo(message: string, attention = false) {
  fileFeedback.value = message;
  fileWarning.value = attention ? message : "";
}
watch(stationError, (message, previous) => {
  if (!message && previous && fileWarning.value === previous) setFileInfo("");
});
const transferToolbarInfo = computed(() => filePasteProgressLabel.value || fileWarning.value || (readyLocalFiles.value
  ? readyLocalFiles.value.count + " 个文件已传完，待粘贴"
  : readyDownloads.value ? readyDownloads.value + " 个文件可下载" : fileFeedback.value));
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
  remoteFiles.reset();
  setFileInfo("");
  showFilePasteProgress();
  ++localFileConnection;
  readyLocalFiles.value = undefined;
  clearFileOffer(props.sessionId);
  installWait?.finish(false);
}
function fileMessage(message: string) {
  if (closed || !connected) return;
  if (message === "pending") {
    remoteFiles.reset();
    if (!document.hasFocus() || (props.active === false && Date.now() - copyGestureAt > 3000)) return;
    invalidateLocalFileDestination();
    beginFileOffer(props.sessionId);
    ++clipboardRevision;
    lastRemoteText = undefined;
    setFileInfo("正在读取文件列表");
  } else if (message.startsWith("offer:")) {
    const read = remoteFiles.announce(message);
    if (!read) {
      clearFileOffer(props.sessionId);
      remoteFiles.reset("无法读取文件列表，请重新复制。");
      return;
    }
    finishFileOffer(props.sessionId, read);
    setFileInfo("可在文件传输面板下载，或切换到其他桌面粘贴");
  } else if (message === "failed" || message === "clear") {
    clearFileOffer(props.sessionId);
    const error = readingFile.value !== undefined ? "传输中断，请重新复制文件。"
      : message === "failed" ? "请检查文件路径和大小，每批最多 512 项、合计 2 GiB。" : "";
    remoteFiles.reset(error);
    setFileInfo(error, !!error);
  } else if (message === "rejected" || message === "installed:" + installWait?.token) {
    installWait?.finish(message !== "rejected");
  } else remoteFiles.receive(message);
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
  setFileInfo("已向 Windows 发送文件粘贴");
  showFilePasteProgress("sent");
  return true;
}

async function pasteLocalFiles(files: File[] | SourceEntry[]) {
  if (pastePending) {
    setFileInfo("正在处理上一批待粘贴文件", true);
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
    const count = new Set(files.map(file => ("path" in file ? file.path : file.webkitRelativePath || file.name).split("/")[0])).size;
    setFileInfo("正在传输 " + count + " 项");
    const token = await uploadToStation(files, value => {
      if (sessionActive()) showFilePasteProgress(value);
    });
    if (!sessionActive()) return;
    if (!token) {
      setFileInfo(stationError.value || "上传失败，请重试", true);
      return;
    }
    readyLocalFiles.value = { token, count };
    if (await sendUploadedFiles(token, targetActive)) readyLocalFiles.value = undefined;
    else if (sessionActive()) setFileInfo("文件已传完，请选好位置后粘贴");
  } catch (error) {
    if (sessionActive()) setFileInfo((error as Error).message || "文件粘贴失败", true);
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
  clipboardOpen.value = transferOpen.value = false;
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
      if (readyLocalFiles.value?.token === token) readyLocalFiles.value = undefined;
    } else if (connected && !closed) {
      setFileInfo("文件仍待粘贴，请选好位置后重试", true);
    }
  } catch (error) {
    if (targetActive()) {
      setFileInfo((error as Error).message || "文件粘贴失败", true);
      if (stationToken) openTransfer("upload");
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
    setFileInfo("正在等待源会话的文件");
    const read = await offer.ready;
    if (!read) {
      if (offer.detecting && !fileOffer() && generation === pasteGeneration && canvasActive()) {
        if (props.clipboard) await pasteWithControl();
        else special([remotePasteKey(), 0x76]);
      } else setFileInfo("源文件已失效，请重新复制", true);
      return;
    }
    if (fileOffer() !== offer || generation !== pasteGeneration || !canvasActive()) return;
    lastRemoteText = undefined;
    if (offer.source !== props.sessionId) {
      setFileInfo("正在准备远端粘贴");
      const source = await read();
      const targetActive = () => fileOffer() === offer && generation === pasteGeneration && canvasActive();
      if (!targetActive()) return;
      if (!source) {
        setFileInfo("暂时无法读取源文件，请稍后重试或重新复制", true);
        return;
      }
      const token = await uploadToStation(source);
      if (!targetActive()) return;
      if (!token) {
        setFileInfo(stationError.value || "无法暂存源文件，请重试", true);
        return;
      }
      await sendUploadedFiles(token, targetActive);
      return;
    }
    if (fileOffer() === offer && generation === pasteGeneration && canvasActive()) {
      release();
      special([remotePasteKey(), 0x76]);
      setFileInfo("已在目标窗口执行文件粘贴");
    }
  } catch (error) {
    if (generation === pasteGeneration) setFileInfo((error as Error).message || "文件粘贴失败", true);
  } finally {
    if (filePasteProgress.value === "preparing") showFilePasteProgress();
    pastePending = false;
  }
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
  if (closingMobileKeyboard) return;
  // Regaining focus must not overwrite a remote file selection with local text.
  if (copiedFiles.value.length) return;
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
    setFileInfo("浏览器未提供文件内容，请拖拽或使用上传文件", true);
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
      setFileInfo("请在会话设置中开启文件剪贴板并重连", true);
      return;
    }
    const { files, entries, hasDirectory } = localFiles(data);
    if (hasDirectory) {
      void droppedTransferEntries(entries).then(batch => {
        if (canvasActive() && !closed) return pasteLocalFiles(batch);
      }).catch(error => setFileInfo(error.message, true));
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
  transferOpen.value = false;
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
  keyboardVisualViewport?.addEventListener("resize", trackKeyboardViewport);
  document.addEventListener("fullscreenchange", updateViewport);
  try {
    const t = await api("/sessions/" + props.sessionId + "/ticket", "POST", {});
    if (closed) return;

    tunnel = new Guacamole.WebSocketTunnel(t.webSocketPath);
    client = new Guacamole.Client(tunnel);
    const receiveInstruction = tunnel.oninstruction;
    tunnel.oninstruction = (opcode: string, args: string[]) => {
      measurements?.receive(opcode, args);
      if (opcode === "latency") return;
      if (opcode === "disk-unavailable") { diskUnavailable.value = true; return; }

      receiveInstruction?.call(tunnel, opcode, args);
    };
    tunnel.onstatechange = (state: number) => {
      if (closed) return;
      if (state === 0) emit('progress', 'connecting');
      if (state === 1) emit('progress', 'waiting');
      if (state === 2) {
        status.value = firstFrame ? '已中断' : '连接失败';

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
      measurements?.flush();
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
    }, () => longPressAction.value);
    observer = new ResizeObserver(updateViewport);
    observer.observe(canvas.value!);
    const query = new URLSearchParams({ ticket: t.ticket });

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

  screenWindows.close();
  downloads.dispose();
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
  keyboardVisualViewport?.removeEventListener("resize", trackKeyboardViewport);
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
          <button v-if="clipboard" ref="clipboardButton" type="button" aria-label="剪贴板"
            :class="{ 'session-settings-active': clipboardOpen }" :title="'剪贴板 · ' + clipboardInfo"
            :aria-description="clipboardInfo" :aria-expanded="clipboardOpen" :aria-controls="clipboardId + '-panel'" @click="toggleClipboard">
            <span class="clipboard-indicator" aria-hidden="true">
              <Clipboard :size="16"/>
              <span v-if="clipboardAttention || remoteClipboardTimedOut" class="clipboard-attention"/>
            </span>
            <span v-if="!toolbarTarget" class="secondary-label">剪贴板</span>
          </button>
          <AppSelect v-if="dualScreenReady" v-model="screenView" :options="screenViewOptions" aria-label="切换远程屏幕" class="desktop-screen-select" />
          <button v-if="protocol === 'rdp'" ref="transferButton" type="button"
            :class="{ 'session-settings-active': transferOpen }"
            :aria-controls="transferId" :aria-expanded="transferOpen" aria-label="文件传输" :title="transferToolbarInfo ? '文件传输 · ' + transferToolbarInfo : '文件传输'"
            :aria-description="transferToolbarInfo || undefined"
            @click="transferOpen ? closeTransfer() : openTransfer()">
            <span class="clipboard-indicator" aria-hidden="true">
              <span v-if="typeof filePasteProgress === 'number'" class="clipboard-percent">{{ filePasteProgress }}%</span>
              <LoaderCircle v-else-if="filePasteProgress === 'preparing'" :size="16" class="clipboard-placing" />
              <Check v-else-if="filePasteProgress === 'sent'" :size="16" class="clipboard-sent" />
              <Folder v-else :size="16">
                <path d="M12 16.5v-7m-3.5 3.5L12 9.5l3.5 3.5" class="transfer-arrow"
                  :class="{ 'is-ready': readyLocalFiles || readyDownloads, 'has-warning': fileWarning }"/>
              </Folder>
            </span>
            <span v-if="!toolbarTarget">文件传输</span>
          </button>
          <button v-if="showMobileKeyboard && !floatingKeyboard" type="button" class="mobile-keyboard-button" :class="{ 'session-settings-active': mobileKeyboardFocused }"
            :disabled="status !== '已连接'" aria-label="键盘" :aria-pressed="mobileKeyboardFocused"
            :title="mobileKeyboardFocused ? '收起本机键盘' : '打开本机键盘'" @pointerdown.prevent @click="toggleMobileKeyboard">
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
        <div class="session-settings-heading">
          <h2><Settings :size="16" aria-hidden="true"/>会话设置</h2>
          <button aria-label="关闭会话设置" @click="closeSettings"><X :size="16"/></button>
        </div>
        <div class="settings-tabs" role="tablist" aria-label="会话设置分类" @keydown="navigatePanelTabs">
          <button v-for="tab in settingsTabs" :key="tab.id" type="button" role="tab"
            :id="displayId + '-' + tab.id" :aria-controls="displayId + '-body'"
            :aria-selected="settingsTab === tab.id" :tabindex="settingsTab === tab.id ? 0 : -1"
            @click="settingsTab = tab.id">{{ tab.label }}</button>
        </div>
        <div class="session-settings-body" :key="settingsTab" role="tabpanel"
          :id="displayId + '-body'" :aria-labelledby="displayId + '-' + settingsTab">
          <template v-if="settingsTab === 'common'">
            <section class="session-settings-group">
              <div class="session-group-heading">
                <h3>显示</h3>
                <output aria-label="实际分辨率">{{ remoteResolution.width && remoteResolution.height ? `${remoteResolution.width} × ${remoteResolution.height}` : '等待远端返回' }}{{ resizeInfo ? ` · ${resizeInfo}` : '' }}{{ rdpDualScreen && status === '已连接' && !dualScreenReady ? ' · 远端未应用双屏尺寸' : '' }}</output>
              </div>
              <div class="session-card">
                <label class="session-row">画面适配<AppSelect v-model="zoom" @change="updateViewport" aria-label="画面缩放" :options="zoomOptions"/></label>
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
                <SessionResolution v-if="protocol === 'rdp' && !rdpDualScreen" :value="targetResolution" @change="chooseResolution"/>
                <div v-if="protocol === 'rdp' && !rdpDualScreen" class="session-row session-content-size">
                  <span :id="contentLabelId">内容大小</span>
                  <fieldset title="重连后应用内容大小">
                    <div class="content-size-options" role="radiogroup" :aria-labelledby="contentLabelId" @keydown="contentSizeKey">
                      <button v-for="preset in [{ value: 0.75, label: '小' }, { value: 1, label: '标准' }, { value: 1.5, label: '大' }]" :key="preset.value" role="radio" :aria-checked="Number(displayScale) === preset.value" @click="chooseContentSize(preset.value)">{{ preset.label }}</button>
                    </div>
                    <AppSelect v-model="displayScale" @change="changeDisplayScale" aria-label="显示缩放" :options="scaleOptions"/>
                  </fieldset>
                </div>
              </div>
            </section>
            <section class="session-settings-group">
              <h3>剪贴板</h3>
              <div class="session-card">
                <div class="session-switches">
                  <div class="session-switch-option">
                    <span :id="clipboardId + '-text-label'">文本剪贴板</span>
                    <input :aria-labelledby="clipboardId + '-text-label'" class="session-wallpaper-switch" type="checkbox" role="switch" v-model="textEnabled" />
                  </div>
                  <div v-if="protocol === 'rdp'" class="session-switch-option">
                    <span :id="clipboardId + '-files-label'">文件剪贴板</span>
                    <input :aria-labelledby="clipboardId + '-files-label'" class="session-wallpaper-switch" type="checkbox" role="switch" v-model="filesEnabled" />
                  </div>
                </div>
                <label v-if="protocol === 'vnc' && textEnabled" class="session-row"><span class="font-semibold text-ink">文本编码</span><AppSelect
                  v-model="clipboardEncoding" aria-label="剪贴板文本编码"
                  :options="[{ value: 'UTF-8', label: 'UTF-8' }, { value: 'ISO8859-1', label: 'Latin-1（旧服务器）' }]"
                /></label>
              </div>
            </section>
          </template>
          <DiskMapping v-else-if="settingsTab === 'disk'" v-model:path="diskPath" v-model:writable="diskWrite" :unavailable="diskUnavailable"/>
          <template v-else-if="settingsTab === 'quality'">
            <section class="session-settings-group">
              <h3>画质与性能</h3>
              <div class="session-card">
                <label v-if="showPresets" class="session-row">画质预设<AppSelect aria-label="画质预设"
                  :model-value="activePreset?.id ?? 'custom'" :options="presetOptions" @change="choosePreset"/></label>
                <SessionResolution v-if="showPresets" :key="activePreset?.id" :value="targetResolution" staged @change="presetResolution = $event"/>
                <label class="session-row">画质模式<AppSelect v-model="renderMode" @change="!showPresets && changeRenderMode()" aria-label="画质模式" :options="renderModeOptions"/></label>
                <p v-if="renderMode === 'smooth' && showPresets && targetResolution === 'auto'" class="session-settings-hint">流畅优先时，自动分辨率最高为 1920 × 1080。</p>
                <label class="session-row">帧率上限<AppSelect v-model="frameRateLimit" aria-label="帧率上限" :options="frameRateOptions"/></label>
                <div v-if="protocol === 'rdp'" class="session-switches">
                  <div class="session-switch-option">
                    <span :id="displayId + '-wallpaper-label'">桌面壁纸</span>
                    <input :aria-labelledby="displayId + '-wallpaper-label'" class="session-wallpaper-switch" type="checkbox" role="switch" v-model="wallpaper" @change="saveWallpaper(wallpaper)" />
                  </div>
                </div>
              </div>
            </section>
            <section class="session-settings-group">
              <h3>高级画质</h3>
              <div class="session-card" :class="{ 'rdp-graphics-options': protocol === 'rdp' }">
                <template v-if="protocol === 'rdp'">
                  <label class="session-row">色彩质量<AppSelect v-model="colorDepth" aria-label="色彩质量" :options="colorDepthOptions"/></label>
                  <label class="session-row">画面传输方式<AppSelect aria-label="画面传输方式"
                    :model-value="compatibilityRequired ? 'off' : rdpGraphics" @update:model-value="rdpGraphics = $event"
                    :disabled="compatibilityRequired" :options="graphicsOptions"/></label>
                </template>
                <template v-else>
                  <label v-if="renderMode !== 'clear'" class="session-row">JPEG 画质<AppSelect v-model="vncQuality" aria-label="JPEG 画质" :options="vncQualityOptions"/></label>
                  <label class="session-row">压缩级别<AppSelect v-model="vncCompression" aria-label="VNC 压缩级别" :options="vncQualityOptions"/></label>
                </template>
              </div>
            </section>
            <details class="session-card session-stats" @toggle="toggleDisplayMeasurements">
              <summary><ChevronRight :size="14" aria-hidden="true"/>传输统计</summary>
              <dl class="display-rate" v-if="measureDisplay">
                <dt>接收流量</dt><dd>{{ displayRate ? displayRate.download.toFixed(2) + ' Mbps' : '—' }}</dd>
                <dt>浏览器绘制帧率</dt><dd>{{ displayRate ? displayRate.fps + ' 帧/秒' : '—' }}</dd>
                <dt>到 NAS 往返延迟</dt><dd>{{ displayRate?.latency != null ? displayRate.latency + ' ms' : '—' }}</dd>
              </dl>
            </details>
          </template>
          <template v-else>
            <section class="session-settings-group">
              <h3>指针与输入</h3>
              <div class="session-card session-input-card">
                <div class="session-row">
                  <span :id="longPressId">单指长按</span>
                  <div class="long-press-options" role="radiogroup" :aria-labelledby="longPressId">
                    <label v-for="option in longPressOptions" :key="option.value">
                      <input type="radio" :name="longPressId" :value="option.value"
                        :checked="longPressAction === option.value" @change="chooseLongPress(option.value)" />
                      <span>{{ option.label }}</span>
                    </label>
                  </div>
                </div>
                <label class="session-row">按键映射<AppSelect v-model="modifierMode" @change="changeModifierMode" aria-label="键盘映射" :options="[
                  { value: 'native', label: '沿用本机设置' }, { value: 'mac', label: 'Command / Win 作为 Ctrl' },
                  { value: 'swap', label: '交换 Ctrl 与 Command / Win' },
                ]"/></label>
                <label v-if="protocol==='vnc'" class="session-row">粘贴按键<AppSelect v-model="pasteModifier" @change="savePasteModifier" aria-label="远端粘贴快捷键" :options="[{value:'ctrl',label:'Ctrl+V · Windows / Linux'},{value:'command',label:'Command+V · macOS'}]"/></label>
                <div v-if="protocol === 'rdp' && clipboard" class="session-switch-option">
                  <span :id="clipboardId + '-keyboard-label'">使用键盘粘贴</span>
                  <input :aria-labelledby="clipboardId + '-keyboard-label'" v-model="keyboardPaste" class="session-wallpaper-switch" type="checkbox" role="switch" />
                  <button type="button" class="session-clipboard-help" aria-label="键盘粘贴说明"
                    :aria-expanded="keyboardPasteHelp" :aria-controls="clipboardId + '-help'" @click="keyboardPasteHelp = !keyboardPasteHelp">
                    <CircleHelp :size="15" aria-hidden="true" />
                  </button>
                </div>
                <p v-show="keyboardPasteHelp" :id="clipboardId + '-help'" class="session-settings-hint">
                  仅适用于 Linux 的 GTK 应用，换行会触发回车。Windows 请使用文本剪贴板，以免中文变成乱码。
                </p>
              </div>
            </section>
            <section class="session-settings-group">
              <h3>发送特殊按键</h3>
              <div class="session-card session-key-actions">
                <button :disabled="status !== '已连接'" @click="special([0xffe3, 0xffe9, 0xffff])">Ctrl+Alt+Del</button>
                <button :disabled="status !== '已连接'" @click="special([protocol === 'rdp' ? 0xffeb : 0xffe7])">{{ protocol === 'rdp' ? 'Win' : 'Win / Cmd' }}</button>
                <button :disabled="status !== '已连接'" @click="special([0xffe9])">{{ protocol === 'rdp' ? 'Alt' : 'Option' }}</button>
              </div>
            </section>
          </template>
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
    <MobileKeyboardDock v-if="floatingKeyboard && active && status === '已连接'"
      :open="mobileKeyboardFocused" @toggle="toggleMobileKeyboard" />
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
        <div class="transfer-tabs" role="tablist" aria-label="文件操作" @keydown="navigatePanelTabs">
          <button v-for="tab in transferTabs" :key="tab.id" type="button" role="tab"
            :id="transferId + '-' + tab.id" :aria-controls="transferId + '-body'"
            :aria-selected="transferTab === tab.id" :tabindex="transferTab === tab.id ? 0 : -1"
            @click="transferTab = tab.id">
            {{ tab.label }}<span v-if="tab.id === 'download' && readyDownloads" class="transfer-count" aria-hidden="true">{{ readyDownloads }}</span>
          </button>
        </div>
        <button type="button" aria-label="关闭传输面板" @click="closeTransfer"><X :size="16" /></button>
      </div>
      <div :id="transferId + '-body'" class="clipboard-body file-transfer-body" role="tabpanel"
        :aria-labelledby="transferId + '-' + transferTab" :key="transferTab">
        <template v-if="transferTab === 'upload'">
          <div v-if="readyLocalFiles" class="clipboard-actions">
            <button type="button" class="primary" :disabled="localFilePastePending || status !== '已连接'" @click="pasteReadyLocalFiles()">
              粘贴已传文件（{{ readyLocalFiles.count }}）
            </button>
          </div>
          <FileStation v-if="fileClipboard" :target="name" :drop-surface="surface"
            :disabled="localFilePastePending || status !== '已连接'" @paste-file="pasteReadyLocalFiles" />
          <div v-else class="clipboard-actions">
            <button type="button" :disabled="status !== '已连接'" @click="applySettings({ fileClipboard: true })">开启文件剪贴板并重连</button>
          </div>
        </template>
        <template v-else>
          <ul v-if="unstagedFiles.length" class="transfer-list copied-files" aria-label="远程电脑已复制的文件">
            <li v-for="file in unstagedFiles" :key="file.index">
              <div class="transfer-row">
                <div class="copied-info">
                  <strong :title="file.name">{{ file.name }}</strong>
                  <span class="transfer-meta">{{ formatFileSize(file.size) }}</span>
                </div>
                <button v-if="file.directory && canSaveFolder" type="button" :disabled="!!folderSaving || readingFile !== undefined"
                  :aria-label="'保存文件夹 ' + file.name" @click="downloads.saveFolder(() => stageCopied(file.index))">保存文件夹</button>
                <button type="button" class="copy-download" :disabled="!!folderSaving || readingFile !== undefined"
                  :aria-label="'下载到本机 ' + file.name" @click="downloadCopied(file.index)">
                  {{ readingFile === file.index ? (readProgress ? '接收中 ' + readProgress + '%' : '正在接收…') : file.directory ? '下载 ZIP' : '下载到本机' }}
                </button>
              </div>
            </li>
          </ul>
          <p v-else-if="fileClipboard && !stagedDownloads.length && !copyNotice" class="transfer-notice" role="status">在远程电脑上复制文件或文件夹，即可在这里下载。</p>
          <div v-else-if="!fileClipboard" class="clipboard-actions">
            <button type="button" :disabled="status !== '已连接'" @click="applySettings({ fileClipboard: true })">开启文件剪贴板并重连</button>
          </div>
          <p v-if="copyNotice" class="transfer-notice" role="status">{{ copyNotice }}</p>
          <ul v-if="stagedDownloads.length" class="transfer-list" aria-label="可续传的下载">
            <li v-for="item in stagedDownloads" :key="item.id">
              <div class="transfer-row">
                <strong :title="item.path">{{ item.path }}</strong>
                <button v-if="item.folder && canSaveFolder" :disabled="!!folderSaving" @click="downloads.saveFolder(item)">
                  {{ folderSaving === item.id ? '已处理 ' + folderProgress + ' 项' : '保存文件夹' }}
                </button>
                <a :href="downloads.downloadURL(item)" :download="item.path" :aria-label="'下载 ' + item.path">下载</a>
                <button type="button" :aria-label="'清除暂存 ' + item.path" @click="downloads.forget(item)">清除</button>
              </div>
              <div class="transfer-meta">{{ formatFileSize(item.size) }} · 保留 24 小时</div>
            </li>
          </ul>
          <details v-if="fileClipboard">
            <summary>下载说明</summary>
            <p>在远程电脑上复制文件或文件夹，每批最多 512 项、合计 2 GiB。文件夹可下载为 ZIP。下载中断后可在浏览器下载列表中继续。</p>
          </details>
        </template>
        <p v-if="fileWarning && transferTab === 'upload' && fileWarning !== stationError" class="transfer-notice" role="status">{{ fileWarning }}</p>
        <p v-if="transferTab === 'download' && stagedNotice" class="transfer-notice" role="status">{{ stagedNotice }}</p>
      </div>
    </section>
    <section v-if="clipboardOpen" :id="clipboardId + '-panel'" class="clipboard" role="dialog" :aria-labelledby="clipboardId + '-title'" aria-modal="false" @keydown.esc.stop.prevent="closeClipboard">
      <div class="clipboard-heading">
        <h2 :id="clipboardId + '-title'">文本剪贴板</h2>
        <span class="clipboard-status" role="status">{{ clipboardInfo }}</span>
        <button type="button" aria-label="关闭剪贴板" @click="closeClipboard"><X :size="16" /></button>
      </div>
      <div class="clipboard-body">
        <textarea
          :id="clipboardId"
          aria-label="剪贴板文本"
          v-model="text"
          maxlength="262144"
          :readonly="keyboardSending"
          placeholder="粘贴文本后发送到远端"
          @focus="release"
        />
        <div class="clipboard-actions">
          <button class="primary" :disabled="keyboardSending || status !== '已连接'" @click="sendText">
            <Send :size="16" />发送到远端
          </button>
          <button v-if="keyboardSending" @click="stopKeyboardInput">停止输入</button>
          <button @click="copyText">复制到本机</button>
        </div>
        <button v-if="remoteClipboardTimedOut && targetOs === 'windows' && !keyboardSending"
          type="button" class="clipboard-direct-input" :disabled="!text || status !== '已连接'"
          title="通过键盘输入，换行会按下回车"
          @click="sendKeyboardText(text, 'windows')">直接输入到远端</button>
      </div>
    </section>
  </section>
</template>
