export type StorageAnalysisFolder = { name: string; bytes: number };

export type StorageAnalysisResult = {
  path: string[];
  totalBytes: number;
  folders: StorageAnalysisFolder[];
  otherFolderBytes: number;
  otherFolderCount: number;
  filesBytes: number;
  filesCount: number;
  entriesScanned: number;
  skipped: {
    links: number;
    mounts: number;
    unreadable: number;
    special: number;
    depthLimited: number;
    hardLinks: number;
  };
  limit: "time" | "entries" | null;
  completedAt: string;
};

export type StorageAnalysisJob = {
  id: string;
  path: string[];
  status: "running" | "cancelling" | "completed" | "cancelled" | "failed";
  entriesScanned: number;
  result: StorageAnalysisResult | null;
  error?: string;
};
