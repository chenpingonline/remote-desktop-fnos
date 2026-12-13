import { computed, reactive, ref } from "vue";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { fileLimit } from "./local-files";
import { api, ApiError, base } from "./api";

const chunkSize = 1024 * 1024;
const treeLimit = fileLimit;
const entryLimit = 512;
type SourceEntry = { path: string; file?: File };
type StagedEntry = { path: string; directory?: boolean; size: number; sha256?: string };
type Download = StagedEntry & { id: string };
type UploadRow = { id: number; name: string; size: number; bytes: number; state: string; message?: string; job?: string };

type FolderPicker = Window & { showDirectoryPicker?: (options?: { mode: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle> };
type IterableDirectory = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
};

export async function hashFile(file: Blob) {
  const hash = sha256.create();
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    hash.update(new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}

async function scanEntry(entry: FileSystemEntry, output: SourceEntry[]) {
  if (output.length >= entryLimit) throw new Error("一次最多传输 512 个文件和目录");
  const path = entry.fullPath.slice(1);
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    output.push({ path, file });
    return;
  }
  if (entry.isDirectory) {
    output.push({ path });
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    while (true) {
      const children = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!children.length) return;
      for (const child of children) await scanEntry(child, output);
    }
  }
}

export async function droppedTransferEntries(entries: (FileSystemEntry | null)[]): Promise<SourceEntry[]> {
  if (entries.some(entry => !entry)) throw new Error("请使用文件夹选择按钮添加该目录");
  const result: SourceEntry[] = [];
  for (const entry of entries) if (entry) await scanEntry(entry, result);
  return result;
}

export async function pickTransferDirectory(): Promise<SourceEntry[] | undefined> {
  const pick = (window as FolderPicker).showDirectoryPicker;
  if (!pick) return undefined;
  const root = await pick.call(window, { mode: "read" });
  if (typeof (root as IterableDirectory).values !== "function") {
    throw new Error("此浏览器暂无法读取完整目录，请把文件夹拖入桌面");
  }
  const output: SourceEntry[] = [];
  async function walk(handle: FileSystemDirectoryHandle | FileSystemFileHandle, relative: string) {
    if (output.length >= entryLimit) throw new Error("一次最多传输 512 个文件和目录");
    if (handle.kind === "file") {
      output.push({ path: relative, file: await (handle as FileSystemFileHandle).getFile() });
      return;
    }
    output.push({ path: relative });
    for await (const entry of (handle as IterableDirectory).values()) {
      await walk(entry, relative + "/" + entry.name);
    }
  }
  await walk(root, root.name);
  return output;
}

export function selectedTransferEntries(files: File[]): SourceEntry[] {
  return files.map(file => ({ path: file.webkitRelativePath || file.name, file }));
}

async function fetchRange(url: string, offset: number, end: number, size: number) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        credentials: "same-origin", headers: { Range: `bytes=${offset}-${end}` },
        signal: AbortSignal.timeout(15000),
      });
      if (response.status !== 206 || response.headers.get("Content-Range") !== `bytes ${offset}-${end}/${size}`) {
        throw new Error("服务器无法续传该文件");
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== end - offset + 1) throw new Error("下载中断");
      return bytes;
    } catch (error) {
      if (attempt >= 2) throw error;
    }
  }
}

