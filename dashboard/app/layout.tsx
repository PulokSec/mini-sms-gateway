import Link from "next/link";
import "./globals.css";
import { Providers } from "./providers";
import { LiveBadge } from "./components";

export const metadata = { title: "SMS Gateway — internal" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <header className="top">
            <strong>Mini SMS Gateway</strong>
            <nav>
              <Link href="/">Messages</Link>
              <Link href="/send">Send test message</Link>
            </nav>
            <LiveBadge />
          </header>
          <main>{children}</main>
        </Providers>
      </body>
    </html>
  );
}
