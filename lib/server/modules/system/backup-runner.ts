import "server-only";

import { runSystemBackupNow } from "@/lib/server/modules/system/backup-service";

export async function runScheduledBackup() {
  await runSystemBackupNow();
}

if (require.main === module) {
  // Exit by hand: the database pool keeps node alive, and a oneshot unit that
  // never ends stops the timer from starting the next night's backup.
  runScheduledBackup().then(
    () => process.exit(0),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
