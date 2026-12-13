import { ref } from "vue";
import { api } from "../api";
import { uploadClipboardFiles } from "../clipboard-upload";

type StationFile = { id: string; name: string; size: number; token: string; expires: string };
const route = "/file-station";
export const defaultStationSettings = { fileMiB: 2048, totalMiB: 4096, maxFiles: 64, keepHours: 24 };
type StationSettings = typeof defaultStationSettings;
export const stationSettings = ref({ ...defaultStationSettings });

export function stationSize(mib: number) {
  return mib % 1024 === 0 ? mib / 1024 + "G" : mib + " MiB";
}

export const stationFiles = ref<StationFile[]>([]);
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
  stationSettings.value = { ...defaultStationSettings };
  stationProgress.value = stationError.value = "";
  stationLoading.value = false;
}

export async function refreshStation() {
  const current = ++revision;
  stationLoading.value = true;
  try {
    const result = await api<{ items: StationFile[]; settings: StationSettings }>(route);
    if (current === revision) {
      stationFiles.value = result.items;
      stationSettings.value = result.settings ?? { ...defaultStationSettings };
    }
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

export async function uploadToStation(files: File[]) {
  if (!files.length || stationProgress.value) return;
  const current = generation;
  const active = () => generation === current;
  stationError.value = "";
  try {
    for (const [i, file] of files.entries()) {
      if (!active()) return;
      const progress = (value: number) => {
        stationProgress.value = (files.length > 1 ? (i + 1) + "/" + files.length + " · " : "") + value + "%";
      };
      progress(0);
      try {
        const limit = stationSettings.value.fileMiB;
        if (file.size > limit * 1024 ** 2) throw new Error("单个文件不能超过 " + stationSize(limit));
        await uploadClipboardFiles(route, [file], progress, active);
        if (active()) await refreshStation();
      } catch (error) {
        if (active()) stationError.value = file.name + " 上传失败，" + (error as Error).message;
        break;
      }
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
