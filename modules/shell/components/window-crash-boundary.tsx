"use client";

import { Component, Fragment, useState } from "react";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { copyText } from "@/modules/shell/components/connection-lost-screen";

type Props = {
  title: string;
  subtitle?: string;
  icon: HomeioIconName;
  /** The window has no inset panel of its own, so the crash card draws one. */
  bare: boolean;
  children: React.ReactNode;
};

type State = { error: Error | null; attempt: number };

/**
 * One window's render error stays in that window (board "A window crashed"):
 * the rest of the desktop keeps running and the window offers a reload.
 */
export class WindowCrashBoundary extends Component<Props, State> {
  override state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown) {
    console.error(`[window] ${this.props.title} crashed`, error);
  }

  override render() {
    const { error, attempt } = this.state;
    // A new key on reload remounts the window's content from scratch.
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    return (
      <CrashCard
        {...this.props}
        error={error}
        onReload={() => this.setState({ error: null, attempt: attempt + 1 })}
      />
    );
  }
}

function CrashCard({
  title,
  subtitle,
  icon,
  bare,
  error,
  onReload,
}: Omit<Props, "children"> & { error: Error; onReload: () => void }) {
  const [copied, setCopied] = useState(false);
  const summary = `${error.name}: ${error.message}`;
  const where = subtitle ? `while showing ${subtitle}` : `in ${title}`;

  return (
    <div
      role="alert"
      className={cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-[18px] overflow-auto bg-bg p-10 text-center",
        bare && "mx-3.5 mb-3.5 rounded-[24px]",
      )}
    >
      <span className="relative size-[88px] shrink-0">
        <HomeioIcon name={icon} size={88} />
        <span
          aria-hidden
          className="absolute -right-1.5 -bottom-1.5 flex size-[34px] items-center justify-center rounded-full border-[3px] border-white bg-danger text-[17px] font-black text-white"
        >
          !
        </span>
      </span>
      <div className="flex max-w-[520px] flex-col gap-2">
        <h1 className="text-[28px] font-extrabold tracking-[-0.02em]">{title} stopped working</h1>
        <p className="text-base font-medium text-fg-2">
          Something went wrong {where}. Your files are safe, and the rest of Homeio keeps running.
        </p>
      </div>
      <div className="flex gap-2.5">
        <Button className="px-[26px] text-base" onClick={onReload}>
          Reload {title}
        </Button>
        <Button
          variant="outline"
          className="text-base"
          onClick={async () => {
            if (await copyText(`${summary}\n${error.stack ?? ""}`)) setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy details"}
        </Button>
      </div>
      <code className="mt-1.5 max-w-[620px] rounded-xl bg-surface px-3.5 py-2.5 font-mono text-[12.5px] break-words text-fg-2 shadow-[0_1px_3px_rgba(17,19,24,0.06)]">
        {summary}
      </code>
    </div>
  );
}
