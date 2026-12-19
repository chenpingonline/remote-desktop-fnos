<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { Eye, EyeOff } from "lucide-vue-next";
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
const editingPassword = ref(false);
const showPassword = ref(false);
const passwordReady = ref(false);
const passwordInput = ref<HTMLInputElement>();
const editButton = ref<HTMLButtonElement>();
const passwordVisible = computed(() => enabled.value && (!saved.value?.hasPassword || editingPassword.value));
const passwordIssue = computed(() => {
  if (!passwordVisible.value || (saved.value?.hasPassword && password.value === "")) return "";
  if (Array.from(password.value).length < 8) return "密码至少需要 8 个字符";
  if (new TextEncoder().encode(password.value).length > 1024) return "密码最多可用 1024 字节";
  return "";
});
async function editPassword(edit: boolean) {
  editingPassword.value = edit;
  password.value = "";
  showPassword.value = false;
  passwordReady.value = false;
  error.value = "";
  await nextTick();
  (edit ? passwordInput.value : editButton.value)?.focus();
}
function toggleEnabled() {
  enabled.value = !enabled.value;
  editingPassword.value = false;
  password.value = "";
  showPassword.value = false;
  passwordReady.value = false;
  error.value = "";
}
const busy = ref(false);
const error = ref("");
const changed = computed(() => saved.value && (
  enabled.value !== saved.value.enabled || port.value !== saved.value.port ||
  username.value.trim() !== saved.value.username || password.value !== "" ||
  (enabled.value && !saved.value.listening)
));

function populate(data: RemoteSettings) {
  editingPassword.value = false;
  showPassword.value = false;
  passwordReady.value = false;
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
  if (busy.value || !saved.value || !changed.value || passwordIssue.value) return;
  if (enabled.value && (!Number.isInteger(port.value) || !port.value || port.value < 1 || port.value > 65535)) {
    error.value = "请输入 1 到 65535 之间的整数端口";
    return;
  }
  if (enabled.value && (!username.value.trim() || new TextEncoder().encode(username.value.trim()).length > 128)) {
    error.value = "请填写登录账号，最多 128 字节";
    return;
  }
  error.value = "";
  busy.value = true;
  try {
    populate(await api<RemoteSettings>("/settings/remote-login", "PATCH", {
      enabled: enabled.value, port: enabled.value ? port.value : saved.value.port,
      username: enabled.value ? username.value.trim() : saved.value.username,
      password: passwordVisible.value ? password.value : "", version: saved.value.version,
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
    <form v-if="saved" class="remote-login-form" novalidate autocomplete="off" @submit.prevent="save">
      <span id="remote-enabled-label" class="field-label">启用远程登录</span>
      <button id="remote-enabled" aria-labelledby="remote-enabled-label" type="button" role="switch" :aria-checked="enabled"
        class="remote-switch justify-self-start" @click="toggleEnabled"><span aria-hidden="true"></span></button>
      <template v-if="enabled">
        <label for="remote-port">监听端口</label>
        <input id="remote-port" v-model.number="port" type="number" min="1" max="65535" autocomplete="off" required />
        <label for="remote-username">登录账号</label>
        <input id="remote-username" v-model="username" name="remote-login-account" maxlength="128" autocomplete="off" required />
        <label v-if="passwordVisible" for="remote-password">登录密码</label>
        <span v-else class="field-label">登录密码</span>
        <div v-if="!passwordVisible" class="flex min-h-9 items-center gap-3">
          <span class="text-muted">已设置</span>
          <button id="edit-remote-password" ref="editButton" type="button" class="password-action" @click="editPassword(true)">修改密码</button>
        </div>
        <template v-else>
          <div class="password-field">
            <input
              id="remote-password"
              ref="passwordInput"
              v-model="password"
              name="remote-login-secret"
              :type="showPassword ? 'text' : 'password'"
              :readonly="!passwordReady"
              :placeholder="saved.hasPassword ? '留空使用原密码' : undefined"
              autocomplete="new-password"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              aria-describedby="password-hint"
              :aria-invalid="!!password && !!passwordIssue"
              @focus="passwordReady = true"
            />
            <button
              type="button"
              class="password-toggle"
              :aria-label="showPassword ? '隐藏密码' : '显示密码'"
              :aria-pressed="showPassword"
              @click="showPassword = !showPassword"
            >
              <EyeOff v-if="showPassword" :size="16" />
              <Eye v-else :size="16" />
            </button>
          </div>
          <div class="password-tools">
            <span id="password-hint" :class="password && passwordIssue ? 'text-danger' : 'text-muted'" aria-live="polite">{{ passwordIssue || '新密码至少 8 个字符' }}</span>
            <button v-if="saved.hasPassword" type="button" class="password-action" @click="editPassword(false)">取消修改</button>
          </div>
        </template>
      </template>
      <p v-if="saved.enabled && !saved.listening" role="alert" class="form-note text-danger">监听端口未启动。请检查端口后重新保存。</p>
      <p v-if="saved.listening && changed" class="form-note text-ui-13 text-muted">保存后，已登录的远程设备将断开。</p>
      <p v-if="error" role="alert" class="form-note text-danger">{{ error }}</p>
      <div class="form-actions">
        <el-button type="primary" native-type="submit" :loading="busy" :disabled="!changed || !!passwordIssue">保存设置</el-button>
      </div>
    </form>
    <div v-else-if="error" role="alert">{{ error }} <el-button @click="load">重试</el-button></div>
    <p v-else role="status">正在读取设置…</p>
  </div>
</template>

<style scoped>
.remote-login-form {
  display: grid;
  max-width: 26rem;
  grid-template-columns: 6em minmax(0, 1fr);
  align-items: center;
  gap: 14px 12px;
}
.password-field {
  position: relative;
  min-width: 0;
}
.password-field input {
  padding-right: 36px;
}
.password-field input::placeholder { color: var(--text-3); opacity: 1; }
.password-toggle {
  position: absolute;
  top: 50%;
  right: 6px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition: color 0.16s ease, background-color 0.16s ease;
}
.password-toggle:hover {
  color: var(--text);
  background: var(--surface-2);
}
.password-tools {
  grid-column: 2; margin-top: -8px; display: flex; align-items: baseline; flex-wrap: wrap;
  justify-content: space-between; gap: 4px 8px; font-size: var(--ui-13, 0.875rem);
}
.password-action { color: var(--accent-deep); font-weight: 600; }
.password-action:hover { text-decoration: underline; }
.remote-switch {
  width: 40px; height: 22px; padding: 2px; border-radius: 20px;
  border: 1px solid var(--border-strong); background: var(--surface-3);
}
.remote-switch span { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--text-2); }
.remote-switch[aria-checked="true"] { background: var(--accent); border-color: var(--accent-strong); }
.remote-switch[aria-checked="true"] span { transform: translateX(18px); background: var(--accent-ink); }
.remote-login-form label, .field-label { justify-self: end; font-weight: 600; color: var(--text); }
.remote-login-form input {
  min-width: 0; width: 100%; border: 1px solid var(--border-strong); border-radius: 8px;
  padding: 6px 10px; background: var(--surface); color: var(--text); font: inherit;
}
.remote-login-form input:focus {
  outline: none; border-color: var(--focus-ring); box-shadow: 0 0 0 2px color-mix(in srgb, var(--focus-ring) 22%, transparent);
}
.form-note {
  grid-column: 2;
  margin: 0;
  line-height: 1.5;
}
.form-actions {
  grid-column: 2;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding-top: 4px;
}
</style>
