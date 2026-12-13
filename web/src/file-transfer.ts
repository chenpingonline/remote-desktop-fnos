import { ref, reactive } from "vue";
import { fileLimit } from "./local-files";

const uploadChunk = 6048;
const maxItems = 32;
const maxWaitingDownloads = 2;
const fileMIME = "application/octet-stream;size=";
type TransferState = "等待中" | "传输中" | "已上传" | "可下载" | "已开始下载" | "失败";
type Transfer = {
  id: number;
  name: string;
  direction: "上传" | "下载";
  size: number;
  bytes: number;
  state: TransferState;
  message?: string;
  blob?: Blob;
};
type StreamStatus = { isError(): boolean; message: string };
type UploadStream = {
  onack: ((status: StreamStatus) => void) | null;
  sendBlob(data: string): void;
  sendEnd(): void;
};
type DownloadStream = {
  onblob: ((data: string) => void) | null;
  onend: (() => void) | null;
  sendAck(message: string, code: number): void;
};
type TransferClient = { createFileStream(mime: string, name: string): UploadStream };

function validName(name: string) {
  return !!name && new TextEncoder().encode(name).length <= 240
    && !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !/[. ]$/.test(name)
    && !/^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³]) *($|\.)/i.test(name);
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes >= 1024 ** 3) return `${Number((bytes / 1024 ** 3).toFixed(2))} GiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function useFileTransfer() {
  const rows = ref<Transfer[]>([]);
  const notice = ref("");
  const uploadAvailable = ref(true);
  const queue: { row: Transfer; file: File }[] = [];
  const downloads = new Map<number, () => void>();
  let serial = 0;
  let processing = false;
  let stopUpload: (() => void) | undefined;

  function add(name: string, size: number, direction: Transfer["direction"]) {
    if (rows.value.length >= maxItems) {
      const oldest = rows.value.findIndex(row => ["已上传", "已开始下载", "失败"].includes(row.state));
      if (oldest === -1) return;
      rows.value.splice(oldest, 1);
    }
    const row = reactive<Transfer>({ id: ++serial, name, size, direction, bytes: 0, state: "等待中" });
    rows.value.push(row);
    return row;
  }

  async function upload(client: TransferClient, file: File, row: Transfer) {
    const stream = client.createFileStream(fileMIME + file.size, file.name);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let rejectAck: ((error: Error) => void) | undefined;
    function close() {
      if (stopped) return;
      stopped = true;
      stream.onack = null;
      stream.sendEnd();
    }
    function acknowledge() {
      return new Promise<void>((resolve, reject) => {
        rejectAck = reject;
        timer = setTimeout(() => {
          uploadAvailable.value = false;
          close();
          reject(new Error("远端响应超时，请重连后再上传"));
        }, 15000);
        stream.onack = status => {
          clearTimeout(timer);
          rejectAck = undefined;
          if (status.isError()) {
            close();
            reject(new Error(row.bytes ? "写入失败，可能已达到传输盘上限" : "无法写入传输盘，请检查是否有同名文件或已达到上限"));
          } else resolve();
        };
      });
    }
    stopUpload = () => {
      clearTimeout(timer);
      rejectAck?.(new Error("连接已中断"));
      close();
    };
    try {
      await acknowledge();
      for (let offset = 0; offset < file.size; offset += uploadChunk) {
        const bytes = new Uint8Array(await file.slice(offset, offset + uploadChunk).arrayBuffer());
        if (stopped) throw new Error("连接已中断");
        const ack = acknowledge();
        stream.sendBlob(btoa(String.fromCharCode(...bytes)));
        await ack;
        row.bytes += bytes.length;
      }
      row.state = "已上传";
    } finally {
      clearTimeout(timer!);
      close();
      stopUpload = undefined;
    }
  }

  async function enqueue(client: TransferClient, files: File[]) {
    notice.value = files.length > maxItems ? "每次最多加入 32 个文件" : "";
    for (const file of files.slice(0, maxItems)) {
      const row = add(file.name, file.size, "上传");
      if (!row) { notice.value = "传输队列已满"; break; }
      if (!validName(file.name) || file.size > fileLimit) {
        row.state = "失败";
        row.message = file.size > fileLimit ? "单个文件最多 2 GiB" : "文件名不适用于远端传输盘";
        continue;
      }
      queue.push({ row, file });
    }
    if (processing) return;
    processing = true;
    try {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { row, file } = next;
        row.state = "传输中";
        try {
          if (!uploadAvailable.value) throw new Error("请重连后再上传");
          await upload(client, file, row);
        } catch (error) {
          row.state = "失败";
          row.message = (error as Error).message || "上传中断";
        }
      }
    } finally { processing = false; }
  }

  function receive(stream: DownloadStream, mime: string, name: string) {
    const sizeText = mime.startsWith(fileMIME) ? mime.slice(fileMIME.length) : "";
    const size = Number(sizeText);
    const waiting = rows.value.filter(row => row.direction === "下载" && ["传输中", "可下载"].includes(row.state)).length;
    if (!/^\d+$/.test(sizeText) || size > fileLimit || waiting >= maxWaitingDownloads) {
      notice.value = waiting >= maxWaitingDownloads ? "请先保存面板中的文件，再从远端发送" : "无法接收此文件，单个文件最多 2 GiB";
      stream.sendAck("Download unavailable", 0x0100);
      return;
    }
    const row = add(name.split(/[\\/]/).pop() || "下载文件", size, "下载");
    if (!row) {
      stream.sendAck("Download queue full", 0x0100);
      return;
    }
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    row.state = "传输中";
    let timer: ReturnType<typeof setTimeout>;
    function finish(error?: string) {
      clearTimeout(timer);
      stream.onblob = stream.onend = null;
      downloads.delete(row!.id);
      if (error) {
        row!.state = "失败";
        row!.message = error;
      } else {
        row!.blob = new Blob(chunks, { type: "application/octet-stream" });
        row!.state = "可下载";
      }
      chunks.length = 0;
    }
    function waitForData() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stream.sendAck("Download timed out", 0x0100);
        finish("接收超时，请从远端重新发送");
      }, 15000);
      stream.sendAck("OK", 0);
    }
    downloads.set(row.id, () => finish("连接已中断"));
    stream.onblob = encoded => {
      try {
        const decoded = atob(encoded);
        if (!decoded.length || row.bytes + decoded.length > size) throw new Error();
        chunks.push(Uint8Array.from(decoded, char => char.charCodeAt(0)));
        row.bytes += decoded.length;
        waitForData();
      } catch {
        stream.sendAck("Invalid file data", 0x0100);
        finish("收到的文件大小不符，请重新发送");
      }
    };
    stream.onend = () => finish(row.bytes === size ? undefined : "文件接收不完整，请重新发送");
    waitForData();
  }

  function save(row: Transfer) {
    if (!row.blob) return;
    const url = URL.createObjectURL(row.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = row.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    row.blob = undefined;
    row.state = "已开始下载";
  }

  function disconnect() {
    stopUpload?.();
    for (const { row } of queue.splice(0)) {
      row.state = "失败";
      row.message = "连接已中断";
    }
    for (const finish of downloads.values()) finish();
  }

  return { rows, notice, uploadAvailable, enqueue, receive, save, disconnect };
}
