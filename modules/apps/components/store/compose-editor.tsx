"use client";

import { cn } from "@/lib/utils";
import { composeLineTone, type ComposeReading } from "@/modules/apps/components/store/custom-app-model";
import { useRef } from "react";

const TONE = {
  key: "text-link",
  string: "text-warn-ink",
  plain: "text-fg",
} as const;

// The textarea and the coloured copy behind it must lay text out identically.
const CODE = "m-0 py-3.5 pr-4 pl-[46px] font-mono text-[13px] leading-[1.75] whitespace-pre";

/**
 * The docker-compose.yml card from the canvas: a plain textarea over a
 * coloured copy of the same text, so typing stays native and the YAML still
 * reads in colour, with line numbers in the gutter. Its bottom-right corner
 * drags it taller or shorter.
 */
export function ComposeEditor({
  value,
  reading,
  onChange,
}: {
  value: string;
  reading: ComposeReading;
  onChange: (value: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const lines = value.split("\n");

  return (
    <section
      aria-label="docker-compose.yml"
      className="flex min-h-[260px] min-w-0 resize-y flex-col overflow-hidden rounded-[22px] bg-surface shadow-[var(--shadow-hairline)]"
    >
      <div className="flex h-[46px] shrink-0 items-center gap-2.5 border-b border-line pr-3.5 pl-[18px]">
        <span className="flex-1 truncate font-mono text-[13px] font-medium">docker-compose.yml</span>
        <span
          role="status"
          className={cn(
            "inline-flex h-[26px] max-w-[60%] items-center gap-1.5 rounded-full px-2.5 text-xs font-extrabold",
            reading.ok ? "bg-ok-soft text-ok-ink" : "bg-danger-soft text-danger-ink",
          )}
        >
          <span
            className={cn(
              "size-[7px] shrink-0 rounded-full",
              reading.ok ? "animate-homeio-pulse bg-[#22C55E]" : "bg-danger-fill",
            )}
          />
          <span className="truncate">
            {reading.ok
              ? `Valid · ${reading.serviceCount} ${reading.serviceCount === 1 ? "service" : "services"}`
              : reading.error}
          </span>
        </span>
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="h-[30px] shrink-0 rounded-full bg-surface-2 px-3 text-[12.5px] font-extrabold hover:bg-surface-3"
        >
          Upload file
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".yml,.yaml,text/yaml,application/x-yaml"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void file.text().then(onChange);
          }}
        />
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={backRef} aria-hidden className="absolute inset-0 overflow-hidden">
          <pre className={CODE}>
            {lines.map((line, index) => (
              <span key={index} className="relative block">
                <span className="absolute -left-[46px] w-[30px] text-right text-fg-3 select-none">{index + 1}</span>
                <span className={TONE[composeLineTone(line)]}>{line || " "}</span>
              </span>
            ))}
          </pre>
        </div>
        <textarea
          aria-label="Compose file"
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => onChange(event.target.value)}
          onScroll={(event) => {
            if (backRef.current) {
              backRef.current.scrollTop = event.currentTarget.scrollTop;
              backRef.current.scrollLeft = event.currentTarget.scrollLeft;
            }
          }}
          onKeyDown={(event) => {
            // Tab indents instead of leaving the field: YAML is all indentation.
            if (event.key !== "Tab" || event.shiftKey) return;
            event.preventDefault();
            const target = event.currentTarget;
            const { selectionStart, selectionEnd } = target;
            const next = `${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`;
            onChange(next);
            requestAnimationFrame(() => target.setSelectionRange(selectionStart + 2, selectionStart + 2));
          }}
          className={cn(
            CODE,
            "absolute inset-0 size-full resize-none overflow-auto bg-transparent text-transparent caret-fg outline-none selection:bg-accent-soft selection:text-transparent",
          )}
        />
      </div>
    </section>
  );
}
