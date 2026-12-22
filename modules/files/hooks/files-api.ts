import type {
  FileCreateRequest,
  FileCreateResponse,
  FileInfoResponse,
  FileListResponse,
  FilePasteCollision,
  FilePasteRequest,
  FilePasteResponse,
  FileReadResponse,
  FileRenameRequest,
  FileRenameResponse,
  FileRootResponse,
  FileUnzipResponse,
  ResumableUploadState,
  FileWriteRequest,
  FileWriteResponse,
} from "@/lib/shared/contracts/files";
import { uploadPathOf } from "@/modules/files/lib/upload-paths";

export type { FilePasteCollision };

type ListFilesApiResponse = {
  data: FileListResponse;
  meta: {
    count: number;
  };
};

type ReadFileApiResponse = {
  data: FileReadResponse;
};

type RootFileApiResponse = {
  data: FileRootResponse;
};

type WriteFileApiResponse = {
  data: FileWriteResponse;
};

type FileCreateApiResponse = {
  data: FileCreateResponse;
};

type FilePasteApiResponse = {
  data: FilePasteResponse;
};

type FileRenameApiResponse = {
  data: FileRenameResponse;
};

type FileInfoApiResponse = {
  data: FileInfoResponse;
};

type FileUnzipApiResponse = {
  data: FileUnzipResponse;
};

export function buildListEndpoint(filePath: string, includeHidden = false) {
  const params = new URLSearchParams();
  if (filePath.length > 0) {
    params.set("path", filePath);
  }
  if (includeHidden) {
    params.set("includeHidden", "true");
  }
  const query = params.toString();
  return query.length > 0 ? `/api/v1/files?${query}` : "/api/v1/files";
}

export function buildReadEndpoint(filePath: string) {
  const params = new URLSearchParams({
    path: filePath,
  });
  return `/api/v1/files/content?${params.toString()}`;
}

export function getParentPath(filePath: string) {
  const normalized = filePath.trim();
  if (normalized.length === 0) return "";
  const separatorIndex = normalized.lastIndexOf("/");
  if (separatorIndex < 0) return "";
  return normalized.slice(0, separatorIndex);
}

export function toFilePath(pathSegments: string[]) {
  return pathSegments.join("/");
}

export function buildAssetUrl(filePath: string) {
  const params = new URLSearchParams({
    path: filePath,
  });
  return `/api/v1/files/asset?${params.toString()}`;
}

/** A small version of a picture. The date makes a changed picture a new address, past the browser's cache. */
export function buildThumbUrl(filePath: string, mtimeMs: number) {
  return `${buildAssetUrl(filePath)}&thumb=${Math.round(mtimeMs)}`;
}

export function buildDownloadUrl(filePath: string) {
  const params = new URLSearchParams({
    path: filePath,
  });
  return `/api/v1/files/download?${params.toString()}`;
}

export function buildZipUrl(folderPath: string) {
  const params = new URLSearchParams({
    path: folderPath,
  });
  return `/api/v1/files/zip?${params.toString()}`;
}

type ErrorBody = {
  error?: string;
  code?: string;
};

async function getErrorBody(response: Response) {
  return (await response.json().catch(() => ({}))) as ErrorBody;
}

