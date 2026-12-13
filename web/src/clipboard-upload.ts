import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { fileLimit } from "./local-files";
import { api } from "./api";

type Upload = { id: string; offset: number; token?: string };
const chunkSize = 1024 * 1024;

export function fileManifest(files: File[]) {
  return files.map(file => ({ name: file.name, size: file.size }));
}

export async function uploadClipboardFiles(route: string, files: File[],
  progress: (percent: number) => void, active: () => boolean, fingerprint = false) {
  if (files.length > 64 || files.reduce((total, file) => total + file.size, 0) > fileLimit)
    throw new Error("每次最多粘贴 64 个普通文件，合计 2 GiB");
  const contents = files.length === 1 ? files[0] : new Blob(files);
  const hash = fingerprint ? sha256.create() : undefined;
  let upload = await api<Upload>(route, "POST", { files: fileManifest(files) });
  const target = route + "/" + upload.id;
  while (upload.offset < contents.size) {
    if (!active()) return;
    const offset = upload.offset;
    let body = contents.slice(offset, offset + chunkSize);
    // Hash the exact bytes sent. Finder may return a new File on every paste.
    if (hash) {
      const bytes = await body.arrayBuffer();
      hash.update(new Uint8Array(bytes));
      body = new Blob([bytes]);
    }
    if (!active()) return;
    upload = await api<Upload>(target + "?offset=" + offset, "PUT", body);
    if (upload.offset !== offset + body.size) throw new Error("文件传输中断，请重试");
    if (active()) progress(Math.floor(100 * upload.offset / contents.size));
  }
  if (!upload.token) throw new Error("文件未传完，请重试");
  return { token: upload.token, digest: hash ? bytesToHex(hash.digest()) : "" };
}
