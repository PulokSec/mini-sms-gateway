import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Mini SMS Gateway",
    short_name: "SMS Gateway",
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#0b0e17",
    theme_color: "#5b4cf0",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }, { src: "/apple-icon", sizes: "180x180", type: "image/png" }],
  };
}
