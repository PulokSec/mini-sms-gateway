import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// iOS home-screen icon, rendered from the same mark as app/icon.svg.
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
        background: "linear-gradient(135deg, #6d5cf6, #06b6d4)" }}>
        <svg width="150" height="150" viewBox="0 0 64 64">
          <path d="M17 20a5 5 0 0 1 5-5h16a5 5 0 0 1 5 5v13a5 5 0 0 1-5 5H27l-7 6v-6.4A5 5 0 0 1 17 33V20Z" fill="#fff" />
          <circle cx="24" cy="26.5" r="2.3" fill="#6d5cf6" />
          <circle cx="30" cy="26.5" r="2.3" fill="#6d5cf6" />
          <circle cx="36" cy="26.5" r="2.3" fill="#6d5cf6" />
          <path d="M47 21a9 9 0 0 1 0 12M51.5 17a15 15 0 0 1 0 20" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" />
        </svg>
      </div>
    ),
    size,
  );
}
