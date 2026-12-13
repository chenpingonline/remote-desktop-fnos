<script setup lang="ts">
import { computed, ref } from "vue";
import { api, ApiError } from "../api";
import { backend } from "../stores/app";
import { toast } from "../stores/ui";

const fields = [
  { key: "perUserLimit", label: "每人会话上限", max: 32, suffix: "个", disable: "disablePerUserLimit", option: "不限制" },
  { key: "totalLimit", label: "全局会话上限", max: 64, suffix: "个", disable: "disableTotalLimit", option: "不限制" },
  { key: "idleTimeoutMinutes", label: "空闲超时", max: 120, suffix: "分钟", disable: "disableIdleTimeout", option: "永不断开" },
  { key: "maxDurationHours", label: "最长时长", max: 24, suffix: "小时", disable: "disableMaxDuration", option: "永不断开" },
] as const;
type Field = (typeof fields)[number];
type Limits = Record<Field["key"] | "version", number> & Record<Field["disable"], boolean>;
const draft = ref<Limits>({ ...backend.limits });
const summary = computed(() => backend.user?.admin ? backend.limits : backend.capabilities);
const changed = computed(() => fields.some(f =>
  draft.value[f.key] !== backend.limits?.[f.key] || draft.value[f.disable] !== backend.limits?.[f.disable]));
const quotaConflict = computed(() => !draft.value.disablePerUserLimit && !draft.value.disableTotalLimit &&
  draft.value.totalLimit < draft.value.perUserLimit);
const valid = computed(() => !quotaConflict.value && fields.every(f => Number.isInteger(draft.value[f.key]) &&
  draft.value[f.key] >= 1 && draft.value[f.key] <= f.max));
const saving = ref(false);

async function saveLimits() {
  if (!valid.value || !changed.value || saving.value) return;
  saving.value = true;
  try {
    backend.limits = await api("/settings", "PATCH", draft.value);
    draft.value = { ...backend.limits };
    toast("会话限制已保存", { tone: "success" });
  } catch (e) {
    if (e instanceof ApiError && e.code === "VERSION_CONFLICT") {
      backend.limits = await api("/settings");
      draft.value = { ...backend.limits };
      toast("已载入其他管理员保存的设置，请重新调整。", { tone: "danger" });
    } else toast((e as Error).message, { tone: "danger" });
  } finally { saving.value = false; }
}
</script>

<template>
  <section v-if="summary" class="mt-5 border-t border-line pt-4">
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-sm font-bold">会话限制</h2>
      <span class="text-xs text-muted">{{ backend.user?.admin ? "对所有用户生效" : "仅飞牛管理员可修改" }}</span>
    </div>
    <form class="general-fields" @submit.prevent="saveLimits">
      <div v-for="f in fields" :key="f.key" class="limit-field">
        <label v-if="backend.user?.admin" :for="'limit-'+f.key">{{ f.label }}</label>
        <span v-else>{{ f.label }}</span>
        <template v-if="backend.user?.admin">
          <el-input-number :id="'limit-'+f.key" v-model="draft[f.key]"
            :min="1" :max="f.max"
            :value-on-clear="backend.limits[f.key]" :precision="0" controls-position="right"
            :disabled="saving || draft[f.disable]">
            <template #suffix>{{ f.suffix }}</template>
          </el-input-number>
          <div class="unlimited">
            <input :id="f.disable" v-model="draft[f.disable]" type="checkbox" :disabled="saving"
              :aria-label="f.label + '，' + f.option" />
            <label :for="f.disable">{{ f.option }}</label>
          </div>
        </template>
        <div v-else-if="summary[f.disable]">{{ f.option }}</div>
        <div v-else>{{ summary[f.key] }} {{ f.suffix }}</div>
      </div>
      <div v-if="backend.user?.admin" class="col-span-full flex flex-wrap items-center gap-2">
        <span v-if="quotaConflict" role="alert" class="text-ui-13 text-danger">全局会话上限不能小于每人会话上限</span>
        <el-button class="ml-auto" native-type="submit" type="primary"
          :disabled="!changed || !valid" :loading="saving">保存会话限制</el-button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.limit-field { container-type: inline-size; display: grid; align-items: center; grid-template-columns: var(--general-label-width) minmax(0, 1fr); gap: 8px; }
.limit-field > :first-child { justify-self: end; color: var(--text); font-weight: 600; }
.limit-field .el-input-number { width: 100%; min-width: 0; }
.unlimited { grid-column: 3; min-width: calc(22px + 4em); display: flex; align-items: center; gap: 6px; white-space: nowrap; margin-left: 4px; }
.unlimited input {
  width: 16px;
  height: 16px;
  min-height: 0;
  margin: 0;
  accent-color: var(--focus-ring);
  box-shadow: none;
}
.unlimited input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.unlimited input:enabled, .unlimited input:enabled + label { cursor: pointer; }
@container (max-width: 25em) {
  .unlimited { grid-column: 2; margin-left: 0; }
}
</style>
