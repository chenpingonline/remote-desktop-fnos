<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { MessageSquare, RefreshCw } from "lucide-vue-next";
import { api, ApiError, reasonLabels, reasons } from "../api";
import { backend, state } from "../stores/app";
import { toast } from "../stores/ui";
import { formatDateTime } from "../utils/format";

interface AuditEvent { connectionId?: string; id: string; action: string; objectId: string; createdAt: string }
const fields = [
  { key: "perUserLimit", label: "每人会话上限", max: 8 },
  { key: "totalLimit", label: "全局会话上限", max: 16 },
  { key: "idleTimeoutMinutes", label: "空闲超时", suffix: "分钟", max: 120 },
  { key: "maxDurationHours", label: "最长时长", suffix: "小时", max: 24 },
] as const;
type Limits = Record<(typeof fields)[number]["key"] | "version", number>;
const draft = ref<Limits>({ ...backend.limits });
const summary = computed(() => backend.user?.admin ? backend.limits : backend.capabilities);
const changed = computed(() => fields.some(f => draft.value[f.key] !== backend.limits?.[f.key]));
const valid = computed(() => fields.every(f => Number.isInteger(draft.value[f.key]) &&
  draft.value[f.key] >= 1 && draft.value[f.key] <= f.max) && draft.value.totalLimit >= draft.value.perUserLimit);
const checking = ref(false), saving = ref(false), checkError = ref("");
const engine = computed(() => backend.capabilities.engineReachable);
async function checkEngine() {
  checking.value = true;
  checkError.value = "";
  try { backend.capabilities = await api("/capabilities"); }
  catch (e) { checkError.value = (e as Error).message; }
  finally { checking.value = false; }
}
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

const issues = ref<AuditEvent[]>([]), loadingIssues = ref(true), issueError = ref("");
const older = ref<AuditEvent[]>([]), atEnd = ref(false), loadingMore = ref(false);
const events = computed<AuditEvent[]>(() => [...backend.audit, ...older.value]);
const newest = computed(() => backend.audit[0]?.id);
let issueRequest = 0;
async function loadIssues() {
  const request = ++issueRequest;
  issueError.value = "";
  try {
    const data = await api<{items: AuditEvent[]}>("/audit-events?filter=issues&limit=5");
    if (request === issueRequest) issues.value = data.items;
  } catch (e) {
    if (request === issueRequest) issueError.value = (e as Error).message;
  } finally { if (request === issueRequest) loadingIssues.value = false; }
}
watch(newest, () => {
  older.value = [];
  atEnd.value = backend.audit.length < 50;
  void loadIssues();
}, { immediate: true });
async function loadMore() {
  const first = newest.value;
  loadingMore.value = true;
  try {
    const data = await api<{items: AuditEvent[]}>(`/audit-events?limit=50&offset=${events.value.length}`);
    if (first !== newest.value) return;
    const ids = new Set(events.value.map(e => e.id));
    older.value.push(...data.items.filter(e => !ids.has(e.id)));
    atEnd.value = data.items.length < 50;
  } catch (e) { toast((e as Error).message, { tone: "danger" }); }
  finally { loadingMore.value = false; }
}
const actions: Record<string,string> = {
  SESSION_CREATED: "创建会话", SESSION_ENGINE_RESTART: "桌面引擎重启",
  SAVE_connections: "保存连接", DELETE_connections: "删除连接",
  SAVE_credentials: "保存凭据", DELETE_credentials: "删除凭据",
  SAVE_groups: "保存分组", DELETE_groups: "删除分组",
  UPDATE_LIMITS: "修改会话限制", UPDATE_REMOTE_LOGIN: "修改远程登录设置",
  RDP_LEGACY_CONFIRMED: "已确认本次旧式 RDP 连接",
  CERTIFICATE_TRUST_SAVED: "信任桌面证书", CERTIFICATE_TRUST_REVOKED: "撤销证书信任",
  WAKE_FAILED: "唤醒包发送失败", WAKE_SENT: "已发送唤醒包",
};
function code(e: AuditEvent) { return e.action.replace(/^SESSION_/, ""); }
function title(e: AuditEvent) { return actions[e.action] || reasonLabels[code(e)] || e.action; }
function detail(e: AuditEvent) {
  if (e.action === "WAKE_FAILED") return "请检查连接的 MAC 地址、广播地址和 NAS 网络。";
  if (e.action === "SESSION_ENGINE_RESTART") return "桌面引擎已重启，请重新连接。";
  if (code(e) === "UPSTREAM_DISCONNECTED") return "请检查网络和目标电脑的远程桌面服务，然后重新连接。";
  return reasons[code(e)] || "请检查连接配置后重试。";
}
function target(e: AuditEvent) {
  if (e.action.startsWith("SESSION_")) return e.connectionId ? state.connections.find(c => c.id === e.connectionId)?.name || "已删除的连接" : undefined;
  return state.connections.find(c => c.id === e.objectId)?.name;
}
</script>

