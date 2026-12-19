import { api } from "./api";
import { fileLimit } from "./local-files";
import { hashFile, selectedTransferEntries, type SourceEntry } from "./resumable-transfer";

type Upload = { id: string; offset: number; token?: string };
type Manifest = { name: string; size: number; directory?: boolean }[];
export type StationFile = { id: string; name: string; size: number; token: string; expires: string; files: Manifest; digest?: string; expected?: string; received?: number };
export type LocalBatch = File[] | SourceEntry[];
const chunkSize = 1024 * 1024;

// webkitdirectory omits parent entries. Reconstruct them before serializing
// so a picker and a dropped tree have the same paths and content order.
export function batchEntries(batch: LocalBatch): SourceEntry[] {
  const entries = batch[0] instanceof File ? selectedTransferEntries(batch as File[]) : batch as SourceEntry[];
  if (!entries.some(e => !e.file || e.path.includes("/"))) return entries;
  const tree = new Map<string, SourceEntry>();
  for (const entry of entries) {
    const path = entry.path;
    if (!path || path.length >= 260) throw new Error("Windows 文件路径过长，请缩短文件夹或文件名");
    for (let pos = path.indexOf("/"); pos >= 0; pos = path.indexOf("/", pos + 1)) {
      const parent = path.slice(0, pos);
      if (!tree.has(parent)) tree.set(parent, { path: parent });
    }
    if (tree.has(path) && (entry.file || tree.get(path)?.file)) throw new Error("目录内有重名文件");
    tree.set(path, entry);
    if (tree.size > 512) throw new Error("一次最多传输 512 个文件和目录");
  }
  return [...tree.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export async function uploadClipboardFiles(route: string, entries: SourceEntry[], items: StationFile[],
  progress: (percent: number) => void, active: () => boolean, resume?: StationFile) {
  const files = entries.flatMap(e => e.file ? [e.file] : []);
  if (entries.length > 512 || entries.filter(e => !e.path.includes("/")).length > 64 ||
    files.reduce((total, file) => total + file.size, 0) > fileLimit)
    throw new Error("每批最多 64 个顶层项目、共 512 项和 2 GiB");
  const contents = files.length === 1 ? files[0] : new Blob(files);
  const manifest: Manifest = entries.map(({ path, file }) => file
    ? { name: path, size: file.size } : { name: path, size: 0, directory: true });
  const digest = await hashFile(contents);
  if (!active()) return;
  const matches = (item: StationFile) => item.files.length === manifest.length &&
    item.files.every(({ name, size, directory }, i) => name === manifest[i].name &&
      size === manifest[i].size && !!directory === !!manifest[i].directory);
  if (resume && (!matches(resume) || digest !== resume.expected))
    throw new Error("内容与待续传任务不一致，请重新选择原文件或文件夹");
  const existing = items.find(item => item.digest === digest && matches(item) && Date.parse(item.expires) > Date.now());
  if (existing) return existing.token;
  let upload = await api<Upload>(route, "POST", { files: manifest, digest });
  const target = route + "/" + upload.id;
  while (upload.offset < contents.size) {
    if (!active()) return;
    const offset = upload.offset;
    progress(Math.floor(100 * offset / contents.size));
    const body = contents.slice(offset, offset + chunkSize);
    upload = await api<Upload>(target + "?offset=" + offset, "PUT", body);
    if (upload.offset < offset + body.size || upload.offset > contents.size)
      throw new Error("文件传输中断，请重试");
  }
  if (!upload.token) throw new Error("文件未传完，请重试");
  if (active()) progress(100);
  return upload.token;
}
