"use client";

import { Download, ExternalLink, ZoomIn, ZoomOut } from "@/components/icons/platform-icons";
import { ViewerButton, type FileViewerProps } from "@/modules/files/components/viewers/file-viewer";
import { useState } from "react";

// "PDF viewer" from the canvas: a toolbar over the page. The pages are drawn
// by the browser's own PDF reader (page thumbnails need pdf.js, not shipped).

const ZOOMS = [50, 75, 100, 125, 150, 200];

export function PdfViewer({ entry, assetUrl, onDownload }: FileViewerProps) {
  const [zoom, setZoom] = useState(100);
  const url = assetUrl(entry.path);
  const step = (direction: 1 | -1) => {
    const index = ZOOMS.indexOf(zoom) + direction;
    if (index >= 0 && index < ZOOMS.length) setZoom(ZOOMS[index]!);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col items-stretch gap-3.5 rounded-[22px] bg-bg pt-3.5">
      <div className="flex shrink-0 items-center justify-center gap-2 px-4">
        <ViewerButton label="Zoom out" className="size-9" onClick={() => step(-1)}>
          <ZoomOut />
        </ViewerButton>
        <ViewerButton label="Zoom in" className="size-9" onClick={() => step(1)}>
          <ZoomIn />
        </ViewerButton>
        <span className="mx-1.5 w-12 text-center text-sm font-bold tabular-nums">{zoom}%</span>
        <span aria-hidden="true" className="h-[22px] w-px bg-line" />
        <span className="mx-1.5 min-w-0 truncate text-sm font-bold">{entry.name}</span>
        <ViewerButton label="Download" className="size-9" onClick={() => onDownload(entry)}>
          <Download />
        </ViewerButton>
        <ViewerButton label="Open in a new tab" className="size-9" onClick={() => window.open(url, "_blank", "noopener")}>
          <ExternalLink />
        </ViewerButton>
      </div>
      <iframe
        // A new zoom reloads the reader at that scale.
        key={zoom}
        title={entry.name}
        src={`${url}#zoom=${zoom}`}
        className="min-h-0 w-full flex-1 rounded-b-[22px] border-0 bg-surface-2"
      />
    </div>
  );
}
