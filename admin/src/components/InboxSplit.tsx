// The list and the conversation side by side on a wide screen.
//
// Answering five people meant ten screens: open, back, open, back. With room
// for both, the list stays and only the conversation changes. Narrower
// screens keep the two separate screens they have always had.
//
// The wrapper is the same element at every width and only the list comes and
// goes: resizing a window must not remount the conversation and lose a reply
// that is being typed.

import type { ReactNode } from 'react';
import { useMediaQuery } from '../lib/use-media-query';
import './InboxSplit.css';

export const INBOX_SPLIT_QUERY = '(min-width: 1180px)';

export function useInboxSplit(): boolean {
  return useMediaQuery(INBOX_SPLIT_QUERY);
}

export function InboxSplit({ list, children }: { list: ReactNode; children: ReactNode }) {
  const wide = useInboxSplit();
  return (
    <div className={wide ? 'inbox-split is-wide' : 'inbox-split'}>
      {wide ? <div className="inbox-split-list" key="list">{list}</div> : null}
      <div className="inbox-split-main" key="main">{children}</div>
    </div>
  );
}
