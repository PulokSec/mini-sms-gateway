import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Sidebar } from "./components";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "Mini SMS Gateway", template: "%s · Mini SMS Gateway" },
  description: "Operations console: messages, tenant balances, live delivery and load testing.",
  applicationName: "Mini SMS Gateway",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f6fa" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0e17" },
  ],
};

// Applies the saved theme before first paint, so there is no light/dark flash.
const themeScript = `try{var t=localStorage.getItem("theme");if(t)document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        <Providers>
          <div className="shell">
            <Sidebar />
            <main className="content">{children}</main>
          </div>
        </Providers>
      </body>
    </html>
  );
}
