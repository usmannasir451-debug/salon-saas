import type { NextConfig } from "next";

// M-3 (pre-launch audit): security headers.
// Applied to every route.
const baseHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

// Clickjacking protection: no other site may frame the app. The public booking page
// (/book/...) is left frameable so a salon can embed it on its own website.
const noFrameHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
];

// The booking website builder shows its live preview (/booking-preview) in a frame on the same site only.
const sameOriginFrameHeaders = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
];

const nextConfig: NextConfig = {
  // Self-serve signup, the free trial, pricing and online billing were removed: customers start with a demo.
  // Old links and bookmarks go to the nearest page that still exists.
  async redirects() {
    return [
      { source: "/signup", destination: "/demo", permanent: false },
      { source: "/pricing", destination: "/demo", permanent: false },
      { source: "/billing", destination: "/dashboard", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: baseHeaders },
      { source: "/((?!book/|booking-preview).*)", headers: noFrameHeaders },
      { source: "/booking-preview", headers: sameOriginFrameHeaders },
    ];
  },
};

export default nextConfig;
