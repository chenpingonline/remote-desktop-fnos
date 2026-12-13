<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { CloudUpload, File, GripVertical, RefreshCw, Settings2, Trash2, X } from "lucide-vue-next";
import StationSettings from "./StationSettings.vue";
import { hasFiles, localFiles } from "../local-files";
import { formatFileSize } from "../file-transfer";
import { stationSettings, stationSize, stationFiles, stationProgress, stationLoading, stationError, refreshStation,
  uploadToStation, removeFromStation } from "../stores/file-station";

const props = defineProps<{ target?: string; disabled?: boolean; dropSurface?: HTMLElement }>();
const emit = defineEmits<{ pasteFile: [token: string, point?: { x: number; y: number }] }>();
const editing = ref(false);
const settingsButton = ref<HTMLButtonElement>();
function closeSettings() {
  editing.value = false;
  nextTick(() => settingsButton.value?.focus({ preventScroll: true }));
}
const picker = ref<HTMLInputElement>();
const confirming = ref("");
onMounted(refreshStation);

// Keep the station capability inside the app. Only the pointer travels
// across the remote surface, never a token on the OS drag clipboard.
let drag: { pointer: number; id: string; x: number; y: number; source: HTMLElement } | undefined;
const preview = ref<{ name: string; x: number; y: number; valid: boolean }>();

function startDrag(event: PointerEvent, id: string) {
  if (!props.dropSurface || props.disabled || drag || !event.isPrimary || event.button !== 0) return;
  const source = event.currentTarget as HTMLElement;
  source.setPointerCapture(event.pointerId);
  source.focus({ preventScroll: true });
  drag = { pointer: event.pointerId, id, x: event.clientX, y: event.clientY, source };
  window.addEventListener("blur", cancelDrag);
}

function overDesktop(event: PointerEvent) {
  return !!props.dropSurface?.contains(document.elementFromPoint(event.clientX, event.clientY));
}

function moveDrag(event: PointerEvent, name: string) {
  if (!drag || drag.pointer !== event.pointerId) return;
  const { clientX: x, clientY: y } = event;
  if (!preview.value && Math.hypot(x - drag.x, y - drag.y) < 5) return;
  const margin = Math.min(180, window.innerWidth / 2);
  preview.value = { name, x: Math.max(margin, Math.min(x, window.innerWidth - margin)), y, valid: overDesktop(event) };
}

function cancelDrag() {
  const current = drag;
  drag = undefined;
  preview.value = undefined;
  window.removeEventListener("blur", cancelDrag);
  if (current?.source.hasPointerCapture(current.pointer)) current.source.releasePointerCapture(current.pointer);
}
onBeforeUnmount(cancelDrag);

function endDrag(event: PointerEvent) {
  if (!drag || drag.pointer !== event.pointerId) return;
  const id = drag.id;
  const file = stationFiles.value.find(item => item.id === id);
  const accepted = preview.value && overDesktop(event) && !props.disabled;
  cancelDrag();
  if (accepted && file) emit("pasteFile", file.token, { x: event.clientX, y: event.clientY });
}

function cancelWithEscape(event: KeyboardEvent) {
  if (!drag) return;
  event.stopPropagation();
  event.preventDefault();
  cancelDrag();
}

function allowDrop(event: DragEvent) {
  if (event.dataTransfer && hasFiles(event.dataTransfer))
    event.dataTransfer.dropEffect = stationProgress.value ? "none" : "copy";
}
function dropFiles(event: DragEvent) {
  const data = event.dataTransfer;
  if (!data || !hasFiles(data) || stationProgress.value) return;
  const { files, hasDirectory } = localFiles(data);
  if (hasDirectory) stationError.value = "中转站只支持普通文件，请先压缩文件夹";
  else if (!files.length) stationError.value = "浏览器未提供文件内容，请使用上传文件";
  else void uploadToStation(files);
}
function selectFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  void uploadToStation(files);
}
function refresh() {
  stationError.value = confirming.value = "";
  void refreshStation();
}
</script>

