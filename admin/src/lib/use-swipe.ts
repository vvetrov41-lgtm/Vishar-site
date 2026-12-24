// Sideways swipe on a surface that also has previous and next buttons.
//
// Touch only: a mouse has the buttons, and dragging with one selects text.
// The surface follows the finger. Letting go early, or moving mostly up or
// down, puts it back and changes nothing.

import { useRef, type MouseEvent, type PointerEvent } from 'react';

const START_PX = 12;
const FLICK_PX_PER_MS = 0.45;

export type SwipeDirection = 'previous' | 'next';

/** What a finished swipe means; null when it was too short to mean anything. */
export function swipeResult(dx: number, elapsedMs: number, width: number): SwipeDirection | null {
  const far = Math.abs(dx) > Math.max(64, width * 0.28);
  const flick = Math.abs(dx) > 36 && Math.abs(dx) / Math.max(1, elapsedMs) > FLICK_PX_PER_MS;
  if (!far && !flick) return null;
  return dx < 0 ? 'next' : 'previous';
}

export function useSwipe(onSwipe: (direction: SwipeDirection) => void) {
  const gesture = useRef<{ id: number; x: number; y: number; at: number; sideways: boolean } | null>(null);
  const swallowClick = useRef(false);

  const finish = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const from = gesture.current;
    if (!from || from.id !== event.pointerId) return;
    gesture.current = null;
    event.currentTarget.style.transform = '';
    event.currentTarget.style.transition = '';
    if (!from.sideways) return;
    // The finger was dragging, so the day under it was not being chosen.
    swallowClick.current = true;
    window.setTimeout(() => { swallowClick.current = false; }, 0);
    if (!commit) return;
    const result = swipeResult(event.clientX - from.x, event.timeStamp - from.at, event.currentTarget.offsetWidth);
    if (result) onSwipe(result);
  };

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, sideways: false };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const from = gesture.current;
      if (!from || from.id !== event.pointerId) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      if (!from.sideways) {
        if (Math.abs(dy) > START_PX && Math.abs(dy) >= Math.abs(dx)) { gesture.current = null; return; }
        if (Math.abs(dx) < START_PX) return;
        from.sideways = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
      event.currentTarget.style.transition = 'none';
      event.currentTarget.style.transform = `translateX(${dx}px)`;
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => finish(event, true),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => finish(event, false),
    onClickCapture: (event: MouseEvent) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