export async function fetchRoot() {
  const response = await fetch("/api/v1/files/root", {
    cache: "no-store",
  });
  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to fetch files root (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as RootFileApiResponse;
  return json.data;
}

export async function fetchFileContent(filePath: string) {
  const endpoint = buildReadEndpoint(filePath);

  const response = await fetch(endpoint, {
    cache: "no-store",
  });
  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to read file (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as ReadFileApiResponse;
  return json.data;
}

export async function saveFileContent(payload: FileWriteRequest) {
  const response = await fetch("/api/v1/files/content", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to save file (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as WriteFileApiResponse;
  return json.data;
}

export async function createFolder(payload: FileCreateRequest) {
  const response = await fetch("/api/v1/files/ops", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action: "create_folder",
      ...payload,
    }),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to create folder (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as FileCreateApiResponse;
  return json.data;
}

export async function createFile(payload: FileCreateRequest) {
  const response = await fetch("/api/v1/files/ops", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action: "create_file",
      ...payload,
    }),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to create file (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as FileCreateApiResponse;
  return json.data;
}

export async function pasteFile(payload: FilePasteRequest) {
  const response = await fetch("/api/v1/files/ops", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action: "paste",
      ...payload,
    }),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to paste (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as FilePasteApiResponse;
  return json.data;
}

export async function renameFile(payload: FileRenameRequest) {
  const response = await fetch("/api/v1/files/ops", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action: "rename",
      ...payload,
    }),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to rename (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as FileRenameApiResponse;
  return json.data;
}

export async function getFileInfo(pathValue: string) {
  const response = await fetch("/api/v1/files/ops", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action: "get_info",
      path: pathValue,
    }),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to read info (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as FileInfoApiResponse;
  return json.data;
}

export async function unzipFile(pathValue: string) {
  const response = await fetch("/api/v1/files/ops", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unzip", path: pathValue }),
  });

  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to unzip (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as FileUnzipApiResponse;
  return json.data;
}

export async function fetchDirectory(filePath: string, includeHidden: boolean) {
  const endpoint = buildListEndpoint(filePath, includeHidden);

  const response = await fetch(endpoint, {
    cache: "no-store",
  });
  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Failed to list files (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }

  const json = (await response.json()) as ListFilesApiResponse;
  return json.data;
}

/** The folders under Favorites in the sidebar, in their order (Data, always first, is not in it). */
export async function fetchFavorites(): Promise<string[]> {
  const response = await fetch("/api/v1/files/favorites", { cache: "no-store" });
  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(errorBody.error ?? `Couldn’t read Favorites (${response.status})`);
  }
  const json = (await response.json()) as { data: { paths: string[] } };
  return json.data.paths;
}

/** Saves the whole list: adding, removing and reordering all send it. */
export async function saveFavorites(paths: string[]): Promise<string[]> {
  const response = await fetch("/api/v1/files/favorites", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths }),
  });
  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(errorBody.error ?? `Couldn’t save Favorites (${response.status})`);
  }
  const json = (await response.json()) as { data: { paths: string[] } };
  return json.data.paths;
}

type UploadPayload = {
  destinationPath: string;
  files: File[];
  includeHidden?: boolean;
  /** `waiting`: the connection is lost and the upload is trying again. */
  onProgress?: (loaded: number, total: number, waiting?: boolean) => void;
  signal?: AbortSignal;
};
type UploadResult = { uploaded: { name: string; path: string; sizeBytes: number }[]; skipped: string[] };

/** From this size a file goes in pieces and survives a cut; smaller ones travel together, which is faster. */
export const RESUMABLE_FROM_BYTES = 4 * 1024 ** 2;
/** What a cut can cost at most. Also under the 100 MB a Cloudflare tunnel takes in one request. */
export const UPLOAD_PIECE_BYTES = 8 * 1024 ** 2;
/** About ten minutes of trying again without a byte getting through. */
const MAX_FAILED_TRIES = 60;
const STALLED_MS = 60_000;

/** Well under the 10 GB a server in front of Homeio takes in one request. */
export const UPLOAD_BATCH_BYTES = 1024 ** 3;

function splitIntoBatches(files: File[]) {
  const batches: { files: File[]; bytes: number }[] = [];
  for (const file of files) {
    const last = batches.at(-1);
    const alone = file.size >= RESUMABLE_FROM_BYTES || (last?.files[0].size ?? 0) >= RESUMABLE_FROM_BYTES;
    if (last && !alone && last.bytes + file.size <= UPLOAD_BATCH_BYTES) {
      last.files.push(file);
      last.bytes += file.size;
    } else {
      batches.push({ files: [file], bytes: file.size });
    }
  }
  return batches;
}

