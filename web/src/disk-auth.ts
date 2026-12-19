import TrimApp from "@trimjs/web-app";

let sdk: TrimApp | undefined;
export function diskSDK() {
  return sdk ??= new TrimApp();
}

// Only relay the authorization result. The gateway independently checks
// shared grants and the current user's ACLs before attaching the drive.
export function finishDiskAuth() {
  const state = new URLSearchParams(location.search).get("state");
  if (!state || !/^rd-disk-\d+-\d+-\d+-\d+$/.test(state)) return false;
  const result = diskSDK().parseAppAuthCallback();
  if (result.state !== state || result.method !== "pickSharedFile" || result.appName !== "remote-desktop") return false;
  const channel = new BroadcastChannel(state);
  channel.postMessage(result);
  channel.close();
  history.replaceState(null, "", location.pathname);
  document.body.textContent = "请返回远程桌面选择已授权的文件夹。";
  window.close();
  return true;
}
