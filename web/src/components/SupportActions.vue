<script setup lang="ts">
import { ref } from "vue";
import { Heart } from "lucide-vue-next";
import BaseModal from "./BaseModal.vue";

const sponsorOpen = ref(false);
const sponsorQr = import.meta.env.BASE_URL + "sponsor-wechat.jpg";
</script>

<template>
  <div class="flex flex-none items-center gap-2">
    <button
      type="button"
      class="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-3 text-ui-14 text-muted transition-colors hover:bg-soft hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2"
      @click="sponsorOpen = true"
    >
      <Heart :size="16" :stroke-width="1.8" class="flex-none text-danger" aria-hidden="true" />
      <span>赞赏支持</span>
    </button>
    <a
      href="https://github.com/chenpingonline/remote-desktop-fnos"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="打开远程桌面 GitHub 仓库"
      title="GitHub 仓库"
      class="grid h-[30px] w-[30px] flex-none place-items-center rounded-[10px] border border-line-strong bg-surface text-muted transition-colors hover:border-faint hover:bg-soft hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <!-- Primer Octicons mark-github-16, licensed in public/licenses/primer-octicons.txt. -->
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
        <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
      </svg>
    </a>

    <BaseModal :open="sponsorOpen" size="xs" title="赞赏支持" @close="sponsorOpen = false">
      <div class="flex flex-col items-center gap-3 text-center">
        <p class="text-xs text-muted">如果这个小工具帮到了你，欢迎请作者喝杯咖啡</p>
        <div class="overflow-hidden rounded-xl bg-white p-1.5">
          <img :src="sponsorQr" alt="微信赞赏码" width="236" height="209" class="block h-auto w-[236px]" />
        </div>
        <p class="text-ui-11.5 text-faint">使用微信扫一扫</p>
      </div>
    </BaseModal>
  </div>
</template>
