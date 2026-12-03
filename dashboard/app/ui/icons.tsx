// Small stroke icons (24x24, currentColor). Kept local so the dashboard has no icon dependency.
type P = { className?: string };
const I = ({ children, className }: P & { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round"
    strokeLinejoin="round" className={className} aria-hidden="true">{children}</svg>
);

export const IconOverview = (p: P) => <I {...p}><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></I>;
export const IconMessages = (p: P) => <I {...p}><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" /><path d="M8.5 10.5h7M8.5 14h4.5" /></I>;
export const IconChart = (p: P) => <I {...p}><path d="M3 3v18h18" /><rect x="7" y="12" width="3" height="6" rx="1" /><rect x="12" y="7" width="3" height="11" rx="1" /><rect x="17" y="10" width="3" height="8" rx="1" /></I>;
export const IconSend = (p: P) => <I {...p}><path d="m22 2-7 20-4-9-9-4 20-7Z" /><path d="M22 2 11 13" /></I>;
export const IconBolt = (p: P) => <I {...p}><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" /></I>;
export const IconSun = (p: P) => <I {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></I>;
export const IconMoon = (p: P) => <I {...p}><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" /></I>;
export const IconWallet = (p: P) => <I {...p}><path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5" /><circle cx="16.5" cy="14" r="1.2" /></I>;
export const IconCheck = (p: P) => <I {...p}><path d="M20 6 9 17l-5-5" /></I>;
export const IconX = (p: P) => <I {...p}><path d="M18 6 6 18M6 6l12 12" /></I>;
export const IconClock = (p: P) => <I {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></I>;
export const IconTower = (p: P) => <I {...p}><path d="M5 12.5a7 7 0 0 1 0-9M19 3.5a7 7 0 0 1 0 9M8 10a3.5 3.5 0 0 1 0-4M16 6a3.5 3.5 0 0 1 0 4" /><circle cx="12" cy="8" r="1.2" /><path d="m9 22 3-11 3 11M10 18h4" /></I>;
export const IconPlay = (p: P) => <I {...p}><path d="M7 4v16l13-8L7 4Z" /></I>;
export const IconStop = (p: P) => <I {...p}><rect x="6" y="6" width="12" height="12" rx="2" /></I>;
export const IconRefresh = (p: P) => <I {...p}><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5M3 21v-5h5" /></I>;
export const IconArrowLeft = (p: P) => <I {...p}><path d="M19 12H5M12 19l-7-7 7-7" /></I>;
export const IconInbox = (p: P) => <I {...p}><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6l3.5-7Z" /></I>;

/** Brand mark: a message bubble with signal waves on a violet gradient tile. */
export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="lg-tile" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6d5cf6" />
          <stop offset="1" stopColor="#06b6d4" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#lg-tile)" />
      <path d="M17 20a5 5 0 0 1 5-5h16a5 5 0 0 1 5 5v13a5 5 0 0 1-5 5H27l-7 6v-6.4A5 5 0 0 1 17 33V20Z" fill="#fff" />
      <circle cx="24" cy="26.5" r="2.3" fill="#6d5cf6" />
      <circle cx="30" cy="26.5" r="2.3" fill="#6d5cf6" />
      <circle cx="36" cy="26.5" r="2.3" fill="#6d5cf6" />
      <path d="M47 21a9 9 0 0 1 0 12M51.5 17a15 15 0 0 1 0 20" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" opacity=".9" />
    </svg>
  );
}
