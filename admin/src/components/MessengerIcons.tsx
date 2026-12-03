// Small glyphs for the Messages screens. Generic shapes, not provider logos:
// the channel is a hint beside the name, never decoration.

import type { DeliveryTone } from '../lib/messenger';
import type { InboxChannel } from '../lib/inbox-items';
import { useRouter } from '../lib/router';

const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

export function ChannelIcon({ channel, size = 14 }: { channel: InboxChannel; size?: number }) {
  if (channel === 'whatsapp') {
    return (
      <svg {...base} width={size} height={size} className="channel-icon channel-icon-whatsapp">
        <path d="M4 20l1.3-3.9A8 8 0 1 1 8 19z" />
        <path d="M9.5 9.2c.3 2.3 2.2 4.4 4.6 5l1-1.1 1.6.8-.4 1.5c-3.3.3-7.3-3.7-7-7l1.5-.4.8 1.6z" />
      </svg>
    );
  }
  if (channel === 'instagram') {
    return (
      <svg {...base} width={size} height={size} className="channel-icon channel-icon-instagram">
        <rect x="4" y="4" width="16" height="16" rx="5" />
        <circle cx="12" cy="12" r="3.6" />
        <circle cx="16.8" cy="7.2" r="0.6" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg {...base} width={size} height={size} className="channel-icon channel-icon-email">
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="m4.5 7 7.5 6 7.5-6" />
    </svg>
  );
}

export function DeliveryIcon({ tone, label }: { tone: DeliveryTone; label: string }) {
  const common = { ...base, width: 16, height: 16, 'aria-hidden': false as const, role: 'img', 'aria-label': label };
  if (tone === 'pending') {
    return <svg {...common} className="delivery delivery-pending"><title>{label}</title><circle cx="12" cy="12" r="7.5" /><path d="M12 8v4.5l2.5 1.5" /></svg>;
  }
  if (tone === 'failed') {
    return <svg {...common} className="delivery delivery-failed"><title>{label}</title><circle cx="12" cy="12" r="8" /><path d="M12 7.5v5.5M12 16.2v.3" /></svg>;
  }
  if (tone === 'sent') {
    return <svg {...common} className="delivery delivery-sent"><title>{label}</title><path d="m5 12.5 4.2 4L19 7" /></svg>;
  }
  return (
    <svg {...common} className={tone === 'read' ? 'delivery delivery-read' : 'delivery delivery-delivered'}>
      <title>{label}</title>
      <path d="m2.5 12.5 4.2 4L16 7" />
      <path d="m10.5 15.8.8.7L21 7" />
    </svg>
  );
}

export function SearchIcon() {
  return <svg {...base} width={18} height={18}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>;
}

export function MoreIcon() {
  return (
    <svg {...base} width={22} height={22}>
      <circle cx="12" cy="5.5" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18.5" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function BackIcon() {
  return <svg {...base} width={24} height={24}><path d="M15 5l-7 7 7 7" /></svg>;
}

export function SendIcon() {
  return <svg {...base} width={22} height={22}><path d="M4 12 20 4l-4 16-4-7z" /><path d="m12 13 8-9" /></svg>;
}

export function SparkIcon() {
  return <svg {...base} width={18} height={18}><path d="M12 3.5 13.8 9l5.7 1.8-5.7 1.8L12 18.5l-1.8-5.9-5.7-1.8L10.2 9z" /></svg>;
}

export function TranslateIcon() {
  return <svg {...base} width={18} height={18}><path d="M4 6h9M8.5 4v2M6 6c.5 3 2.6 5.5 5.5 6.8M11 6c-.6 3.3-2.8 6-6 7.5" /><path d="m13 20 3.5-8 3.5 8M14.2 17.3h4.6" /></svg>;
}

export function DownIcon() {
  return <svg {...base} width={20} height={20}><path d="m6 9 6 6 6-6" /></svg>;
}

export function Avatar({ label, hue, initials }: { label: string; hue: number; initials: string }) {
  return (
    <span className="msg-avatar" style={{ background: `hsl(${hue} 32% 28%)` }} aria-hidden="true" title={label}>
      {initials}
    </span>
  );
}

/**
 * The conversation's back control: an arrow-sized target that returns to the
 * exact list position (history back) or, opened directly, to the list.
 */
export function ChatBackLink({ to, label }: { to: string; label: string }) {
  const { goBack } = useRouter();
  return (
    <a
      href={`#${to}`}
      className="chat-icon-button chat-back"
      aria-label={label}
      title={label}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        goBack(to);
      }}
    >
      <BackIcon />
    </a>
  );
}
