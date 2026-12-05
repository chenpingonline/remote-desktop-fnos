<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch, ref } from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import { AlertCircle, Monitor, RefreshCw } from "lucide-vue-next";
import AppSidebar from "./components/AppSidebar.vue";
import CommandPalette from "./components/CommandPalette.vue";
import RemoteSessionOverlay from "./components/RemoteSessionOverlay.vue";
import { openCommandPalette, toggleSidebar, ui } from "./stores/ui";

import {
  backend,
  initialize,
  login,
  refreshWorkspace,
  state,
} from "./stores/app";
const route = useRoute();
const router = useRouter();
const token = ref("");
const workspaceMain = ref<HTMLElement | null>(null);
const syncError = ref("");
const homeEntry =
  !window.location.hash ||
  /^#\/?(?:\?.*)?$/.test(window.location.hash) ||
  window.location.hash === "#/overview";
let startupApplied = false;
watch(
  () => backend.ready,
  (ready) => {
    if (!ready || startupApplied) return;
    startupApplied = true;
    if (homeEntry) router.replace({ name: state.settings.startPage });
  },
);
let poll: ReturnType<typeof setInterval> | undefined;
async function signIn() {
  try {
    const value = token.value;
    token.value = "";
    await login(value);
  } catch (e) {
    backend.error = (e as Error).message;
  }
}
async function syncNow() {
  try {
    await refreshWorkspace();
    syncError.value = "";
  } catch (e) {
    syncError.value = (e as Error).message || "与 NAS 失去连接";
  }
}
onMounted(async () => {
  await initialize();
  poll = setInterval(() => {
    if (backend.ready && !document.hidden) void syncNow();
  }, 10000);
});
onBeforeUnmount(() => clearInterval(poll));

watch(
  () => ui.sidebarOpen,
  (open) => {
    document.body.classList.toggle("nav-open", open);
  },
);

onBeforeUnmount(() => document.body.classList.remove("nav-open"));

watch(
  () => route.fullPath,
  () => {
    toggleSidebar(false);
    workspaceMain.value?.scrollTo({ top: 0 });
  },
);

function handleGlobalKey(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openCommandPalette();
  }
  if (event.key === "Escape" && ui.sidebarOpen) toggleSidebar(false);
}

onMounted(() => window.addEventListener("keydown", handleGlobalKey));
onBeforeUnmount(() => window.removeEventListener("keydown", handleGlobalKey));
</script>

<template>
  <div
    v-if="!backend.ready && backend.busy"
    class="app-shell flex min-h-screen bg-canvas text-ink"
    role="status"
    aria-live="polite"
    aria-label="正在读取 NAS 工作区"
  >
    <aside class="hidden w-[232px] flex-none border-r border-sidebar-line bg-sidebar p-3 nav:block">
      <div class="mb-3 h-9 animate-pulse rounded-[9px] bg-soft"></div>
      <div class="space-y-2">
        <div v-for="n in 4" :key="n" class="h-9 animate-pulse rounded-[9px] bg-soft"></div>
      </div>
    </aside>
    <div class="flex-1 p-5 sm:p-6">
      <div class="mx-auto max-w-[1400px] space-y-4">
        <div class="h-24 animate-pulse rounded-[15px] border border-line bg-surface"></div>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <div
            v-for="n in 6"
            :key="n"
            class="h-[188px] animate-pulse rounded-2xl border border-line bg-surface p-4"
          >
            <div class="flex items-center gap-3">
              <div class="h-9 w-9 rounded-xl bg-soft"></div>
              <div class="flex-1 space-y-2">
                <div class="h-3.5 w-2/3 rounded bg-soft"></div>
                <div class="h-2.5 w-1/2 rounded bg-soft"></div>
              </div>
            </div>
            <div class="mt-6 h-3 w-3/4 rounded bg-soft"></div>
            <div class="mt-3 h-3 w-1/2 rounded bg-soft"></div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div
    v-else-if="!backend.ready"
    class="grid min-h-screen place-items-center bg-canvas p-6 text-ink"
  >
    <section class="panel w-full max-w-sm space-y-4 p-6">
      <div class="flex items-center gap-2.5">
        <span class="grid h-9 w-9 place-items-center rounded-xl border border-line bg-soft text-ink">
          <Monitor :size="18" />
        </span>
        <h1 class="text-lg font-bold">远程桌面</h1>
      </div>
      <p class="text-sm text-muted">
        {{ backend.error || "请从飞牛应用入口打开。" }}
      </p>
      <el-form v-if="backend.devLoginAllowed" @submit.prevent="signIn">
        <el-input
          v-model="token"
          type="password"
          aria-label="开发访问令牌"
          placeholder="本地开发访问令牌"
          autocomplete="off"
        />
        <div class="mt-4 flex gap-2">
          <el-button type="primary" :disabled="!token" @click="signIn"
            >登录</el-button
          ><el-button @click="initialize">重试</el-button>
        </div>
      </el-form>
      <el-button v-else @click="initialize">重试</el-button>
    </section>
  </div>
  <div v-else class="app-shell min-h-screen text-ink">
    <AppSidebar />

    <button
      v-if="ui.sidebarOpen"
      type="button"
      aria-label="关闭导航"
      class="fixed inset-0 z-[35] bg-black/50 backdrop-blur-sm nav:hidden"
      @click="toggleSidebar(false)"
    ></button>

    <div class="app-body flex min-h-screen flex-col nav:pl-[232px]">
      <div
        v-if="syncError"
        role="alert"
        class="mx-4 mt-2 flex items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger sm:mx-6 lg:mx-7"
      >
        <span class="flex min-w-0 items-center gap-2">
          <AlertCircle :size="14" class="flex-none" />
          <span class="truncate">与 NAS 工作区同步失败：{{ syncError }}</span>
        </span>
        <button
          type="button"
          class="inline-flex flex-none items-center gap-1 rounded-md border border-danger/30 bg-surface px-2 py-1 text-[11px] font-semibold text-danger transition hover:bg-danger/10"
          @click="syncNow"
        >
          <RefreshCw :size="12" />重试
        </button>
      </div>
      <main ref="workspaceMain" class="flex-1">
        <RouterView v-slot="{ Component }">
          <Transition
            mode="out-in"
            enter-active-class="transition duration-200 ease-out"
            enter-from-class="translate-y-2 opacity-0"
            enter-to-class="translate-y-0 opacity-100"
            leave-active-class="transition duration-150 ease-in"
            leave-from-class="opacity-100"
            leave-to-class="opacity-0"
          >
            <component :is="Component" />
          </Transition>
        </RouterView>
      </main>
    </div>

    <CommandPalette />
    <RemoteSessionOverlay />
  </div>
</template>
