// Pull a bottom sheet down to put it away.
//
// The sheet follows the finger, a short pull springs back and a long or quick
// one closes. It is an extra: Escape, the backdrop and choosing an item all
// still close the sheet, so nothing depends on being able to drag.

import { useRef, type PointerEvent, type RefObject } from 'react';

const CLOSE_AFTER_PX = 90;
const FLICK_PX_PER_MS = 0.6;

export function useSheetDrag(sheet: RefObject<HTMLElement>, onClose: () => void) {
  const start = useRef<{ id: number; y: number; at: number } | null>(null);

  const release = (event: PointerEvent, mayClose: boolean) => {
    const from = start.current;
    if (!from || from.id !== event.pointerId) return;
    start.current = null;
    const pulled = event.clientY - from.y;
    const speed = pulled / Math.max(1, event.timeStamp - from.at);
    if (mayClose && (pulled > CLOSE_AFTER_PX || (pulled > 24 && speed > FLICK_PX_PER_MS))) { onClose(); return; }
    if (sheet.current) { sheet.current.style.transition = ''; sheet.current.style.transform = ''; }
  };

  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.button !== 0) return;
      start.current = { id: event.pointerId, y: event.clientY, at: event.timeStamp };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event: PointerEvent) => {
      const from = start.current;
      if (!from || from.id !== event.pointerId || !sheet.current) return;
      sheet.current.style.transition = 'none';
      sheet.current.style.transform = `translateY(${Math.max(0, event.clientY - from.y)}px)`;
    },
    onPointerUp: (event: PointerEvent) => release(event, true),
    onPointerCancel: (event: PointerEvent) => release(event, false),
  };
}
