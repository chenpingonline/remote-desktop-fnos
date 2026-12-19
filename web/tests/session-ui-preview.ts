// Local visual review only. Not included in the production Vite build.
import { createApp, h, nextTick } from 'vue';
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { StationFile } from "../src/clipboard-upload";
import Desktop from '../src/Desktop.vue';
import Guacamole from '../src/vendor/guacamole.js';
import '@fontsource-variable/manrope';
import '../src/assets/main.css';
import '../src/assets/native-desktop.css';
document.documentElement.dataset.density = 'compact';
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'light';
const encode = (...parts: (string | number)[]) => parts.map(p => `${Array.from(String(p)).length}.${p}`).join(',') + ';';
const workspacePreview = new URLSearchParams(location.search).has('workspace');
const filePreview = new URLSearchParams(location.search).has('files');
const fileMime = 'application/x-fnos-rdp-files';
const textPreview = new URLSearchParams(location.search).has('text-clipboard');
const holdTextAcknowledgements = new URLSearchParams(location.search).has('hold-text-acks');
const textTrace: string[] = [];
(window as any).__textTrace = textTrace;
const uploadedFiles: { name: string; size: string; data: string }[] = [];
(window as any).__uploadedFiles = uploadedFiles;
const fileTrace: string[] = [];
(window as any).__fileTrace = fileTrace;
const previewParams = new URLSearchParams(location.search);
const mockConnections = ['台式电脑', 'MacBook Pro', '测试服务器'].map((name, i) => ({ id: `preview-${i}`, name, protocol: previewParams.has('rdp') ? 'rdp' : 'vnc', targetOs: 'windows', host: '127.0.0.1', port: 5900, credentialId: previewParams.has('temporary-login') ? '' : 'saved', settings: { clipboard: 'text', fileClipboard: filePreview, fileTransfer: previewParams.has("transfer-enabled"), rdpDualScreen: previewParams.has("dual") } }));
const deletedSessions: string[] = [];
(window as any).__deletedSessions = deletedSessions;
const createdSessions: any[] = [];
(window as any).__createdSessions = createdSessions;
const interruptedSessions = new Set<string>();
(window as any).__interruptSession = (id: string) => interruptedSessions.add(id);
let sessionCounter = 0;
const transferCalls: string[] = [];
(window as any).__transferCalls = transferCalls;

