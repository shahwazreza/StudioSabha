// Site-wide constants. The artist's bio, exhibitions and highlights are
// editable in /admin/about (see lib/about.ts).

export const INSTAGRAM_HANDLE = "studiosabha";
export const INSTAGRAM_URL = `https://www.instagram.com/${INSTAGRAM_HANDLE}/`;

export const NAV_LINKS = [
  { href: "/", label: "Index" },
  { href: "/shop", label: "Shop" },
  { href: "/commissions", label: "Commissions" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

// The site's public address (NEXT_PUBLIC_SITE_URL) without a trailing slash,
// so "https://example.com/" and "https://example.com" both work. Square's
// webhook signature is checked against this exact address.
export function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "");
}