/** Big files in pieces, the small ones between them together in requests of up to 1 GB, one after the other. */
export async function uploadFilesToPath(payload: UploadPayload): Promise<UploadResult> {
  const total = payload.files.reduce((sum, file) => sum + file.size, 0);
  const result: UploadResult = { uploaded: [], skipped: [] };
  let sentBytes = 0;

  for (const batch of splitIntoBatches(payload.files)) {
    try {
      const send = batch.bytes >= RESUMABLE_FROM_BYTES && batch.files.length === 1 ? uploadInPieces : uploadBatch;
      const { uploaded, skipped } = await send({
        ...payload,
        files: batch.files,
        // The request also counts its multipart headers: never past the batch's own files.
        onProgress: (loaded, _total, waiting) => payload.onProgress?.(sentBytes + Math.min(loaded, batch.bytes), total, waiting),
      });
      // Not push(...uploaded): a folder can hold more files than a call takes arguments.
      result.uploaded = result.uploaded.concat(uploaded);
      result.skipped = result.skipped.concat(skipped);
    } catch (error) {
      const arrived = result.uploaded.length;
      if (arrived === 0 || !(error instanceof Error) || error.name === "AbortError") throw error;
      throw new Error(`${error.message} (${arrived} of ${payload.files.length} files uploaded)`);
    }
    sentBytes += batch.bytes;
  }
  return result;
}

class ConnectionLost extends Error {}

function abortError() {
  return new DOMException("Upload canceled", "AbortError");
}

/** One request about a file sent in pieces. Rejects with ConnectionLost when trying again can help. */
function pieceRequest(method: "GET" | "POST", url: string, signal: AbortSignal | undefined, body?: Blob, onSent?: (bytes: number) => void) {
  return new Promise<ResumableUploadState>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const xhr = new XMLHttpRequest();
    // A lost Wi-Fi often says nothing at all: no byte moving for a minute counts as a cut.
    let stalled: ReturnType<typeof setTimeout>;
    const watch = () => {
      clearTimeout(stalled);
      stalled = setTimeout(() => xhr.abort(), STALLED_MS);
    };
    const cancel = () => xhr.abort();
    const finish = (settle: () => void) => {
      clearTimeout(stalled);
      signal?.removeEventListener("abort", cancel);
      settle();
    };

    xhr.open(method, url);
    signal?.addEventListener("abort", cancel, { once: true });
    xhr.upload.addEventListener("progress", (event) => {
      watch();
      onSent?.(event.loaded);
    });
    xhr.addEventListener("load", () =>
      finish(() => {
        // Homeio restarting (nginx answers for it), or a tunnel that lost it.
        if (xhr.status === 408 || xhr.status === 502 || xhr.status === 503 || xhr.status === 504 || xhr.status >= 520) {
          return reject(new ConnectionLost());
        }
        let answer: { data?: ResumableUploadState } & ErrorBody = {};
        try {
          answer = JSON.parse(xhr.responseText);
        } catch { /* not from Homeio */ }
        if (xhr.status === 200 && answer.data) resolve(answer.data);
        else reject(new Error(answer.error ?? `Upload failed (${xhr.status})`));
      }),
    );
    xhr.addEventListener("error", () => finish(() => reject(new ConnectionLost())));
    xhr.addEventListener("abort", () => finish(() => reject(signal?.aborted ? abortError() : new ConnectionLost())));
    watch();
    xhr.send(body);
  });
}

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
  });
}