<template>
  <StationSettings v-if="editing" @close="closeSettings" />
  <div v-else class="station" @keydown.esc="cancelWithEscape" @dragover.prevent.stop="allowDrop" @drop.prevent.stop="dropFiles">
    <div class="station-tools">
      <input ref="picker" type="file" multiple hidden aria-label="选择中转文件" @change="selectFiles" />
      <button type="button" class="upload" :disabled="!!stationProgress" @click="picker?.click()">
        <CloudUpload :size="16" />{{ stationProgress || "上传文件" }}
      </button>
      <span v-if="target" class="destination" :title="target">拖到桌面或文件夹空白处</span>
      <span v-else class="destination">{{ stationFiles.length }} / {{ stationSettings.maxFiles }} 个文件</span>
      <button type="button" aria-label="刷新中转站" title="刷新" :disabled="stationLoading" @click="refresh"><RefreshCw :size="15" /></button>
    </div>
    <div v-if="stationError" role="alert" class="warning">{{ stationError }}</div>
    <ul v-if="stationFiles.length" aria-label="中转文件">
      <li v-for="file in stationFiles" :key="file.id">
        <component :is="target ? 'button' : 'div'" class="station-file"
          :type="target ? 'button' : undefined" :disabled="target && (disabled || confirming === file.id)"
          :title="target ? file.name + ' · 拖到远程画面，或按回车粘贴到当前窗口' : file.name"
          :aria-label="target ? '拖动 ' + file.name + ' 到「' + target + '」，按回车粘贴到当前窗口' : undefined"
          @pointerdown="startDrag($event, file.id)" @pointermove="moveDrag($event, file.name)"
          @pointerup="endDrag" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag"
          @click="target && $event.detail === 0 && $emit('pasteFile', file.token)">
          <File :size="17" aria-hidden="true" />
          <span class="info">
            <strong>{{ file.name }}</strong>
            <span>{{ formatFileSize(file.size) }} · {{ new Date(file.expires).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) }} 到期</span>
          </span>
          <GripVertical v-if="target" :size="18" aria-hidden="true" />
        </component>
        <template v-if="confirming === file.id">
          <button type="button" class="warning" @click="confirming = ''; removeFromStation(file.id)">确认移除</button>
          <button type="button" aria-label="取消移除" @click="confirming = ''"><X :size="16" /></button>
        </template>
        <template v-else>
          <button type="button" :aria-label="'移除 ' + file.name" title="移除" @click="confirming = file.id"><Trash2 :size="15" /></button>
        </template>
      </li>
    </ul>
    <div v-else class="empty">{{ stationLoading ? "正在读取…" : "中转站暂无文件，可拖入文件上传" }}</div>
    <p v-if="!target">在目标桌面打开「剪贴板 → 文件中转站」，拖动文件到桌面或已打开的文件夹空白处。</p>
    <div class="station-footer">
      <details>
        <summary>单文件最大 {{ stationSize(stationSettings.fileMiB) }}</summary>
        <p>最多 {{ stationSettings.maxFiles }} 个文件，合计 {{ stationSize(stationSettings.totalMiB) }}。保留 {{ stationSettings.keepHours }} 小时，应用重启后清空。</p>
      </details>
      <button ref="settingsButton" type="button" aria-label="中转站设置" :disabled="stationLoading"
        @click="confirming = ''; editing = true"><Settings2 :size="15" />设置</button>
    </div>
    <div v-if="preview" class="station-preview" :class="{ valid: preview.valid, below: preview.y < 64 }" aria-hidden="true"
      :style="{ left: preview.x + 'px', top: preview.y + 'px' }">
      <File :size="16" /><strong>{{ preview.name }}</strong>
      <span>{{ preview.valid ? "松开发送" : "移到远程画面" }}</span>
    </div>
  </div>
</template>

<style scoped>
.station { min-width: 0; font-size: 13px; line-height: 1.5; color: var(--text); }
.station-tools, .station li { display: flex; align-items: center; gap: 6px; }
.station button { display: inline-flex; gap: 5px; align-items: center; justify-content: center; min-width: 32px; min-height: 32px; border: 1px solid transparent; border-radius: 9px; padding: 5px 7px; font-size: 13px; font-weight: 600; color: var(--text-2); background: transparent; flex: none; }
.station button:hover { background: var(--surface-3); }
.station button:disabled { opacity: .55; cursor: default; }
.station .upload { background: var(--accent); color: var(--accent-ink); padding-inline: 10px; }
.station .upload:hover { background: var(--accent-strong); }
.station .station-file { display: flex; flex: 1; min-width: 0; align-items: center; gap: 6px; text-align: left; padding-inline: 2px; color: var(--text); font-weight: 400; }
.station button.station-file { cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.station button.station-file:active { cursor: grabbing; }
.station .station-file:focus-visible { outline: 2px solid var(--accent-deep); outline-offset: -2px; }
.station-file svg { flex: none; color: var(--text-3); }
.station-file svg:first-child { color: var(--accent-deep); }
.station-preview { position: fixed; z-index: 30; max-width: calc(100vw - 16px); transform: translate(-50%, calc(-100% - 16px)); display: flex; align-items: center; gap: 6px; pointer-events: none; padding: 8px 12px; background: var(--surface); color: var(--text); box-shadow: var(--shadow-float); border: 1px solid var(--border-strong); border-radius: 10px; white-space: nowrap; }
.station-preview.below { transform: translate(-50%, 16px); }
.station-preview strong { max-width: min(32vw, 200px); overflow: hidden; text-overflow: ellipsis; }
.station-preview.valid { border-color: var(--accent-deep); }
.station-preview.valid span { color: var(--accent-deep); font-weight: 600; }
.station-footer { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.station-footer button { color: var(--quick-accent); }
.station-footer summary { display: list-item; padding-block: 7px; }
.station summary { font-size: 12px; color: var(--text-2); cursor: pointer; width: fit-content; }
.station .warning { color: var(--danger); overflow-wrap: anywhere; }
.station .destination, .station .info { min-width: 0; flex: 1; }
.destination, .info strong { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.destination { text-align: right; color: var(--text-2); }
.station ul { margin: 10px 0; padding: 0; max-height: 38vh; overflow: auto; }
.station li { border-top: 1px solid var(--border); padding: 5px 0; }
.station li:last-child { border-bottom: 1px solid var(--border); }
.station .info span, .station p { color: var(--text-3); font-size: 12px; }
.station p { margin: 6px 0 0; }
.station .empty { padding: 30px 0; color: var(--text-3); text-align: center; }
@media (max-width: 600px) {
  .station button { min-height: 44px; min-width: 40px; }
  .station-file svg:first-child { display: none; }
}
</style>
