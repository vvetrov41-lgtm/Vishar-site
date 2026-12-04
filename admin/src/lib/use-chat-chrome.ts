import { useEffect } from 'react';

/**
 * While a conversation is open on a phone, the conversation header replaces
 * the app bar (html.chat-open). The composer adds html.chat-composing while it
 * has focus so the tab bar steps aside for the keyboard. Both classes are
 * removed when the screen closes, whatever state it closed in.
 */
export function useChatChrome() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('chat-open');
    return () => {
      root.classList.remove('chat-open');
      root.classList.remove('chat-composing');
    };
  }, []);
}

/** scrollIntoView where the platform has it (test DOMs do not). */
export function reveal(node: Element | null, options: ScrollIntoViewOptions): void {
  if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(options);
}

/** window.scrollTo, skipped in test DOMs that only log "not implemented". */
export function scrollWindowTo(top: number, behavior: ScrollBehavior = 'auto'): void {
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return;
  window.scrollTo({ top, left: 0, behavior });
}

/**
 * Scroll to the very bottom of the page. The composer and the tab bar are
 * sticky siblings below the messages, so aligning the last message with the
 * viewport edge (scrollIntoView) would leave it hidden behind them; only the
 * true end of the document puts the newest message just above the composer.
 */
export function scrollWindowToEnd(behavior: ScrollBehavior = 'auto'): void {
  scrollWindowTo(document.documentElement.scrollHeight, behavior);
}
