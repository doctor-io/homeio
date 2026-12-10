import "server-only";

/**
 * Where a photo was taken, as a place name, without asking anyone: the
 * nearest town of 15,000 people or more from GeoNames (CC BY 4.0, through
 * all-the-cities), shipped in places-data.json as [lat×100, lon×100, name, country].
 */

type Place = [number, number, string, string];
const MAX_KM = 60;

let grid: Map<string, Place[]> | null = null;
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

async function load() {
  if (grid) return grid;
  // Imported, not read from disk: the bundle carries it, so the Docker image (no lib/ folder) has it too.
  const places = (await import("./places-data.json")).default as unknown as Place[];
  grid = new Map();
  for (const place of places) {
    const key = `${Math.floor(place[0] / 100)}:${Math.floor(place[1] / 100)}`;
    const cell = grid.get(key);
    if (cell) cell.push(place);
    else grid.set(key, [place]);
  }
  return grid;
}

function km(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/**
 * "Paris, France", or null when no town is within 60 km. Not the country of
 * the nearest town either: near a border it would name the wrong one.
 * ponytail: towns of 15k+ plus smaller remote ones; a hamlet far from any is not named.
 */
export async function placeName(lat: number, lon: number): Promise<string | null> {
  const index = await load();
  const cy = Math.floor(lat);
  const cx = Math.floor(lon);
  let best: { place: Place; d: number } | null = null;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      for (const place of index.get(`${cy + dy}:${cx + dx}`) ?? []) {
        const d = km(lat, lon, place[0] / 100, place[1] / 100);
        if (!best || d < best.d) best = { place, d };
      }
    }
  }
  if (!best || best.d > MAX_KM) return null;
  let country = best.place[3];
  try {
    country = regionNames.of(best.place[3]) ?? country;
  } catch {
    // An unknown code stays as it is.
  }
  return `${best.place[2]}, ${country}`;
}