<template>
  <div class="diagnostics space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="flex items-center gap-2 text-sm font-semibold" role="status">
        <span aria-hidden="true" class="h-2 w-2 rounded-full" :class="checkError || engine === undefined ? 'bg-faint' : engine ? 'bg-success' : 'bg-danger'"></span>
        {{ checkError || engine === undefined ? '桌面引擎状态未知' : engine ? '桌面引擎可连接' : '桌面引擎不可达' }}
      </h2>
      <div class="ml-auto flex items-center">
        <a class="el-button" href="https://club.fnnas.com/forum.php?mod=viewthread&amp;tid=78336" target="_blank" rel="noopener noreferrer">
          <MessageSquare aria-hidden="true" :size="14" class="mr-1" />问题反馈
        </a>
        <el-button :loading="checking" @click="checkEngine">
          <RefreshCw v-if="!checking" :size="14" class="mr-1" />重新检测
        </el-button>
      </div>
    </div>
    <p v-if="checkError || engine === false" class="text-ui-13 text-muted">{{ checkError || '请在飞牛应用中心确认远程桌面正在运行，再重新检测。' }}</p>

    <section class="border-t border-line pt-4">
      <h2 class="mb-2 text-sm font-bold">最近异常</h2>
      <p v-if="issueError" role="alert">{{ issueError }} <el-button @click="loadIssues">重试</el-button></p>
      <p v-else-if="loadingIssues || !issues.length" class="text-ui-13 text-muted">{{ loadingIssues ? '正在读取…' : '暂无异常记录' }}</p>
      <details v-else v-for="e in issues" :key="e.id" class="diag-event">
        <summary><time>{{ formatDateTime(e.createdAt) }}</time> <strong v-if="target(e)">{{ target(e) }}</strong> {{ title(e) }}</summary>
        <p class="mt-2 text-muted">{{ detail(e) }}</p>
        <code class="text-faint">{{ code(e) }}</code>
      </details>
      <details class="mt-3">
        <summary class="cursor-pointer text-ui-13 font-semibold">全部操作</summary>
        <ul class="operations mt-2 text-ui-13">
          <li v-for="e in events" :key="e.id"><time>{{ formatDateTime(e.createdAt) }}</time><span>{{ title(e) }} <span class="text-muted">{{ target(e) }}</span></span></li>
        </ul>
        <p v-if="!events.length" class="text-ui-13 text-muted">暂无操作记录</p>
        <el-button v-if="!atEnd" :loading="loadingMore" @click="loadMore">加载更多</el-button>
      </details>
    </section>

    <details v-if="summary" class="border-t border-line pt-4">
      <summary class="cursor-pointer text-sm font-bold">会话限制
        <span class="ml-2 inline-block text-ui-13 font-normal text-muted">每人 {{ summary.perUserLimit }} 个，全局 {{ summary.totalLimit }} 个 · 空闲 {{ summary.idleTimeoutMinutes }} 分钟断开，最长 {{ summary.maxDurationHours }} 小时</span>
      </summary>
      <form v-if="backend.user?.admin" class="limits-form mt-4" @submit.prevent="saveLimits">
        <div v-for="f in fields" :key="f.key" class="limit-field">
          <label :for="'limit-'+f.key">{{ f.label }}</label>
          <el-input-number :id="'limit-'+f.key" v-model="draft[f.key]" :min="f.key === 'totalLimit' ? draft.perUserLimit : 1"
            :max="f.max" :precision="0" controls-position="right" :disabled="saving">
            <template v-if="'suffix' in f" #suffix>{{ f.suffix }}</template>
          </el-input-number>
        </div>
        <el-button class="col-span-full justify-self-end" native-type="submit" type="primary" :disabled="!changed || !valid" :loading="saving">保存设置</el-button>
      </form>
      <p v-else class="mt-3 text-ui-13 text-muted">仅飞牛管理员可调整会话限制。</p>
    </details>
  </div>
</template>

<style scoped>
.diagnostics { container-type: inline-size; }
.diag-event { padding: 9px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.diag-event summary { cursor: pointer; }
.diag-event strong { margin-right: 6px; }
time { color: var(--text-3); font-variant-numeric: tabular-nums; margin-right: 8px; }
.operations { max-height: 20rem; overflow: auto; }
.operations li { display: flex; flex-wrap: wrap; gap: 4px; padding: 7px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.limits-form { display: grid; max-width: 40rem; gap: 14px 36px; }
.limit-field { display: grid; align-items: center; grid-template-columns: 6em minmax(0, 1fr); gap: 8px; }
.limit-field label { justify-self: end; color: var(--text); font-weight: 600; }
.limit-field .el-input-number { width: 100%; min-width: 0; }
@container (min-width: 550px) { .limits-form { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
