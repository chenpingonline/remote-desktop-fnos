import { ref } from "vue";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import { api, base } from "./api";

const chunkSize = 1024 * 1024;

const entryLimit = 512;
export type SourceEntry = { path: string; file?: File };
type StagedEntry = { path: string; directory?: boolean; size: number; sha256?: string };
export type Download = StagedEntry & { id: string; folder?: boolean };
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
  let root: FileSystemDirectoryHandle;
  try { root = await pick.call(window, { mode: "read" }); }
  catch (error) {
    if ((error as DOMException).name === "SecurityError") return undefined;
    throw error;
  }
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

type Member = { name: string; directory?: boolean; size: number; offset: number; sha256: string };

export function useDownloads(connection: () => string | undefined) {
  const received = ref<Download[]>([]);
  const notice = ref("");
  const folderSaving = ref("");
  const folderProgress = ref(0);
  const pickFolder = (window as FolderPicker).showDirectoryPicker;
  const canSaveFolder = typeof pickFolder === "function";
  let active = true;
  let listRequest = 0;
  const route = () => "/file-transfers/" + encodeURIComponent(connection() ?? "") + "/downloads";
  const downloadURL = (item: Download) => base + route() + "/" + item.id;

  async function refresh() {
    if (!connection()) return;
    const current = ++listRequest;
    try {
      const rows = await api<Download[]>(route());
      if (active && current === listRequest && Array.isArray(rows)) received.value = rows;
    } catch (error) {
      if (active && current === listRequest) notice.value = (error as Error).message;
    }
  }

  async function forget(item: Download) {
    try {
      await api(route() + "/" + item.id, "DELETE");
      await refresh();
    } catch (error) { notice.value = (error as Error).message; }
  }

  async function saveFolder(source: Download | (() => Promise<Download | undefined>)) {
    if (!pickFolder || folderSaving.value) return;
    notice.value = "";
    folderSaving.value = typeof source === "function" ? "select" : source.id;
    folderProgress.value = 0;
    try {
      const destination = await pickFolder.call(window, { mode: "readwrite" });
      if (!active) return;
      const item = typeof source === "function" ? await source() : source;
      if (!item || !active) return;
      folderSaving.value = item.id;
      const files = await api<Member[]>(route() + "/" + item.id + "?members=1");
      for (const member of files) {
        if (!active) return;
        const segments = member.name.split("/");
        const filename = member.directory ? "" : segments.pop()!;
        let directory = destination;
        for (const segment of segments) directory = await directory.getDirectoryHandle(segment, { create: true });
        if (filename) {
          let handle: FileSystemFileHandle | undefined;
          try { handle = await directory.getFileHandle(filename); }
          catch (error) { if ((error as DOMException).name !== "NotFoundError") throw error; }
          if (handle) {
            const current = await handle.getFile();
            if (current.size !== member.size || await hashFile(current) !== member.sha256)
              throw new Error("目标目录中有不同的同名文件，请选择其他保存位置");
          } else {
            handle = await directory.getFileHandle(filename, { create: true });
            const writer = await handle.createWritable();
            try {
              const hash = sha256.create();
              for (let pos = 0; pos < member.size; pos += chunkSize) {
                if (!active) throw new Error("下载中断");
                const end = Math.min(pos + chunkSize, member.size) - 1;
                const bytes = await fetchRange(downloadURL(item), member.offset + pos, member.offset + end, item.size);
                hash.update(new Uint8Array(bytes));
                await writer.write(bytes);
              }
              if (bytesToHex(hash.digest()) !== member.sha256) throw new Error("下载校验失败");
              await writer.close();
            } catch (error) {
              await writer.abort().catch(() => {});
              if (!(await handle.getFile()).size) await directory.removeEntry(filename).catch(() => {});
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
  return { received, notice, canSaveFolder, folderSaving, folderProgress, refresh, forget, saveFolder,
    downloadURL, dispose() { active = false; } };
}
