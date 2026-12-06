<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../api";
import { toast } from "../stores/ui";

interface RemoteSettings {
  enabled: boolean;
  listening: boolean;
  port: number;
  username: string;
  version: number;
  hasPassword: boolean;
  fingerprint: string;
}
const saved = ref<RemoteSettings>();
const enabled = ref(false);
const port = ref<number>();
const username = ref("");
const password = ref("");
const busy = ref(false);
const error = ref("");
const address = computed(() => `https://${window.location.hostname}:${saved.value?.port}/`);
const changed = computed(() => saved.value && (
  enabled.value !== saved.value.enabled || port.value !== saved.value.port ||
  username.value.trim() !== saved.value.username || password.value !== "" ||
  (enabled.value && !saved.value.listening)
));

function populate(data: RemoteSettings) {
  saved.value = data;
  enabled.value = data.enabled;
  port.value = data.port;
  username.value = data.username;
  password.value = "";
}
async function load() {
  error.value = "";
  try {
    populate(await api<RemoteSettings>("/settings/remote-login"));
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function save() {
  if (busy.value || !saved.value) return;
  error.value = "";
  busy.value = true;
  try {
    populate(await api<RemoteSettings>("/settings/remote-login", "PATCH", {
      enabled: enabled.value, port: port.value, username: username.value.trim(),
      password: enabled.value ? password.value : "", version: saved.value.version,
    }));
    toast(enabled.value ? "远程登录设置已保存" : "远程登录已关闭", { tone: "success" });
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>

<template>
  <div>
    <h2 class="mb-4 text-sm font-bold">远程登录</h2>
    <form v-if="saved" class="remote-login-form" @submit.prevent="save">
      <label for="remote-enabled">启用远程登录</label>
      <button id="remote-enabled" type="button" role="switch" :aria-checked="enabled"
        class="remote-switch justify-self-start" @click="enabled = !enabled"><span aria-hidden="true"></span></button>
      <template v-if="enabled">
        <label for="remote-port">监听端口</label>
        <input id="remote-port" v-model.number="port" type="number" min="1" max="65535" required />
        <label for="remote-username">登录账号</label>
        <input id="remote-username" v-model="username" maxlength="128" autocomplete="off" required />
        <label for="remote-password">登录密码</label>
        <input id="remote-password" v-model="password" type="password" minlength="8"
          :required="!saved.hasPassword" autocomplete="new-password" :placeholder="saved.hasPassword ? '留空保留现有密码' : '至少 8 个字符'" />
        <p class="col-span-full text-ui-13 text-muted">通过此账号登录后，可使用你的连接和已保存的凭据。</p>
      </template>
      <p v-if="saved.enabled && !saved.listening" role="alert" class="col-span-full text-danger">监听端口未启动。请检查端口后重新保存。</p>
      <p v-if="saved.listening && changed" class="col-span-full text-ui-13 text-muted">保存后，已登录的远程设备将断开。</p>
      <p v-if="error" role="alert" class="col-span-full text-danger">{{ error }}</p>
      <el-button class="col-start-2 justify-self-start" type="primary" native-type="submit" :loading="busy" :disabled="!changed">保存设置</el-button>
    </form>
    <div v-else-if="error" role="alert">{{ error }} <el-button @click="load">重试</el-button></div>
    <p v-else role="status">正在读取设置…</p>
    <div v-if="saved?.listening" class="mt-5 space-y-2 border-t border-line pt-4 text-ui-13">
      <p><span class="mr-2 font-semibold">访问地址</span><a class="break-all underline" :href="address" target="_blank" rel="noopener noreferrer">{{ address }}</a></p>
      <details class="text-muted"><summary class="cursor-pointer">核对 HTTPS 证书</summary>
        <p class="mt-2">首次访问使用自签名证书，请与浏览器显示的 SHA-256 指纹核对。</p>
        <code class="break-all">{{ saved.fingerprint }}</code>
      </details>
    </div>
  </div>
</template>

<style scoped>
.remote-login-form {
  display: grid;
  max-width: 26rem;
  grid-template-columns: 6em minmax(0, 1fr);
  align-items: center;
  gap: 14px 8px;
}
.remote-switch {
  width: 40px; height: 22px; padding: 2px; border-radius: 20px;
  border: 1px solid var(--border-strong); background: var(--surface-3);
}
.remote-switch span { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--text-2); }
.remote-switch[aria-checked="true"] { background: var(--accent); border-color: var(--accent-strong); }
.remote-switch[aria-checked="true"] span { transform: translateX(18px); background: var(--accent-ink); }
.remote-login-form label { justify-self: end; font-weight: 600; color: var(--text); }
.remote-login-form input {
  min-width: 0; width: 100%; border: 1px solid var(--border-strong); border-radius: 8px;
  padding: 6px 10px; background: var(--surface); color: var(--text); font: inherit;
}
.remote-login-form input:focus {
  outline: none; border-color: var(--focus-ring); box-shadow: 0 0 0 2px color-mix(in srgb, var(--focus-ring) 22%, transparent);
}
</style>