export function useResumableTransfer(connection: () => string | undefined, session: () => string) {
  const uploads = ref<UploadRow[]>([]);
  const received = ref<Download[]>([]);
  const notice = ref("");
  const folderSaving = ref("");
  const folderProgress = ref(0);
  const pickFolder = (window as FolderPicker).showDirectoryPicker;
  const canSaveFolder = typeof pickFolder === "function";
  const pending = new Map<number, SourceEntry[]>();
  let active = true;
  let busy = false;
  let nextID = 0;
  let listRequest = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const route = () => "/file-transfers/" + encodeURIComponent(connection() ?? "");

  const folders = computed(() => [...new Set(received.value
    .filter(item => item.directory || item.path.includes("/"))
    .map(item => item.path.split("/")[0]))]);

  async function refresh() {
    if (!connection()) return;
    const current = ++listRequest;
    try {
      const rows = await api<Download[]>(route() + "/downloads");
      if (active && current === listRequest) received.value = rows;
    } catch (error) {
      if (active && current === listRequest) notice.value = (error as Error).message;
    }
  }

  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh();
    }, 150);
  }

  async function runUpload(row: UploadRow, entries: SourceEntry[]) {
    row.message = undefined;
    row.state = "校验文件";
    try {
      const sorted = [...entries].sort((a, b) => comparePath(a.path, b.path));
      const manifest: StagedEntry[] = [];
      for (const entry of sorted) {
        manifest.push(entry.file
          ? { path: entry.path, size: entry.file.size, sha256: await hashFile(entry.file) }
          : { path: entry.path, size: 0, directory: true });
        if (!active) return;
      }
      const start = await api<{ id: string; offsets: number[]; published?: string }>(
        route() + "/uploads?session=" + encodeURIComponent(session()), "POST", { name: row.name, entries: manifest },
      );
      row.job = start.id;
      const target = route() + "/uploads/" + start.id;
      row.bytes = start.offsets.reduce((sum, n) => sum + n, 0);
      if (start.published !== session()) {
        row.state = "传输中";
        for (const [index, entry] of sorted.entries()) {
          const file = entry.file;
          if (!file) continue;
          let offset = start.offsets[index];
          while (offset < file.size) {
            if (!active) return;
            const chunk = file.slice(offset, offset + chunkSize);
            const result = await api<{ offset: number }>(target + "/" + index + "?offset=" + offset, "PUT", chunk);
            if (result.offset <= offset || result.offset > file.size) throw new Error("请重新获取上传进度后继续");
            row.bytes += result.offset - offset;
            offset = result.offset;
          }
        }
        if (!active) return;
        await api(target + "/publish", "POST", { session: session() });
      }
      row.bytes = row.size;
      row.state = "已上传";
      pending.delete(row.id);
    } catch (error) {
      if (!active) return;
      if (error instanceof ApiError && error.code === "INVALID_TRANSFER") {
        pending.delete(row.id);
        uploads.value = uploads.value.filter(item => item.id !== row.id);
        notice.value = row.name + " 无法上传，" + error.message;
        return;
      }
      row.state = "待续传";
      row.message = (error as Error).message || "上传中断";
    }
  }

  function comparePath(a: string, b: string) {
    // UTF-8 preserves code-point order but JavaScript compares UTF-16 units.
    const left = Array.from(a), right = Array.from(b);
    for (let index = 0; index < Math.min(left.length, right.length); index++) {
      const order = left[index].codePointAt(0)! - right[index].codePointAt(0)!;
      if (order !== 0) return order;
    }
    return left.length - right.length;
  }

  async function pumpUploads() {
    if (busy) return;
    busy = true;
    try {
      while (active) {
        const row = uploads.value.find(item => item.state === "等待中");
        if (!row) break;
        const entries = pending.get(row.id);
        if (entries) await runUpload(row, entries);
      }
    } finally {
      busy = false;
    }
  }

  function enqueue(entries: SourceEntry[]) {
    notice.value = "";
    const groups = new Map<string, SourceEntry[]>();
    for (const entry of entries) {
      const name = entry.path.split("/")[0];
      const group = groups.get(name) ?? [];
      group.push(entry);
      groups.set(name, group);
    }
    for (const [name, group] of groups) {
      const size = group.reduce((sum, entry) => sum + (entry.file?.size ?? 0), 0);
      // A larger file cannot be fixed by retrying. Never retain it as a paused upload.
      if (group.length > entryLimit || size > treeLimit) {
        notice.value = name + " 无法上传，单个文件或文件夹最多 2 GiB，文件夹最多 512 项";
        continue;
      }
      if (uploads.value.length >= 32) {
        const index = uploads.value.findIndex(item => item.state === "已上传");
        if (index < 0) { notice.value = "上传队列已满"; break; }
        uploads.value.splice(index, 1);
      }
      const row = reactive<UploadRow>({
        id: ++nextID, name, state: "等待中", bytes: 0,
        size,
      });
      pending.set(row.id, group);
      uploads.value.push(row);
    }
    void pumpUploads();
  }

  function resume(row: UploadRow) {
    if (!pending.has(row.id)) return;
    row.state = "等待中";
    void pumpUploads();
  }

  async function discard(row: UploadRow) {
    if (row.state !== "待续传") return;
    row.state = "正在清除";
    try {
      if (row.job) await api(route() + "/uploads/" + row.job, "DELETE");
      pending.delete(row.id);
      uploads.value = uploads.value.filter(item => item.id !== row.id);
    } catch (error) {
      row.message = (error as Error).message;
      row.state = "待续传";
    }
  }

  function downloadURL(item: Download) {
    return base + route() + "/downloads/" + item.id;
  }
  async function forget(item: Download) {
    try {
      await api(route() + "/downloads/" + item.id, "DELETE");
      await refresh();
    } catch (error) { notice.value = (error as Error).message; }
  }

  async function saveFolder(name: string) {
    if (!pickFolder || folderSaving.value) return;
    notice.value = "";
    folderSaving.value = name;
    folderProgress.value = 0;
    try {
      // Open the system picker directly within the user's click gesture.
      const destination = await pickFolder.call(window, { mode: "readwrite" });
      const files = new Map<string, Download>();
      for (const item of received.value) {
        if ((item.path === name && item.directory || item.path.startsWith(name + "/")) && !files.has(item.path)) {
          files.set(item.path, item);
        }
      }
      for (const item of files.values()) {
        if (!active) return;
        const segments = item.path.split("/");
        const filename = item.directory ? "" : segments.pop()!;
        let directory = destination;
        for (const segment of segments) directory = await directory.getDirectoryHandle(segment, { create: true });
        if (filename) {
          let handle: FileSystemFileHandle | undefined;
          try { handle = await directory.getFileHandle(filename); }
          catch (error) { if ((error as DOMException).name !== "NotFoundError") throw error; }
          if (handle) {
            const current = await handle.getFile();
            if (current.size !== item.size || !item.sha256 || await hashFile(current) !== item.sha256) {
              throw new Error("目标目录中已有同名文件，请选择其他保存位置");
            }
          } else {
            handle = await directory.getFileHandle(filename, { create: true });
            const writer = await handle.createWritable();
            try {
              for (let offset = 0; offset < item.size; offset += chunkSize) {
                if (!active) throw new Error("下载中断");
                const end = Math.min(offset + chunkSize, item.size) - 1;
                await writer.write(await fetchRange(downloadURL(item), offset, end, item.size));
              }
              await writer.close();
            } catch (error) {
              await writer.abort().catch(() => {});
              await directory.removeEntry(filename).catch(() => {});
              throw error;
            }
          }
        }
        folderProgress.value++;
      }
      notice.value = "文件夹已保存";
    } catch (error) {
      if ((error as DOMException).name !== "AbortError") notice.value = (error as Error).message;
    } finally {
      folderSaving.value = "";
    }
  }

  function dispose() {
    active = false;
    clearTimeout(refreshTimer);
    pending.clear();
  }

  return { uploads, received, notice, folders, canSaveFolder, folderSaving, folderProgress,
    enqueue, resume, discard, refresh, scheduleRefresh, downloadURL, forget, saveFolder, dispose };
}