let interruptTransfer = previewParams.has("interrupt-upload");
const savedDownloads: any[] = [];
const transferMock = previewParams.has("resumable");
const stationItems = new Map<string, StationFile & { offset: number; source?: string }>();
let stationSerial = 0;
let stationSettings = { fileMiB: 2048, totalMiB: 4096, maxFiles: 64, keepHours: 24 };
const hashes = new Map<string, ReturnType<typeof sha256.create>>();

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (workspacePreview && url.includes('/api/v1/')) {
    const path = new URL(url, location.origin).pathname.split('/api/v1/')[1];
    let data: any = { items: [] };
    if (filePreview && path === "file-station" && init?.method === "POST") {
      const { files = [{ name: "报告.pdf", size: 512 }, { name: "示例.txt", size: 3 }], source, digest } = JSON.parse(String(init.body));
      const existing = Array.from(stationItems.values()).find(item => source ? item.source === source :
        digest && item.expected === digest && JSON.stringify(item.files) === JSON.stringify(files));
      if (existing) data = existing;
      else {
        const id = (++stationSerial).toString(16).padStart(32, "0");
        const size = files.reduce((total: number, file: File) => total + file.size, 0);
        const roots = files.filter((f: File) => !f.name.includes("/"));
        const name = files[0].name + (roots.length > 1 ? " 等 " + roots.length + " 个文件" : "");
        data = { files, source, expected: digest, name, size, id, offset: 0, token: size && !source ? "" : "d".repeat(64) + "/" + id,
          expires: new Date(Date.now() + stationSettings.keepHours * 3600000).toISOString() };
        if (!source && size) hashes.set(id, sha256.create());
        if (!source && !size) data.digest = bytesToHex(sha256(new Uint8Array()));
        stationItems.set(id, data);
        fileTrace.push("station:" + files.map((file: File) => file.name).join(","));
      }
    } else if (filePreview && path === "file-station") {
      data = {pending: Array.from(stationItems.values()).filter(item => !item.token), items: Array.from(stationItems.values()).filter(item => item.token), settings: stationSettings};
    } else if (filePreview && path === "file-station/settings" && init?.method === "PUT") {
      stationSettings = JSON.parse(String(init.body));
      data = stationSettings;
    } else if (filePreview && path.startsWith("file-station/")) {
      const id = path.split("/")[1];
      if (init?.method === "DELETE") stationItems.delete(id);
      else {
        (window as any).__clipboardUploadsStarted = ((window as any).__clipboardUploadsStarted ?? 0) + 1;
        const delay = Number(previewParams.get("clipboard-upload-delay"));
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        (window as any).__clipboardUploadsFinished = ((window as any).__clipboardUploadsFinished ?? 0) + 1;
        data = stationItems.get(id);
        const body = init!.body as Blob;
        hashes.get(id)!.update(new Uint8Array(await body.arrayBuffer()));
        if (previewParams.has("interrupt-upload")) transferCalls.push("chunk:" + new URL(url, location.origin).searchParams.get("offset"));
        data.offset += body.size;
        data.received = data.offset;
        if (data.offset === data.size) {
          data.token = "d".repeat(64) + "/" + id;
          data.digest = bytesToHex(hashes.get(id)!.digest());
          hashes.delete(id);
        }
        if (interruptTransfer) {
          interruptTransfer = false;
          throw new TypeError("Simulated response lost after commit");
        }
      }
    } else if (path === "capabilities") {
      data = { fileTransfer: true, diskMappingNotice: previewParams.has("legacy-fnos")
        ? "磁盘映射需要 fnOS 1.2.0401 或更高版本，请升级飞牛系统后再使用。" : "" };
    } else if (path === "disk-folders") {
      if (previewParams.has("legacy-fnos")) fileTrace.push("unexpected-disk-request");
      const paths = previewParams.has("no-disks") ? [] : ["/vol1/1000/工作资料", "/vol1/1000/文档"];
      data = { paths, writable: previewParams.has("ordinary") ? [] : paths };
    } else if (path.includes("/clipboard-downloads/")) {
      if (previewParams.has("incomplete")) return new Response(JSON.stringify({ error: { message: "文件接收不完整，请重新发送" } }), {status: 404});
      data = { id: "c".repeat(64), path: previewParams.has("copy-folder") ? "资料.zip" : "示例.txt", size: 3, folder: previewParams.has("copy-folder") };
      savedDownloads.push(data);
    } else if (path.startsWith("file-transfers/")) {
      if (init?.method === "DELETE") savedDownloads.length = 0;
      if (url.includes("?members=1")) {
        data = [{ name: "资料", directory: true }, { name: "资料/空目录", directory: true },
          { name: "资料/示例.txt", size: 3, offset: 0, sha256: "3608bca1e44ea6c4d268eb6db02260269892c0b42b86bbf1e77a6fa16c3c9282" }];
      } else if (new Headers(init?.headers).get("Range") === "bytes=0-2") {
        transferCalls.push("range:0-2");
        return new Response("xyz", { status: 206, headers: { "Content-Range": "bytes 0-2/3" } });
      } else data = savedDownloads;
    }
    else if (path === 'me') data = { uid: 'preview', name: '界面验收' };
    else if (path === 'connections') data = { items: mockConnections };
    else if (path.startsWith('connections/') && path.split('/').length === 2) {
      const connection = mockConnections.find(item => item.id === path.split('/')[1]);
      if (!connection) return new Response('{}', { status: 404 });
      if (init?.method === 'PATCH') Object.assign(connection, JSON.parse(String(init.body)));
      data = connection;
    }
    else if (path === 'sessions' && init?.method === 'POST') { createdSessions.push(JSON.parse(String(init.body))); data = { id: filePreview ? String(++sessionCounter).padStart(64, "0") : `design-preview-${++sessionCounter}` }; }
    else if (path.endsWith('/certificate')) data = { status: 'trusted', check: 'preview-check', expiresAt: new Date(Date.now()+60000).toISOString() };
    else if (path === 'ephemeral-credentials') data = { ref: 'preview-credentials' };
    else if (path.endsWith('/ticket')) data = { ticket: 'preview', webSocketPath: `ws://${location.host}/session-preview-tunnel`, resumableFileTransfer: transferMock };
    else if (init?.method === 'DELETE') deletedSessions.push(path.split('/')[1]);
    else if (path.startsWith('sessions/')) data = previewParams.has('failed')
      ? { state: 'FAILED', endReason: 'CONNECT_TIMEOUT' }
      : interruptedSessions.has(path.split('/')[1])
        ? { state: 'INTERRUPTED', endReason: 'REMOTE_CONNECTION_FAILED' } : { state: 'ACTIVE' };
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.includes('/api/v1/sessions/design-preview')) return new Response(JSON.stringify(url.endsWith('/ticket')
    ? { ticket: 'local-design-preview', webSocketPath: `ws://${location.host}/session-preview-tunnel` }
    : { state: 'ACTIVE' }), { headers: { 'Content-Type': 'application/json' } });
  return nativeFetch(input, init);
};
const displayRequests: { width: number; height: number; time: number }[] = [];
(window as any).__displayRequests = displayRequests;
const mouseRequests: string[][] = [];
(window as any).__mouseRequests = mouseRequests;
const keyRequests: string[][] = [];
(window as any).__keyRequests = keyRequests;
function renderFrame(width: number, height: number) {
  // Exercise the real PNG decode and Guacamole canvas path with text, corners,
  // and alternating physical-pixel lines, rather than only a flat rectangle.
  const frame = document.createElement('canvas');
  frame.width = width; frame.height = height;
  const ctx = frame.getContext('2d')!;
  ctx.fillStyle = '#e7edf4'; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#10283d'; ctx.font = '28px sans-serif';
  ctx.fillText('远程桌面清晰度 · Remote desktop 0123456789', 32, 72);
  ctx.font = '18px sans-serif';
  ctx.fillText(`${width} × ${height} · PNG · 1px test lines`, 32, 112);
  for (let x = 32; x < 288; x++) {
    ctx.fillStyle = x % 2 ? '#ffffff' : '#000000';
    ctx.fillRect(x, 160, 1, 48);
  }
  for (const [x, y] of [[0, 0], [width - 16, 0], [0, height - 16], [width - 16, height - 16]]) {
    ctx.fillStyle = '#c82040'; ctx.fillRect(x, y, 16, 16);
  }
  return encode('size', 0, width, height) + encode('png', 14, 0, 0, 0, frame.toDataURL('image/png').split(',')[1]) + encode('sync', Date.now());
}
const NativeSocket = window.WebSocket;
(window as any).WebSocket = class {
  static OPEN = 1; static CLOSED = 3; static CONNECTING = 0; static CLOSING = 2;
  parser = new Guacamole.Parser();
  readyState = 0; protocol = 'guacamole'; onopen: any; onmessage: any; onclose: any; onerror: any;
  constructor(url: string, protocols: string[]) {
    if (!url.includes('/session-preview-tunnel')) return new NativeSocket(url, protocols);
    (window as any).__previewSync = (draw = false) => {
      const paint = draw ? encode('rect', 0, 0, 0, 4, 4) + encode('cfill', 14, 0, 50, 60, 70, 255) : '';
      this.push(paint + encode('sync', Date.now()));
    };
    (window as any).__offerDownload = (name: string, data: string, size = data.length) => {
      this.download = { data };
      this.push(encode('file', 95, 'application/octet-stream;size=' + size, name));
    };
    if (textPreview) {
      (window as any).__beginRemoteText = () => this.push(encode('clipboard', 92, 'text/plain'));
      (window as any).__finishRemoteText = (value: string) => {
        const bytes = new TextEncoder().encode(value);
        this.push(encode('blob', 92, btoa(String.fromCharCode(...bytes))) + encode('end', 92));
      };
    }
    setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open'));
      const display = previewParams.has("dual") ? { width: 3840, height: 1080 }
        : previewParams.has('ignore-resize') ? createdSessions.at(-1)?.display : undefined;
      this.push(encode('', 'preview') + (previewParams.has('failed') ? '' : renderFrame(display?.width ?? innerWidth, display?.height ?? innerHeight)));
    }, 30);
  }
  upload?: { index: string; file: (typeof uploadedFiles)[number] };
  download?: { data: string };
  textId?: string;
  heldTextIds: string[] = [];
  fileStream?: string;
  installed = false;
  copied = false;
  clipboardEvent(text: string) {
    this.push(encode('clipboard', 90, fileMime) + encode('blob', 90, btoa(String.fromCharCode(...new TextEncoder().encode(text)))) + encode('end', 90));
  }
  acknowledgeText(id: string) {
    this.push(encode('clipboard', 91, 'application/x-fnos-rdp-text-status') + encode('blob', 91, btoa(id + ':ok')) + encode('end', 91));
  }
  push(data: string) { this.onmessage?.({ data }); }
  send(raw: string) {
    this.parser.oninstruction = (op: string, args: string[]) => {
      if (op === 'key') keyRequests.push(args);
      if (op === 'latency') {
        (window as any).__latencyProbes = ((window as any).__latencyProbes ?? 0) + 1;
        setTimeout(() => this.push(encode('latency', ...args)), 16);
      } else if (op === '' && args[0] === 'ping') {
        setTimeout(() => this.push(encode('', ...args)), 0);
      } else if (op === 'size') {
        const [width, height] = args.map(Number);
        displayRequests.push({ width, height, time: Date.now() });
        if (previewParams.has('ignore-resize') || previewParams.has('failed')) return;
        setTimeout(() => this.push(renderFrame(width, height)), Number(previewParams.get('resize-delay')) || 20);
      } else if (op === 'file') {
        const [index, size, name] = args;
        const file = { name, size, data: '' };
        this.upload = { index, file };
        setTimeout(() => this.push(encode('ack', index, 'OK', 0)), 25);
      } else if (op === 'blob' && this.upload?.index === args[0]) {
        this.upload.file.data += atob(args[1]);
        setTimeout(() => this.push(encode('ack', args[0], 'OK', 0)), 140);
      } else if (op === 'end' && this.upload?.index === args[0]) {
        uploadedFiles.push(this.upload.file);
        this.upload = undefined;
      } else if (op === 'ack' && args[0] === '95' && this.download) {
        const { data } = this.download;
        this.download.data = '';
        if (!data || args[2] !== '0') this.download = undefined;
        setTimeout(() => {
          if (args[2] !== '0') return;
          this.push(data ? encode('blob', 95, btoa(data)) : encode('end', 95));
        }, 80);
      } else if (textPreview && op === 'key'  && args[1] === '1' && ['99', '120', '118'].includes(args[0])) {
        textTrace.push(args[0] === '118' ? 'paste' : 'copy');
      } else if (textPreview && op === 'clipboard' && args[1].startsWith('text/plain;fnos-id=')) {
        this.textId = args[1].split('=')[1];
      } else if (textPreview && op === 'blob' && this.textId) {
        textTrace.push('offer:' + new TextDecoder().decode(Uint8Array.from(atob(args[1]), c => c.charCodeAt(0))));
      } else if (textPreview && op === 'end' && this.textId) {
        const id = this.textId;
        this.textId = undefined;
        if (holdTextAcknowledgements) {
          this.heldTextIds.push(id);
          (window as any).__acknowledgeText = (index: number) => this.acknowledgeText(this.heldTextIds[index]);
        } else setTimeout(() => this.acknowledgeText(id), 0);
      } else if (filePreview && op === 'key' && args[1] === '1') {
        if (args[0] === '99') {
          this.copied = true;
          fileTrace.push('copy');
          setTimeout(() => this.clipboardEvent('pending'), 80);
          setTimeout(() => this.clipboardEvent('offer:' + 'a'.repeat(32) + (previewParams.has("copy-folder")
            ? '\n0:资料/\n0:资料\\空目录/\n3:资料\\示例.txt\n2:其他.txt' : '\n512:报告.pdf\n3:示例.txt')), 250);
          (window as any).__clearCopiedFiles = () => this.clipboardEvent('clear');
        } else if (args[0] === '118') fileTrace.push(this.installed ? 'paste' : this.copied ? 'local-paste' : 'premature-paste');
      } else if (filePreview && op === 'clipboard' && args[1] === fileMime) {
        this.fileStream = args[0];
      } else if (filePreview && op === 'blob' && args[0] === this.fileStream) {
        const cap = atob(args[1]);
        this.fileStream = undefined;
        if (cap.startsWith('fetch:')) {
          const [, key, selection] = cap.split(':');
          fileTrace.push('fetch:' + selection);
          setTimeout(() => this.clipboardEvent(selection === 'all' ? 'b'.repeat(32)
            : 'download:' + key + ':' + selection + ':' + 'c'.repeat(32)), 100);
        } else if (/^[0-9a-f]{64}\/[0-9a-f]{32}$/.test(cap)) {
          fileTrace.push('install');
          setTimeout(() => { this.installed = true; this.clipboardEvent('installed:' + cap); }, Number(previewParams.get('clipboard-install-delay')) || 100);
        }
      } else if (op === 'mouse') {
        mouseRequests.push(args);
      } else if (op === 'clipboard' || op === 'blob') {
        setTimeout(() => this.push(encode('ack', args[0], 'OK', 0)), 10);
      }
    };
    this.parser.receive(raw);
  }
  close() { this.readyState = 3; this.onclose?.(new Event('close')); }
};
if (workspacePreview) {
  const { default: RemoteSessionOverlay } = await import('../src/components/RemoteSessionOverlay.vue');
  const { backend, state, refreshWorkspace } = await import('../src/stores/app');
  const { ui } = await import('../src/stores/ui');
  const { default: ElementPlus } = await import('element-plus');
  await import('element-plus/dist/index.css');
  backend.user = { uid: 'preview', name: '界面验收', admin: !previewParams.has('ordinary') };
  await refreshWorkspace();
  state.settings.confirmDisconnect = true;
  state.settings.theme = new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light';
  createApp({ render: () => h('main', [h('button', { onClick: () => (window as any).__openPreview(1) }, '连接另一台电脑'), h(RemoteSessionOverlay)]) }).use(ElementPlus).mount('#app');
  (window as any).__openPreview = async (index: number) => {
    ui.remote.connection = mockConnections[index] as any;
    ui.remote.open = true;
    ui.remote.nonce++;
    await nextTick();
  };
  await (window as any).__openPreview(0);
  if (previewParams.has("quality-preview")) {
    const showQuality = () => {
      if (!document.querySelector('.remote-session-status[data-state="connected"]')) return;
      document.querySelector<HTMLButtonElement>('.remote-toolbar-handle')?.click();
      document.querySelector<HTMLButtonElement>('button[aria-label="会话设置"][aria-expanded="false"]')?.click();
      const quality = document.querySelector<HTMLButtonElement>('.session-settings .settings-tabs [role=tab]:nth-child(2)');
      if (!quality?.clientWidth) return;
      observer.disconnect();
      quality.click();
    };
    const observer = new MutationObserver(showQuality);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    showQuality();
  }
} else createApp({ render: () => {
  const desktop = h(Desktop, { sessionId: 'design-preview', name: 'win', protocol: 'rdp', clipboard: true, active: true });
  return previewParams.has('overlay')
    ? h('section', { class: 'fixed inset-0 flex flex-col', 'aria-label': '模拟远程会话工作区' }, [
      h('header', { class: 'h-11 shrink-0 bg-surface px-3' }, '模拟会话标签栏'),
      h('div', { class: 'native-desktop relative min-h-0 min-w-0 flex-1 overflow-hidden' }, [desktop]),
    ])
    : h('div', { class: 'native-desktop', style: 'height:100dvh' }, [desktop]);
} }).mount('#app');
