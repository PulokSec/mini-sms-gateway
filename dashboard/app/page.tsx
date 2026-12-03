import type { Metadata } from "next";
import { Landing } from "./_landing/landing";
import "./_landing/landing.css";

export const metadata: Metadata = {
  title: { absolute: "Mini SMS Gateway · multi-tenant SMS delivery you can trust" },
};

export default function HomePage() {
  return <Landing />;
}
