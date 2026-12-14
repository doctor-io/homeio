/**
 * A Content-Disposition header any file name fits in.
 *
 * Header values are Latin-1: a name in Arabic, Chinese or with an emoji made
 * the Headers constructor throw, and the download failed with a 500. The real
 * name goes in `filename*` (RFC 6266), with an ASCII `filename` for clients
 * that ignore it.
 */
export function contentDisposition(name: string, type: "attachment" | "inline" = "attachment") {
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  // encodeURIComponent leaves ' ( ) * ! as is; RFC 5987 only allows ! of those.
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
