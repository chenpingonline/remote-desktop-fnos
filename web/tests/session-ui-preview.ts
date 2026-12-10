// Local visual review only. Not included in the production Vite build.
import { createApp, h, nextTick } from 'vue';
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
const fileTrace: string[] = [];
(window as any).__fileTrace = fileTrace;
const previewParams = new URLSearchParams(location.search);
const mockConnections = ['台式电脑', 'MacBook Pro', '测试服务器'].map((name, i) => ({ id: `preview-${i}`, name, protocol: previewParams.has('rdp') ? 'rdp' : 'vnc', targetOs: 'windows', host: '127.0.0.1', port: 5900, credentialId: previewParams.has('temporary-login') ? '' : 'saved', settings: { clipboard: 'text', fileClipboard: filePreview } }));
const deletedSessions: string[] = [];
(window as any).__deletedSessions = deletedSessions;
const createdSessions: any[] = [];
(window as any).__createdSessions = createdSessions;
const interruptedSessions = new Set<string>();
(window as any).__interruptSession = (id: string) => interruptedSessions.add(id);
let sessionCounter = 0;
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (workspacePreview && url.includes('/api/v1/')) {
    const path = new URL(url, location.origin).pathname.split('/api/v1/')[1];
    let data: any = { items: [] };
    if (path === 'me') data = { uid: 'preview', name: '界面验收' };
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
    else if (path.endsWith('/ticket')) data = { ticket: 'preview', webSocketPath: `ws://${location.host}/session-preview-tunnel` };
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
    if (textPreview) {
      (window as any).__beginRemoteText = () => this.push(encode('clipboard', 92, 'text/plain'));
      (window as any).__finishRemoteText = (value: string) => {
        const bytes = new TextEncoder().encode(value);
        this.push(encode('blob', 92, btoa(String.fromCharCode(...bytes))) + encode('end', 92));
      };
    }
    setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open'));
      const display = previewParams.has('ignore-resize') ? createdSessions.at(-1)?.display : undefined;
      this.push(encode('', 'preview') + (previewParams.has('failed') ? '' : renderFrame(display?.width ?? innerWidth, display?.height ?? innerHeight)));
    }, 30);
  }
  textId?: string;
  heldTextIds: string[] = [];
  fileStream?: string;
  installed = false;
  clipboardEvent(text: string) {
    this.push(encode('clipboard', 90, fileMime) + encode('blob', 90, btoa(text)) + encode('end', 90));
  }
  acknowledgeText(id: string) {
    this.push(encode('clipboard', 91, 'application/x-fnos-rdp-text-status') + encode('blob', 91, btoa(id + ':ok')) + encode('end', 91));
  }
  push(data: string) { this.onmessage?.({ data }); }
  send(raw: string) {
    this.parser.oninstruction = (op: string, args: string[]) => {
      if (op === 'key') keyRequests.push(args);
      if (op === '' && args[0] === 'ping') {
        setTimeout(() => this.push(encode('', ...args)), 0);
      } else if (op === 'size') {
        const [width, height] = args.map(Number);
        displayRequests.push({ width, height, time: Date.now() });
        if (previewParams.has('ignore-resize') || previewParams.has('failed')) return;
        setTimeout(() => this.push(renderFrame(width, height)), Number(previewParams.get('resize-delay')) || 20);
      } else if (textPreview && op === 'key' && args[1] === '1' && ['99', '120', '118'].includes(args[0])) {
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
          fileTrace.push('copy');
          setTimeout(() => this.clipboardEvent('pending'), 80);
          setTimeout(() => this.clipboardEvent('a'.repeat(32)), 250);
        } else if (args[0] === '118') fileTrace.push(this.installed ? 'paste' : 'premature-paste');
      } else if (filePreview && op === 'clipboard' && args[1] === fileMime) {
        this.fileStream = args[0];
      } else if (filePreview && op === 'blob' && args[0] === this.fileStream) {
        const cap = atob(args[1]);
        this.fileStream = undefined;
        if (/^[0-9a-f]{64}\/[0-9a-f]{32}$/.test(cap)) {
          fileTrace.push('install');
          setTimeout(() => { this.installed = true; this.clipboardEvent('installed:' + cap); }, 100);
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
  backend.user = { uid: 'preview', name: '界面验收', admin: true };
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
} else createApp({ render: () => {
  const desktop = h(Desktop, { sessionId: 'design-preview', name: 'win', protocol: 'rdp', clipboard: true, active: true });
  return previewParams.has('overlay')
    ? h('section', { class: 'fixed inset-0 flex flex-col', 'aria-label': '模拟远程会话工作区' }, [
      h('header', { class: 'h-11 shrink-0 bg-surface px-3' }, '模拟会话标签栏'),
      h('div', { class: 'native-desktop relative min-h-0 min-w-0 flex-1 overflow-hidden' }, [desktop]),
    ])
    : h('div', { class: 'native-desktop', style: 'height:100dvh' }, [desktop]);
} }).mount('#app');
