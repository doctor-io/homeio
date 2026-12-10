import "server-only";

import { createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { getAccessToken, GoogleDriveError } from "@/lib/server/modules/files/google-drive";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { createNotification } from "@/lib/server/modules/notifications/service";
import type { DriveAbout, DriveFileEntry, DriveBrowseResponse, DriveUploadedFile } from "@/lib/shared/contracts/google-drive";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";

const FILE_FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink";
const FOLDER_MIME = "application/vnd.google-apps.folder";

type DriveApiFile = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  thumbnailLink?: string;
};

type DriveApiError = { error?: { message?: string } };

function mapEntry(file: DriveApiFile): DriveFileEntry {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    isFolder: file.mimeType === FOLDER_MIME,
    size: file.size != null ? parseInt(file.size, 10) : null,
    modifiedAt: file.modifiedTime ?? null,
    webViewLink: file.webViewLink ?? null,
    thumbnailLink: file.thumbnailLink ?? null,
  };
}

async function assertOk(res: Response, label: string): Promise<void> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as DriveApiError;
    throw new GoogleDriveError(
      body.error?.message ?? `${label}: ${res.status}`,
      "api_error",
      res.status,
    );
  }
}

/**
 * Two places that are not folders, from the "Google Drive in Files" board:
 * what others shared, and what changed in the last 30 days.
 */
const VIEWS: Record<string, { name: string; q: () => string; orderBy: string }> = {
  shared: { name: "Shared with me", q: () => "sharedWithMe = true and trashed = false", orderBy: "folder,name" },
  recent: {
    name: "Recent",
    q: () => `trashed = false and mimeType != '${FOLDER_MIME}' and modifiedTime > '${new Date(Date.now() - 30 * 86_400_000).toISOString()}'`,
    orderBy: "modifiedTime desc",
  },
};

/** Drive ids are letters, digits, dashes and underscores; nothing that can break out of a query. */
function assertDriveId(id: string) {
  if (!/^[\w-]+$/.test(id)) throw new GoogleDriveError("Not a Drive item", "invalid_request", 400);
}

export async function listDriveFiles(
  connectionId: string,
  folderId: string,
  pageToken?: string,
): Promise<DriveBrowseResponse> {
  const token = await getAccessToken(connectionId);
  const view = VIEWS[folderId];
  if (!view) assertDriveId(folderId);

  const params = new URLSearchParams({
    q: view ? view.q() : `'${folderId}' in parents and trashed = false`,
    fields: `nextPageToken,files(${FILE_FIELDS})`,
    orderBy: view ? view.orderBy : "folder,name",
    pageSize: "100",
  });
  if (pageToken) params.set("pageToken", pageToken);

  const res = await fetch(`${DRIVE_API}/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await assertOk(res, "Drive list");

  const body = (await res.json()) as { files: DriveApiFile[]; nextPageToken?: string };

  let folderName: string | null = view?.name ?? null;
  if (folderId !== "root" && !view) {
    try {
      const metaRes = await fetch(
        `${DRIVE_API}/files/${encodeURIComponent(folderId)}?fields=id,name`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as { name?: string };
        folderName = meta.name ?? null;
      }
    } catch {
      // non-fatal — breadcrumb name just shows as null
    }
  }

  return {
    connectionId,
    folderId,
    folderName,
    entries: (body.files ?? []).map(mapEntry),
    nextPageToken: body.nextPageToken ?? null,
  };
}

export async function downloadDriveFile(
  connectionId: string,
  fileId: string,
): Promise<Response> {
  const token = await getAccessToken(connectionId);
  const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new GoogleDriveError(`Failed to download file: ${res.status}`, "api_error", res.status);
  }
  return res;
}

export async function uploadToDrive(
  connectionId: string,
  folderId: string,
  filename: string,
  mimeType: string,
  body: ReadableStream,
): Promise<DriveUploadedFile> {
  const token = await getAccessToken(connectionId);

  // Initiate resumable upload session
  const initRes = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=resumable`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": mimeType,
    },
    body: JSON.stringify({ name: filename, parents: [folderId] }),
  });

  if (!initRes.ok) {
    const err = (await initRes.json().catch(() => ({}))) as DriveApiError;
    throw new GoogleDriveError(
      err.error?.message ?? `Failed to initiate upload: ${initRes.status}`,
      "api_error",
    );
  }

  const uploadUri = initRes.headers.get("Location");
  if (!uploadUri) throw new GoogleDriveError("No upload URI returned from Drive", "api_error");

  const uploadRes = await fetch(uploadUri, {
    method: "PUT",
    headers: {
      "Content-Type": mimeType,
      Authorization: `Bearer ${token}`,
    },
    body,
    duplex: "half",
  } as RequestInit);

  if (!uploadRes.ok) {
    throw new GoogleDriveError(`Drive upload failed: ${uploadRes.status}`, "api_error");
  }

  const result = (await uploadRes.json()) as { id: string; name: string };
  return { id: result.id, name: result.name };
}

