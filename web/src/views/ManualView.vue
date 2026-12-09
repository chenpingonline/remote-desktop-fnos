<script setup lang="ts">
import { ref, watch } from "vue";
import PageToolbar from "../components/PageToolbar.vue";
import WorkspaceFooter from "../components/WorkspaceFooter.vue";
import { isDark } from "../stores/app";

const frame = ref<HTMLIFrameElement | null>(null);
const manualUrl = `${import.meta.env.BASE_URL}manual/index.html?theme=${isDark.value ? "dark" : "light"}`;

function syncTheme() {
  const target = frame.value?.contentWindow;
  if (!target) return;
  target.postMessage(
    { type: "relay-manual-theme", theme: isDark.value ? "dark" : "light" },
    window.location.origin,
  );
}

watch(isDark, syncTheme);
</script>

<template>
  <div class="page-wrap flex h-dvh flex-col !pb-2 nav:h-full">
    <PageToolbar title="使用手册" />
    <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-surface">
      <iframe
        ref="frame"
        :src="manualUrl"
        title="远程桌面使用手册"
        class="min-h-0 w-full flex-1"
        :style="{ colorScheme: isDark ? 'dark' : 'light' }"
        @load="syncTheme"
      ></iframe>
      <WorkspaceFooter contained />
    </div>
  </div>
</template>
