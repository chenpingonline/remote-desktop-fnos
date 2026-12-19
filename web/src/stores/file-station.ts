import { ref } from "vue";
import { api } from "../api";
import { batchEntries, type LocalBatch, uploadClipboardFiles, type StationFile } from "../clipboard-upload";

const route = "/file-station";
export const defaultStationSettings = { fileMiB: 2048, totalMiB: 4096, maxFiles: 64, keepHours: 24 };
type StationSettings = typeof defaultStationSettings;
export const stationSettings = ref({ ...defaultStationSettings });

export function stationSize(mib: number) {
  return mib % 1024 === 0 ? mib / 1024 + "G" : mib + " MiB";
}

export const stationFiles = ref<StationFile[]>([]);
export const stationPending = ref<StationFile[]>([]);
export const stationProgress = ref("");
export const stationError = ref("");
export const stationLoading = ref(false);
let generation = 0;
let revision = 0;

// Keep an upload alive when switching desktops, never across accounts.
export function clearStation() {
  generation++;
  revision++;
  stationFiles.value = [];
  stationPending.value = [];
  stationSettings.value = { ...defaultStationSettings };
  stationProgress.value = stationError.value = "";
  stationLoading.value = false;
}

export async function refreshStation() {
  const current = ++revision;
  stationLoading.value = true;
  try {
    const result = await api<{ items: StationFile[]; pending?: StationFile[]; settings: StationSettings }>(route);
    if (current === revision) {
      stationFiles.value = result.items;
      stationPending.value = result.pending ?? [];
      stationSettings.value = result.settings ?? { ...defaultStationSettings };
    }
    return result;
  } catch (error) {
    if (current === revision) stationError.value = (error as Error).message;
  } finally {
    if (current === revision) stationLoading.value = false;
  }
}

export async function saveStationSettings(settings: StationSettings) {
  const current = generation;
  const saved = await api<StationSettings>(route + "/settings", "PUT", settings);
  if (current !== generation) return;
  stationSettings.value = saved;
  stationError.value = "";
  await refreshStation();
}

// Local picks, drops and pastes share the same account-scoped list.
// A remote offer already has its bytes on the NAS.
export async function uploadToStation(source: LocalBatch | string, onProgress?: (value: number) => void, resume?: StationFile) {
  if (!source.length) return;
  if (stationProgress.value) {
    stationError.value = "正在上传，请稍后重试";
    return;
  }
  const current = generation;
  const active = () => generation === current;
  const progress = (value: number) => {
    stationProgress.value = value + "%";
    onProgress?.(value);
  };
  stationError.value = "";
  progress(0);
  try {
    let token: string | undefined;
    if (typeof source === "string") {
      token = (await api<{ token: string }>(route, "POST", { source })).token;
    } else {
      const list = await refreshStation();
      if (!active() || !list) return;
      const limit = stationSettings.value.fileMiB;
      const entries = batchEntries(source);
      if (entries.some(({file}) => file && file.size > limit * 1024 ** 2))
        throw new Error("单个文件不能超过 " + stationSize(limit));
      token = await uploadClipboardFiles(route, entries, list.items, progress, active, resume);
    }
    if (!active() || !token) return;
    await refreshStation();
    if (active()) return token;
  } catch (error) {
    if (active()) {
      await refreshStation();
      if (active()) stationError.value = (error as Error).message || "文件上传失败";
    }
  } finally {
    if (active()) stationProgress.value = "";
  }
}

export async function removeFromStation(id: string) {
  const current = generation;
  stationError.value = "";
  try {
    await api(route + "/" + id, "DELETE");
  } catch (error) {
    if (current === generation) stationError.value = (error as Error).message;
  } finally {
    if (current === generation) await refreshStation();
  }
}
