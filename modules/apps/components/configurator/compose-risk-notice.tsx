"use client";

export type ComposeRisk = {
  code: string;
  service: string;
  detail: string;
};

type ComposeRiskNoticeProps = {
  risks: ComposeRisk[];
  isBusy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Shown when the server refuses an install until the host-level access a
 * compose file asks for has been seen. The point is that the user reads the
 * list, so it is spelled out per service rather than summarised.
 */
export function ComposeRiskNotice({
  risks,
  isBusy = false,
  onConfirm,
  onCancel,
}: ComposeRiskNoticeProps) {
  return (
    <div
      role="alertdialog"
      aria-label="Confirm host access"
      className="flex flex-col gap-2.5 rounded-[20px] bg-warn-soft px-[18px] py-4 text-warn-ink"
    >
      <p className="text-[15px] font-extrabold">This app asks for privileged access to your server</p>

      <ul className="flex flex-col gap-1.5">
        {risks.map((risk) => (
          <li key={`${risk.service}-${risk.code}`} className="text-[13px] font-semibold">
            <span className="font-extrabold">{risk.service}</span>
            {" — "}
            {risk.detail}
          </li>
        ))}
      </ul>

      <p className="text-[13px] font-semibold">Install it only if you trust the source.</p>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={onConfirm}
          disabled={isBusy}
          className="h-10 rounded-full bg-warn px-4 text-sm font-extrabold text-white transition-[filter] hover:brightness-110 disabled:opacity-60"
        >
          {isBusy ? "Installing…" : "I understand, install anyway"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={isBusy}
          className="h-10 rounded-full bg-surface px-4 text-sm font-bold text-fg transition-colors hover:bg-surface-2 disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
