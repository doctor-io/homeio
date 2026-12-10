"use client";

import { ChevronLeft, ChevronRight, Download, ExternalLink, ZoomIn, ZoomOut } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { ViewerButton, type FileViewerProps } from "@/modules/files/components/viewers/file-viewer";
import { useEffect, useState } from "react";

// "PDF viewer" from the canvas: page thumbnails on the left, a toolbar over
// the page. The page itself stays the browser's own PDF reader (search, text
// selection, print); pdf.js, loaded only here, draws the thumbnails.

const ZOOMS = [50, 75, 100, 125, 150, 200];
// ponytail: thumbnails for the first 200 pages; a longer document is read in the page view.
const MAX_THUMBNAILS = 200;
const THUMB_WIDTH = 112;

/** Each page drawn small, as images, in order; null until pdf.js has read the file. */
function useThumbnails(url: string) {
  const [pages, setPages] = useState<{ total: number; images: string[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPages(null);
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
        const task = pdfjs.getDocument({ url });
        const document = await task.promise;
        if (cancelled) return;
        const images: string[] = [];
        setPages({ total: document.numPages, images });
        for (let number = 1; number <= Math.min(document.numPages, MAX_THUMBNAILS) && !cancelled; number += 1) {
          const page = await document.getPage(number);
          const viewport = page.getViewport({ scale: 1 });
          const scaled = page.getViewport({ scale: (THUMB_WIDTH * 2) / viewport.width });
          const canvas = window.document.createElement("canvas");
          canvas.width = scaled.width;
          canvas.height = scaled.height;
          await page.render({ canvas, viewport: scaled }).promise;
          images.push(canvas.toDataURL("image/jpeg", 0.7));
          if (!cancelled) setPages({ total: document.numPages, images: [...images] });
        }
        void task.destroy();
      } catch {
        // Not readable by pdf.js (encrypted, damaged): the reader still shows what it can.
        if (!cancelled) setPages({ total: 0, images: [] });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);
  return pages;
}

export function PdfViewer({ entry, assetUrl, onDownload }: FileViewerProps) {
  const [zoom, setZoom] = useState(100);
  const [page, setPage] = useState<number | null>(null);
  const url = assetUrl(entry.path);
  const thumbnails = useThumbnails(url);
  const total = thumbnails?.total ?? 0;
  const step = (direction: 1 | -1) => {
    const index = ZOOMS.indexOf(zoom) + direction;
    if (index >= 0 && index < ZOOMS.length) setZoom(ZOOMS[index]!);
  };
  const go = (next: number) => setPage(Math.min(Math.max(1, next), total || 1));

  return (
    <div className="flex min-h-0 flex-1 gap-3.5 rounded-[22px] bg-bg pt-3.5 pl-3.5">
      {total > 0 ? (
        <nav aria-label="Pages" className="hidden w-[132px] shrink-0 flex-col gap-3 overflow-y-auto pb-3.5 @3xl/files:flex">
          {Array.from({ length: Math.min(total, MAX_THUMBNAILS) }, (_, index) => {
            const number = index + 1;
            const image = thumbnails?.images[index];
            return (
              <button
                key={number}
                type="button"
                aria-label={`Page ${number}`}
                aria-current={page === number ? "page" : undefined}
                onClick={() => setPage(number)}
                className="flex flex-col items-center gap-1.5 text-[12.5px] font-bold text-fg-2"
              >
                <span
                  className={cn(
                    "flex w-[112px] items-center justify-center overflow-hidden rounded-[10px] border-2 bg-surface shadow-[var(--shadow-hairline)]",
                    page === number ? "border-accent-fill" : "border-transparent",
                    image ? "" : "aspect-[3/4] animate-pulse",
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- drawn here by pdf.js. */}
                  {image ? <img src={image} alt="" className="w-full" /> : null}
                </span>
                {number}
              </button>
            );
          })}
        </nav>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-3.5 pr-3.5">
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
          <ViewerButton label="Zoom out" className="size-9" onClick={() => step(-1)}>
            <ZoomOut />
          </ViewerButton>
          <ViewerButton label="Zoom in" className="size-9" onClick={() => step(1)}>
            <ZoomIn />
          </ViewerButton>
          <span className="mx-1.5 w-12 text-center text-sm font-bold tabular-nums">{zoom}%</span>
          <span aria-hidden="true" className="h-[22px] w-px bg-line" />
          {total > 0 ? (
            <>
              <ViewerButton label="Previous page" className="size-9" onClick={() => go((page ?? 1) - 1)}>
                <ChevronLeft />
              </ViewerButton>
              <span className="text-sm font-bold tabular-nums">
                {page ? `Page ${page} of ${total}` : total === 1 ? "1 page" : `${total} pages`}
              </span>
              <ViewerButton label="Next page" className="size-9" onClick={() => go((page ?? 1) + 1)}>
                <ChevronRight />
              </ViewerButton>
              <span aria-hidden="true" className="h-[22px] w-px bg-line" />
            </>
          ) : null}
          <span className="mx-1.5 min-w-0 truncate text-sm font-bold">{entry.name}</span>
          <ViewerButton label="Download" className="size-9" onClick={() => onDownload(entry)}>
            <Download />
          </ViewerButton>
          <ViewerButton label="Open in a new tab" className="size-9" onClick={() => window.open(url, "_blank", "noopener")}>
            <ExternalLink />
          </ViewerButton>
        </div>
        <iframe
          // A new zoom or page reloads the reader there.
          key={`${zoom}-${page ?? 1}`}
          title={entry.name}
          // The board's rail and toolbar replace the browser's own; Ctrl+F still searches.
          src={`${url}#page=${page ?? 1}&zoom=${zoom}&toolbar=0&navpanes=0`}
          className="min-h-0 w-full flex-1 rounded-t-[22px] border-0 bg-surface-2"
        />
      </div>
    </div>
  );
}
