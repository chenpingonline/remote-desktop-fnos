import { ref } from "vue";
import { api } from "./api";
import type { Download } from "./resumable-transfer";

type RemoteFile = { name: string; size: number; directory: boolean; index: number; staged?: string };
type Selection = number | "all";

// The list belongs to this desktop. Only cross-session paste uses the shared
// clipboard offer. Neither copying nor opening the panel requests file bytes.
export function useRemoteFiles(session: () => string, send: (command: string, fail: () => void) => void) {
  const files = ref<RemoteFile[]>([]);
  const busy = ref<Selection>();
  const progress = ref(0);
  const notice = ref("");
  let id = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish: ((token?: string) => void) | undefined;
  let pasteToken: string | undefined;

  function settle(token?: string) {
    clearTimeout(timer);
    busy.value = undefined;
    finish?.(token);
    finish = undefined;
  }

  function reset(reason = "") {
    settle();
    id = "";
    files.value = [];
    pasteToken = undefined;
    notice.value = reason;
  }

  function announce(message: string) {
    const [header, ...rows] = message.split("\n");
    const key = /^offer:([a-f0-9]{32})$/.exec(header)?.[1];
    if (!key || !rows.length || rows.length > 512) return;
    const list: RemoteFile[] = [];
    for (const [index, row] of rows.entries()) {
      const colon = row.indexOf(":");
      const size = Number(row.slice(0, colon));
      const path = row.slice(colon + 1).replaceAll("\\", "/");
      const directory = path.endsWith("/");
      const name = directory ? path.slice(0, -1) : path;
      if (colon < 1 || !Number.isSafeInteger(size) || size < 0 || !name) return;
      if (name.includes("/")) {
        const root = list.find(file => file.directory && name.startsWith(file.name + "/"));
        if (!root) return;
        root.size += size;
      } else list.push({ name, size, directory, index });
    }
    reset();
    id = key;
    files.value = list;
    return () => key === id ? request("all") : undefined;
  }

  function deadline() {
    clearTimeout(timer);
    timer = setTimeout(() => reset("读取超时，请重新复制文件。"), 300000);
  }

  function request(index: Selection): Promise<string | undefined> {
    if (index === "all" && pasteToken) return Promise.resolve(pasteToken);
    if (!id || busy.value !== undefined) return Promise.resolve(undefined);
    busy.value = index;
    notice.value = "";
    progress.value = 0;
    return new Promise(resolve => {
      finish = resolve;
      deadline();
      const fail = () => {
        if (finish === resolve) reset("读取失败，请重新复制文件。");
      };
      try { send("fetch:" + id + ":" + index, fail); }
      catch { fail(); }
    });
  }

  function receive(message: string) {
    if (busy.value === undefined) return;
    if (message === "unavailable") {
      reset("文件已失效，请重新复制。");
    } else if (busy.value === "all" && /^[0-9a-f]{32}$/.test(message)) {
      pasteToken = session() + "/" + message;
      settle(pasteToken);
    } else {
      const [event, key, index, value] = message.split(":");
      if (key !== id) return;
      if (busy.value === "all") {
        if (event === "progress") deadline();
        return;
      }
      const file = files.value.find(item => item.index === busy.value);
      if (!file) return;
      if (event === "progress" && file.directory) { deadline(); return; }
      if (index !== String(busy.value)) return;
      if (event === "download" && /^[0-9a-f]{32}$/.test(value)) settle(value);
      if (event === "progress" && Number(value) > 0) {
        deadline();
        progress.value = Math.min(99, Math.floor(100 * Number(value) / file.size));
      }
    }
  }

  async function download(index: number): Promise<Download | undefined> {
    const file = files.value.find(item => item.index === index);
    if (!file || busy.value !== undefined) return;
    const token = await request(index);
    if (!token || !files.value.includes(file)) return;
    busy.value = index;
    try {
      const item = await api<Download>("/sessions/" + encodeURIComponent(session()) + "/clipboard-downloads/" + token, "POST");
      file.staged = item.id;
      return item;
    } catch (error) {
      notice.value = (error as Error).message;
    } finally {
      if (files.value.includes(file)) busy.value = undefined;
    }
  }

  return { files, busy, progress, notice, reset, announce, receive, download };
}
