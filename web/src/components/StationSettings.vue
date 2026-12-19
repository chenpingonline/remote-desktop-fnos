<script setup lang="ts">
import { nextTick, onMounted, reactive, ref, useId } from "vue";
import { ArrowLeft } from "lucide-vue-next";
import { defaultStationSettings, stationSettings, saveStationSettings } from "../stores/file-station";

const emit = defineEmits<{ close: [] }>();
const fields = [
  { key: "fileMiB", label: "单文件上限", max: 2048, unit: "MiB" },
  { key: "totalMiB", label: "总容量", max: 4096, unit: "MiB" },
  { key: "maxFiles", label: "文件数量", max: 64, unit: "个" },
  { key: "keepHours", label: "保留时间", max: 720, unit: "小时" },
] as const;
const id = useId();
const draft = reactive({ ...stationSettings.value });
const error = ref("");
const saving = ref(false);
const form = ref<HTMLFormElement>();
onMounted(() => {
  if (matchMedia("(pointer: fine)").matches) form.value?.querySelector("input")?.focus({ preventScroll: true });
});

function reset() {
  Object.assign(draft, defaultStationSettings);
  error.value = "";
}

async function save() {
  if (saving.value) return;
  const invalid = fields.find(({ key, max }) => !Number.isInteger(draft[key]) || draft[key] < 1 || draft[key] > max);
  if (invalid || draft.totalMiB < draft.fileMiB) {
    error.value = invalid ? `${invalid.label}请输入 1–${invalid.max} 的整数` : "总容量不能小于单文件上限";
    await nextTick();
    form.value?.querySelector<HTMLInputElement>(`[name="${invalid?.key ?? "totalMiB"}"]`)?.focus();
    return;
  }
  saving.value = true;
  try {
    await saveStationSettings({ ...draft });
    emit("close");
  } catch (reason) {
    error.value = (reason as Error).message || "保存失败，请重试";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form ref="form" class="station-settings" aria-label="上传设置" novalidate
    @submit.prevent="save" @keydown.esc.stop.prevent="!saving && emit('close')"
    @input="error = ''" @dragover.prevent.stop @drop.prevent.stop>
    <div class="heading">
      <button type="button" aria-label="返回上传列表" :disabled="saving" @click="emit('close')"><ArrowLeft :size="17" /></button>
      <strong>上传设置</strong>
      <button type="button" class="reset" :disabled="saving" @click="reset">恢复默认</button>
    </div>
    <div class="fields">
      <template v-for="field in fields" :key="field.key">
        <label :for="id + field.key">{{ field.label }}</label>
        <div class="amount">
          <input :id="id + field.key" v-model.number="draft[field.key]" :name="field.key"
            type="number" inputmode="numeric" min="1" :max="field.max" step="1" :title="`1–${field.max} ${field.unit}`"
            :aria-describedby="id + field.key + '-unit'" :disabled="saving" :placeholder="'1–' + field.max" />
          <span :id="id + field.key + '-unit'">{{ field.unit }}</span>
        </div>
      </template>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else>仅对新上传的文件生效。应用重启后清空文件。</p>
    <div class="actions">
      <button type="button" :disabled="saving" @click="emit('close')">取消</button>
      <button type="submit" class="save" :disabled="saving">{{ saving ? "保存中…" : "保存设置" }}</button>
    </div>
  </form>
</template>

<style scoped>
.station-settings { font-size: 13px; line-height: 1.5; color: var(--text); min-width: 0; }
.heading, .actions { display: flex; align-items: center; gap: 8px; }
.station-settings button { display: inline-flex; align-items: center; justify-content: center; background: transparent; border: 1px solid transparent; color: var(--text-2); border-radius: 9px; min-height: 32px; min-width: 32px; padding: 4px 6px; font-size: 13px; font-weight: 600; }
.station-settings button:hover { background: var(--surface-3); }
.station-settings button:disabled { opacity: .55; cursor: default; }
.station-settings button:focus-visible { outline: 2px solid var(--quick-accent); outline-offset: -2px; }
.heading .reset { margin-left: auto; color: var(--quick-accent); }
.fields { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 8px; align-items: center; margin: 12px 0; padding: 2px 3px; }
.fields label { color: var(--text); font-weight: 600; text-align: right; }
.amount { display: flex; align-items: center; min-width: 0; background: var(--surface); border-radius: 9px; border: 1px solid var(--border-strong); }
.amount:focus-within { border-color: var(--quick-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--quick-accent) 15%, transparent); }
.amount input { width: 100%; min-width: 0; min-height: 34px; line-height: 20px; border: 0; outline: none; box-shadow: none; padding: 6px 10px; color: var(--text); background: transparent; font-size: 14px; }
.amount span { flex: none; color: var(--text-2); padding-right: 10px; }
.station-settings p { font-size: 12px; color: var(--text-3); margin: 0 0 12px; }
.station-settings .error { color: var(--danger); }
.actions button { flex: 1; border-color: var(--border-strong); }
.actions .save { color: var(--accent-ink); background: var(--accent); border-color: transparent; }
.actions .save:hover { background: var(--accent-strong); }
@media (max-width: 600px) {
  .station-settings button, .amount input { min-height: 44px; }
  .amount input { font-size: 16px; }
}
</style>
