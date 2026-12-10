"use client";

import { moveOver } from "@/lib/desktop/appearance";
import { useState, type DragEvent } from "react";

/**
 * Native drag and drop for "Edit home screen": while an item is dragged the
 * list shows where it would land, and the new order is committed on drop.
 * A drag cancelled outside the list (Esc, dropped elsewhere) changes nothing.
 */
export function useReorder<T extends string>(ids: T[], onCommit: (order: T[]) => void, enabled: boolean) {
  const [drag, setDrag] = useState<{ id: T; order: T[] } | null>(null);
  const order = drag?.order ?? ids;

  function itemProps(id: T) {
    if (!enabled) return {};
    return {
      draggable: true,
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", id);
        setDrag({ id, order: ids });
      },
      onDragOver: (event: DragEvent) => {
        if (!drag) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (id !== drag.id) setDrag({ id: drag.id, order: moveOver(drag.order, drag.id, id) });
      },
      onDrop: (event: DragEvent) => event.preventDefault(),
      onDragEnd: (event: DragEvent) => {
        if (drag && event.dataTransfer.dropEffect !== "none" && drag.order.join() !== ids.join()) onCommit(drag.order);
        setDrag(null);
      },
    };
  }

  return { order, dragging: drag?.id ?? null, itemProps };
}
