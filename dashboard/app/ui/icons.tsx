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
export const IconSpark = (p: P) => <I {...p}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5" /></I>;
export const IconShield = (p: P) => <I {...p}><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" /></I>;
export const IconKey = (p: P) => <I {...p}><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9M17 6l3 3M14 9l2 2" /></I>;
export const IconRepeat = (p: P) => <I {...p}><path d="m17 2 4 4-4 4" /><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4" /><path d="M21 13v2a3 3 0 0 1-3 3H3" /></I>;
export const IconDatabase = (p: P) => <I {...p}><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></I>;
export const IconLayers = (p: P) => <I {...p}><path d="m12 2 10 5-10 5L2 7l10-5Z" /><path d="m2 12 10 5 10-5M2 17l10 5 10-5" /></I>;
export const IconWebhook = (p: P) => <I {...p}><path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" /><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" /><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" /></I>;
export const IconCoins = (p: P) => <I {...p}><circle cx="8" cy="8" r="6" /><path d="M18.1 10.4A6 6 0 1 1 10.3 18M7 6h1v4M16.7 13.9l.7.7-2.8 2.8" /></I>;
export const IconGauge = (p: P) => <I {...p}><path d="M12 14 15.5 9.5" /><path d="M3.3 18a10 10 0 1 1 17.4 0" /><circle cx="12" cy="14" r="1.5" /></I>;
export const IconText = (p: P) => <I {...p}><path d="M4 7V5h16v2M9 19h6M12 5v14" /></I>;
export const IconArrowRight = (p: P) => <I {...p}><path d="M5 12h14M12 5l7 7-7 7" /></I>;
export const IconCopy = (p: P) => <I {...p}><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></I>;
export const IconInbox =(p: P) => <I {...p}><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6l3.5-7Z" /></I>;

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