export async function createDriveFolder(
  connectionId: string,
  parentId: string,
  name: string,
): Promise<DriveFileEntry> {
  const token = await getAccessToken(connectionId);

  const res = await fetch(`${DRIVE_API}/files`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
  });
  await assertOk(res, "Drive create folder");

  return mapEntry((await res.json()) as DriveApiFile);
}

export async function deleteDriveFile(connectionId: string, fileId: string): Promise<void> {
  const token = await getAccessToken(connectionId);

  const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok && res.status !== 204) {
    throw new GoogleDriveError(`Failed to delete file: ${res.status}`, "api_error", res.status);
  }
}

/** Whose Drive it is and how full, for the header ("Ahmed's Drive · 6.2 GB of 15 GB used"). */
export async function getDriveAbout(connectionId: string): Promise<DriveAbout> {
  const token = await getAccessToken(connectionId);
  const res = await fetch(`${DRIVE_API}/about?fields=user(displayName),storageQuota(limit,usage)`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await assertOk(res, "Drive about");
  const body = (await res.json()) as { user?: { displayName?: string }; storageQuota?: { limit?: string; usage?: string } };
  return {
    name: body.user?.displayName ?? null,
    usedBytes: Number(body.storageQuota?.usage ?? 0),
    // No limit means an organisation account with pooled or unlimited storage.
    limitBytes: body.storageQuota?.limit ? Number(body.storageQuota.limit) : null,
  };
}

async function listAllChildren(token: string, folderId: string) {
  const files: DriveApiFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ q: `'${folderId}' in parents and trashed = false`, fields: `nextPageToken,files(${FILE_FIELDS})`, pageSize: "1000" });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(`${DRIVE_API}/files?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
    await assertOk(res, "Drive list");
    const body = (await res.json()) as { files?: DriveApiFile[]; nextPageToken?: string };
    files.push(...(body.files ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return files;
}

async function freeName(folder: string, name: string) {
  const safe = name.replace(/[/\\\0]/g, "-").replace(/^\.+/, "") || "Untitled";
  const ext = path.extname(safe);
  const base = ext ? safe.slice(0, -ext.length) : safe;
  for (let n = 1; ; n += 1) {
    const candidate = path.join(folder, n === 1 ? safe : `${base} (${n})${ext}`);
    if (!(await stat(candidate).then(() => true, () => false))) return candidate;
  }
}

// ponytail: one folder copy reads at most 5,000 files; deeper trees need another run.
const MAX_COPY_FILES = 5_000;

/**
 * "Copy to this server": the file, or the folder and everything in it, into
 * Downloads. Runs in the background and ends with a notification, since a
 * folder can take minutes. Google Docs, Sheets and Slides have no file to
 * copy and are left in Drive.
 */
export async function copyDriveItemToServer(connectionId: string, fileId: string) {
  assertDriveId(fileId);
  const token = await getAccessToken(connectionId);
  const metaRes = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await assertOk(metaRes, "Drive file");
  const item = (await metaRes.json()) as DriveApiFile;
  const downloads = (await resolvePathWithinFilesRoot({ inputPath: "Download", allowMissingLeaf: true })).absolutePath;

  void (async () => {
    let copied = 0;
    let skipped = 0;
    async function copyFile(file: DriveApiFile, folder: string) {
      if (file.mimeType.startsWith("application/vnd.google-apps.")) {
        skipped += 1;
        return;
      }
      const res = await downloadDriveFile(connectionId, file.id);
      if (!res.body) throw new Error(`Drive sent nothing for ${file.name}`);
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(await freeName(folder, file.name), { flags: "wx" }));
      copied += 1;
    }
    async function copyFolder(folder: DriveApiFile, parent: string) {
      const target = await freeName(parent, folder.name);
      await mkdir(target, { recursive: true });
      for (const child of await listAllChildren(token, folder.id)) {
        if (copied + skipped >= MAX_COPY_FILES) return;
        if (child.mimeType === FOLDER_MIME) await copyFolder(child, target);
        else await copyFile(child, target);
      }
    }
    try {
      await mkdir(downloads, { recursive: true });
      if (item.mimeType === FOLDER_MIME) await copyFolder(item, downloads);
      else await copyFile(item, downloads);
      const left = skipped ? ` ${skipped} Google ${skipped === 1 ? "document stays" : "documents stay"} in Drive.` : "";
      await createNotification({
        title: "Copied from Google Drive",
        body: `“${item.name}” is in Downloads${item.mimeType === FOLDER_MIME ? ` (${copied} ${copied === 1 ? "file" : "files"})` : ""}.${left}`,
        kind: "success",
        category: "other",
      });
    } catch (error) {
      await createNotification({
        title: "Copy from Google Drive stopped",
        body: `“${item.name}”: ${error instanceof Error ? error.message : "it didn’t finish"}. ${copied} copied to Downloads.`,
        kind: "error",
        category: "other",
      }).catch(() => undefined);
    }
  })();
  return { name: item.name, isFolder: item.mimeType === FOLDER_MIME };
}
