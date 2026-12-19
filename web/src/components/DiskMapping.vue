<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from "vue";
import { FolderPlus } from "lucide-vue-next";
import AppSelect from "./AppSelect.vue";
import { api } from "../api";
import { backend } from "../stores/app";
import { diskSDK } from "../disk-auth";

const path = defineModel<string>("path", { required: true });
const writable = defineModel<boolean>("writable", { required: true });
defineProps<{ unavailable: boolean }>();
const notice = computed(() => backend.capabilities.diskMappingNotice as string | undefined);
const canAuthorize = computed(() => !notice.value && !!backend.user?.admin && !backend.user.remote);
const folders = ref<string[]>([]);
const writeFolders = ref<string[]>([]);
const loaded = ref(false);
const missing = computed(() => !!path.value && !folders.value.includes(path.value));
const error = ref("");
const picking = ref(false);
const id = useId();
let channel: BroadcastChannel | undefined;
let active = true;
const options = computed(() => [
  { value: "", label: "关闭" },
  ...folders.value.map(value => ({ value, label: value })),
  ...(missing.value ? [{ value: path.value, label: loaded.value ? "原目录不可用" : "读取中…", disabled: true }] : []),
]);

function select(value: string) {
  if (value !== path.value) writable.value = false;
  path.value = value;
}

let request = 0;
async function refresh(selected?: string) {
  if (notice.value) return;
  const current = ++request;
  try {
    const result = await api<{ paths: string[]; writable: string[] }>("/disk-folders");
    if (!active || request !== current) return;
    writeFolders.value = result.writable;
    folders.value = result.paths;
    error.value = "";
    if (selected && folders.value.includes(selected)) select(selected);
    else if (selected) error.value = "未找到该目录的授权，请重新选择";
  } catch (e) {
    if (active && current === request) error.value = (e as Error).message;
  } finally {
    if (active && current === request) loaded.value = true;
  }
}

async function authorize() {
  if (!canAuthorize.value || picking.value) return;
  error.value = "";
  picking.value = true;
  try {
    const sdk = diskSDK();
    await sdk.ready();
    if (!active) return;
    if (!sdk.isStandaloneWeb) {
      const result = await sdk.pickSharedFile({ title: "授权共享目录", okText: "授权" });
      if (result?.code === 0 && result.data?.[0]) await refresh(result.data[0]);
      else if (result?.code) error.value = result.msg || "授权失败";
      return;
    }
    const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const state = "rd-disk-" + nonce;
    channel?.close();
    channel = new BroadcastChannel(state);
    channel.onmessage = event => {
      if (event.data?.state !== state) return;
      channel?.close();
      if (event.data.status === "success") void refresh(event.data.path?.[0]);
      else if (event.data.status === "error") error.value = "目录授权失败";
    };
    await sdk.openAppAuth("pickSharedFile", {
      appName: "remote-desktop", redirectUri: "/app/remote-desktop/", state,
    }, { target: "_blank", features: "width=750,height=630" });
  } catch (e) { error.value = (e as Error).message || "请从飞牛桌面授权目录"; }
  finally { picking.value = false; }
}
onMounted(() => {
  if (!backend.user?.remote) void refresh();
});
onBeforeUnmount(() => { active = false; channel?.close(); });
</script>

<template>
  <section class="session-settings-group">
    <div class="session-card">
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-else-if="backend.user?.remote">请从飞牛桌面设置磁盘映射。远程登录时不挂载目录。</p>
      <template v-else>
        <div class="session-row disk-row" :class="{ admin: canAuthorize }">
          <span>飞牛目录</span>
          <AppSelect :model-value="path" :options="options" :title="missing ? undefined : path || '关闭'" aria-label="飞牛目录" @update:model-value="select"/>
          <button v-if="canAuthorize" class="add-folder" type="button" aria-label="授权飞牛文件夹" title="授权飞牛文件夹" :disabled="picking" @click="authorize">
            <FolderPlus :size="16"/>{{ picking ? '授权中' : '授权目录' }}
          </button>
        </div>
        <div v-if="path && !missing && (writable || writeFolders.includes(path))" class="session-switch-option">
          <label :for="id">允许写入和删除</label>
          <input :id="id" v-model="writable" class="session-wallpaper-switch" type="checkbox" role="switch" />
        </div>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="loaded && path && (missing || unavailable)" role="alert">目录未挂载，请检查授权或重新选择。</p>
        <p v-else-if="loaded && !canAuthorize && !folders.length">暂无可用目录，请联系管理员授权。</p>
        <p v-else-if="loaded && path && !writeFolders.includes(path)">当前账号仅可读取此目录。</p>
        <p v-else-if="path && writable">远程电脑可直接修改和删除此目录中的文件。</p>
      </template>
    </div>
  </section>
</template>
<style scoped>
.session-row.disk-row { grid-template-columns: auto minmax(0,1fr); }
.session-row.disk-row.admin { grid-template-columns: auto minmax(0,1fr) auto; }
.disk-row :deep(.select-trigger > span) { overflow-wrap: anywhere; }
.add-folder { display: inline-flex; align-items: center; gap: 4px; color: var(--blue); min-height: 32px; font-weight: 600; }
label { color: var(--text); font-weight: 600; cursor: pointer; }
p { font-size: 13px; margin: 0; color: var(--text-2); overflow-wrap: anywhere; }
p[role="alert"] { color: var(--danger); }
</style>
