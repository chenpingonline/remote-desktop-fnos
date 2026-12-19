<script setup lang="ts">
import { computed, ref } from "vue";
import { fixedResolution, resolutionOptions } from "../display";
import AppSelect from "./AppSelect.vue";

const props = defineProps<{ value: string; staged?: boolean }>();
const emit = defineEmits<{ change: [value: string] }>();
const options = [...resolutionOptions, { value: "custom", label: "自定义…" }];
const initial = fixedResolution(props.value);
const width = ref(String(initial?.width ?? 1920));
const height = ref(String(initial?.height ?? 1080));
const size = computed(() => width.value + "x" + height.value);
const valid = computed(() => !!fixedResolution(size.value));
const custom = ref(!resolutionOptions.some(option => option.value === props.value));
function choose(value: string) {
  custom.value = value === "custom";
  if (!custom.value) emit("change", value);
}
</script>
<template>
  <label class="session-row">分辨率<AppSelect :model-value="custom ? 'custom' : value"
    @change="choose" aria-label="分辨率" :options="options"/></label>
  <form v-if="custom" class="custom-resolution" @submit.prevent="valid && emit('change', size)">
    <div class="custom-resolution-fields">
      <label>宽度<input v-model="width" inputmode="numeric" maxlength="4" aria-label="分辨率宽度" /></label>
      <label>高度<input v-model="height" inputmode="numeric" maxlength="4" aria-label="分辨率高度" /></label>
    </div>
    <p v-if="!valid" class="session-settings-hint">宽度 320–4096，高度 200–2160</p>
    <button type="submit" :disabled="!valid">{{ staged ? '确定尺寸' : '应用分辨率' }}</button>
  </form>
</template>
