export const MIGRATION_ARCHITECTURES = ["amd64", "arm64"] as const;
export type MigrationArchitecture = (typeof MIGRATION_ARCHITECTURES)[number];

export type MigrationApp = {
  appId: string;
  composeAvailable: boolean;
  managedDataDirectoryPresent: boolean;
  platformDeclarations: string[];
  platformCheck: "matches" | "mismatch" | "unknown";
  externalStorageReview: boolean;
};

export type MigrationReadiness = {
  sourceArchitecture: string;
  targetArchitecture: MigrationArchitecture;
  appDataFreeBytes: number | null;
  latestBackup: { createdAt: string; sizeBytes: number; databaseIncluded: boolean } | null;
  backupInventoryAvailable: boolean;
  apps: MigrationApp[];
};
