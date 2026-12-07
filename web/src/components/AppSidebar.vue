<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import {
  History,
  KeyRound,
  LogOut,
  Monitor,
  Search,
  Settings2,
  Zap,
} from 'lucide-vue-next'
import { state, backend } from '../stores/app'
import { openCommandPalette, toggleSidebar, ui } from '../stores/ui'

const route = useRoute()
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const shortcutHint = isMac ? '⌘K' : 'Ctrl K'

const navItems = computed(() => [
  { label: '我的连接', to: '/connections', name: 'connections', icon: Monitor, count: state.connections.length },
  { label: '会话记录', to: '/sessions', name: 'sessions', icon: History },
  { label: '我的凭据', to: '/credentials', name: 'credentials', icon: KeyRound },
  { label: '网络唤醒', to: '/wol', name: 'wol', icon: Zap },
])

const accountItem = { label: '设置', to: '/settings', name: 'settings', icon: Settings2 }

function openSearch() {
  toggleSidebar(false)
  openCommandPalette()
}
</script>

<template>
  <aside
    class="sidebar fixed inset-y-0 left-0 z-40 flex h-dvh w-[232px] flex-col overflow-hidden border-r border-sidebar-line bg-sidebar text-sidebar-text shadow-[1px_0_0_rgba(20,32,20,0.02)] transition-transform duration-300 ease-out nav:translate-x-0"
    :class="ui.sidebarOpen ? 'translate-x-0' : '-translate-x-full'"
    aria-label="主导航"
  >
    <nav class="relative flex-1 px-2.5 pb-2.5 pt-3.5 nav:pt-0" aria-label="主导航">
      <button
        type="button"
        class="mb-2.5 flex h-9 w-full items-center gap-2 rounded-[9px] border border-sidebar-line bg-sidebar-soft/80 px-2.5 text-[12px] text-sidebar-faint transition hover:border-line-strong hover:bg-sidebar-hover hover:text-sidebar-text"
        aria-label="快速搜索设备或命令"
        @click="openSearch"
      >
        <Search :size="14" class="flex-none opacity-80" />
        <span class="flex-1 truncate text-left">快速搜索…</span>
        <kbd class="rounded border border-sidebar-line bg-sidebar px-1.5 py-0.5 font-sans text-[10px] font-semibold leading-none text-sidebar-faint">{{ shortcutHint }}</kbd>
      </button>

      <RouterLink
        v-for="item in navItems"
        :key="item.name"
        :to="item.to"
        class="group relative mb-1.5 flex h-11 items-center gap-2.5 rounded-[9px] px-2 text-ui-13 font-medium tracking-[0.01em] transition nav:h-9"
        :class="route.name === item.name
          ? 'bg-sidebar-active text-sidebar-text'
          : 'text-sidebar-text hover:bg-sidebar-hover'"
        :aria-current="route.name === item.name ? 'page' : undefined"
        @click="toggleSidebar(false)"
      >
        <span
          v-if="route.name === item.name"
          class="absolute -left-[11px] bottom-2 top-2 w-0.5 rounded-sm bg-sidebar-icon"
        ></span>
        <component
          :is="item.icon"
          :size="16"
          :stroke-width="1.8"
          class="flex-none"
          :class="route.name === item.name ? 'text-sidebar-icon' : 'opacity-80'"
        />
        <span class="flex-1">{{ item.label }}</span>
        <span
          v-if="item.count"
          class="grid h-[18px] min-w-[20px] place-items-center rounded-md px-1.5 text-ui-10 font-semibold tabular-nums leading-none"
          :class="route.name === item.name ? 'bg-accent text-accent-ink' : 'bg-sidebar-soft text-sidebar-muted'"
        >{{ item.count }}</span>
      </RouterLink>

      <div class="my-3 border-t border-sidebar-line"></div>

      <RouterLink
        :to="accountItem.to"
        class="group relative flex h-11 items-center gap-2.5 rounded-[9px] px-2 text-ui-13 font-medium tracking-[0.01em] transition nav:h-9"
        :class="route.name === accountItem.name
          ? 'bg-sidebar-active text-sidebar-text'
          : 'text-sidebar-text hover:bg-sidebar-hover'"
        :aria-current="route.name === accountItem.name ? 'page' : undefined"
        @click="toggleSidebar(false)"
      >
        <span
          v-if="route.name === accountItem.name"
          class="absolute -left-[11px] bottom-2 top-2 w-0.5 rounded-sm bg-sidebar-icon"
        ></span>
        <Settings2
          :size="16"
          :stroke-width="1.8"
          :class="route.name === accountItem.name ? 'text-sidebar-icon' : 'opacity-80'"
        />
        <span>{{ accountItem.label }}</span>
      </RouterLink>
    </nav>

    <div class="flex-none border-t border-sidebar-line px-2.5 py-3">
      <form
        v-if="backend.user?.remote"
        method="post"
        action="/app/remote-desktop/remote-login/logout"
        class="mb-2.5 flex items-center justify-between gap-2 rounded-[10px] border border-sidebar-line bg-sidebar-soft/70 px-2.5 py-2"
      >
        <div class="flex min-w-0 items-center gap-2">
          <span
            class="grid h-6 w-6 flex-none place-items-center rounded-full bg-accent/70 text-ui-11 font-semibold uppercase text-accent-ink"
            aria-hidden="true"
          >
            {{ (backend.user.name || '?').slice(0, 1) }}
          </span>
          <span class="truncate text-ui-12 font-semibold text-sidebar-text" :title="backend.user.name">
            {{ backend.user.name }}
          </span>
        </div>
        <button
          type="submit"
          class="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-ui-11 font-medium text-danger transition-colors hover:bg-danger-soft"
        >
          <LogOut :size="12" aria-hidden="true" />退出登录
        </button>
      </form>
      <div class="flex items-center justify-between gap-2 px-1.5 py-0.5" aria-label="应用版本">
        <div class="flex items-center gap-2">
          <Monitor :size="16" :stroke-width="1.8" class="flex-none text-sidebar-muted" aria-hidden="true" />
          <span class="text-ui-12 font-semibold text-sidebar-text">远程桌面</span>
        </div>
        <span class="text-ui-10 tabular-nums text-sidebar-faint">版本 {{ backend.capabilities.version || '—' }}</span>
      </div>
    </div>
  </aside>
</template>