/** One file, piece by piece. After a cut it asks what arrived and goes on from there, even on another day. */
async function uploadInPieces({ files: [file], destinationPath, includeHidden, onProgress, signal }: UploadPayload): Promise<UploadResult> {
  const name = uploadPathOf(file);
  const params = new URLSearchParams({ path: destinationPath, name, size: String(file.size), modified: String(file.lastModified) });
  if (includeHidden) params.set("includeHidden", "true");
  const url = `/api/v1/files/upload/resume?${params}`;

  let received: number | null = null;
  let furthest = 0;
  let sentLastPiece = false;
  let failedTries = 0;
  try {
    for (;;) {
      try {
        const from: number | null = received;
        const state: ResumableUploadState =
          from === null
            ? await pieceRequest("GET", url, signal)
            : await pieceRequest("POST", `${url}&offset=${from}`, signal, file.slice(from, from + UPLOAD_PIECE_BYTES), (bytes) => {
                sentLastPiece ||= from + UPLOAD_PIECE_BYTES >= file.size;
                onProgress?.(Math.min(from + bytes, file.size), file.size);
              });
        if (state.result) {
          // "Already there" after the last piece left: it is ours, only the answer got lost.
          return state.result === "uploaded" || sentLastPiece
            ? { uploaded: [{ name: file.name, path: name, sizeBytes: file.size }], skipped: [] }
            : { uploaded: [], skipped: [name] };
        }
        if (from !== null && state.received <= from) throw new ConnectionLost();
        if (state.received > furthest) {
          furthest = state.received;
          failedTries = 0;
        }
        received = state.received;
        onProgress?.(received, file.size);
      } catch (error) {
        if (!(error instanceof ConnectionLost)) throw error;
        failedTries += 1;
        if (failedTries > MAX_FAILED_TRIES) {
          throw new Error("The connection was lost. Upload the same file again to go on from where it stopped");
        }
        received = null;
        onProgress?.(furthest, file.size, true);
        await pause(Math.min(1000 * failedTries, 10_000), signal);
      }
    }
  } catch (error) {
    if (signal?.aborted) void fetch(url, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
}

function uploadBatch(payload: UploadPayload) {
  const formData = new FormData();
  formData.append("path", payload.destinationPath);
  if (payload.includeHidden) formData.append("includeHidden", "true");
  for (const file of payload.files) {
    formData.append("file", file, uploadPathOf(file));
  }

  return new Promise<UploadResult>(
    (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;

      function cleanup() {
        payload.signal?.removeEventListener("abort", abortUpload);
      }

      function settle(callback: () => void) {
        if (settled) return;
        settled = true;
        cleanup();
        callback();
      }

      function abortUpload() {
        xhr.abort();
      }

      if (payload.signal?.aborted) {
        reject(abortError());
        return;
      }

      xhr.open("POST", "/api/v1/files/upload");
      payload.signal?.addEventListener("abort", abortUpload, { once: true });

      if (payload.onProgress) {
        const cb = payload.onProgress;
        xhr.upload.addEventListener("progress", (e) => {
          if (e.lengthComputable) cb(e.loaded, e.total);
        });
      }

      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          settle(() => {
            const json = JSON.parse(xhr.responseText) as { data: UploadResult };
            resolve(json.data);
          });
        } else {
          let errorMsg = `Upload failed (${xhr.status})`;
          try {
            const body = JSON.parse(xhr.responseText) as ErrorBody;
            if (body.error) errorMsg = body.error;
          } catch { /* ignore */ }
          settle(() => reject(new Error(errorMsg)));
        }
      });

      xhr.addEventListener("error", () => settle(() => reject(new Error("Upload failed: network error"))));
      xhr.addEventListener("abort", () => settle(() => reject(abortError())));
      xhr.send(formData);
    },
  );
}

export async function searchFilesRequest(params: {
  query: string;
  basePath?: string;
  includeHidden?: boolean;
}) {
  const searchParams = new URLSearchParams({ q: params.query });
  if (params.basePath) searchParams.set("path", params.basePath);
  if (params.includeHidden) searchParams.set("includeHidden", "true");
  const endpoint = `/api/v1/files/search?${searchParams.toString()}`;

  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) {
    const errorBody = await getErrorBody(response);
    throw new Error(
      errorBody.error ??
        `Search failed (${response.status})${errorBody.code ? ` [${errorBody.code}]` : ""}`,
    );
  }
  const json = (await response.json()) as ListFilesApiResponse;
  return json.data;
}
