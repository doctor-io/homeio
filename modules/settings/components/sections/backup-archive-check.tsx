"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { BackupArchiveCheck } from "@/lib/shared/contracts/system";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { Notice, Row, RowButton, errorText } from "@/modules/settings/components/settings-parts";

const URL = "/api/v1/system/backups/archive-check";

export function BackupArchiveCheckRow({ latestId }: { latestId: string | null }) {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: queryKeys.backupArchiveCheck,
    queryFn: () => apiJson<BackupArchiveCheck | null>(URL),
    refetchInterval: (query) => query.state.data?.status === "running" ? 2000 : false,
  });
  const start = useMutation({
    mutationFn: () => apiJson<BackupArchiveCheck>(URL, { method: "POST" }),
    onSuccess: (data) => { client.setQueryData(queryKeys.backupArchiveCheck, data); },
  });
  const result = status.data;
  const running = result?.status === "running" || start.isPending;
  const hint = result?.backupId === latestId && result?.status === "passed"
    ? "The latest archive passed its size and gzip integrity check."
    : result?.backupId === latestId && result?.status === "failed"
      ? "Archive check failed. The file may be missing, damaged, or unreadable."
      : "Check the latest local archive without restoring files or stopping apps.";
  return (
    <>
      <Row icon="backup" label="Check archive integrity" hint={hint}>
        <RowButton disabled={!latestId || running || status.isLoading || Boolean(status.error)} onClick={() => start.mutate()}>
          {running ? "Checking…" : "Check now"}
        </RowButton>
      </Row>
      {status.error || start.error ? <Notice tone="bad">{errorText(status.error ?? start.error)}</Notice> : null}
      <p className="pb-2 text-[13px] font-semibold text-fg-2">This checks the archive only, not whether the apps or database can be restored.</p>
    </>
  );
}
