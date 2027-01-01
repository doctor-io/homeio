import "server-only";

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const DRM_ROOT = "/sys/class/drm";

/**
 * GPU utilisation as the amdgpu driver reports it in
 * /sys/class/drm/cardN/device/gpu_busy_percent. The driver keeps the figure
 * itself, so this is one small file read with no helper process. Takes the
 * busiest card when there are several. Null when no card exposes the file
 * (Intel, NVIDIA, no GPU, or not Linux).
 */
export async function readGpuBusyPercent(root: string = DRM_ROOT): Promise<number | null> {
  let cards: string[];
  try {
    cards = (await readdir(/* turbopackIgnore: true */ root)).filter((name) => /^card\d+$/.test(name));
  } catch {
    return null;
  }

  const readings = await Promise.all(
    cards.map(async (card) => {
      try {
        const raw = await readFile(path.join(root, card, "device", "gpu_busy_percent"), "utf8");
        const value = Number.parseInt(raw.trim(), 10);
        return Number.isFinite(value) ? Math.min(Math.max(value, 0), 100) : null;
      } catch {
        return null;
      }
    }),
  );

  const known = readings.filter((value): value is number => value !== null);
  return known.length > 0 ? Math.max(...known) : null;
}
