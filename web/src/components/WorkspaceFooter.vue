<script setup lang="ts">
import SupportActions from "./SupportActions.vue";

defineProps<{ contained?: boolean }>();
</script>

<template>
  <footer
    class="flex h-[var(--workspace-footer-height)] shrink-0 items-center justify-center"
    :class="contained ? 'border-t border-line bg-surface' : 'fixed inset-x-0 bottom-0 z-30 bg-canvas nav:static'"
  >
    <SupportActions />
  </footer>
</template>
