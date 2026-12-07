// Branded emails in the site's style: the red square + STUDIOSABHA wordmark,
// paper background, one red accent, square corners and 2px rules. Built with
// tables and inline styles because email apps ignore most modern CSS. Every
// email also has a plain-text version for apps that don't show HTML.
//
// Anything a visitor typed (names, addresses, messages) goes through esc().
import type { SupabaseClient } from "@supabase/supabase-js";
import { INSTAGRAM_HANDLE, INSTAGRAM_URL, siteUrl } from "@/lib/site";
import { ShippingAddress, formatPrice, shippingLines, trackingUrl } from "@/lib/types";

export type Email = { subject: string; text: string; html: string };

// One purchased piece as shown in an email.
export type EmailItem = { title: string; imageUrl?: string | null; href?: string | null };

export type EmailBuyer = { name: string | null; email: string | null; address: ShippingAddress | null };

const C = {
  paper: "#f3f2f2",
  surface: "#eae9e9",
  ink: "#201e1d",
  muted: "#6b6867",
  rule: "#9f9d9d", // the site's 40% ink divider, as a solid colour
  accent: "#ec3013",
  accentText: "#ae1800", // red that's readable at small sizes
};
const FONT = "'Archivo','Helvetica Neue',Helvetica,Arial,sans-serif";

export function esc(value: string | null | undefined) {
  return (value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Escaped text with line breaks kept.
function multiline(value: string) {
  return esc(value).replace(/\r?\n/g, "<br>");
}

// ---------- building blocks ----------

function kicker(text: string, color = C.accent) {
  return `<p style="margin:0 0 10px;font-family:${FONT};font-size:12px;line-height:1.4;letter-spacing:0.12em;text-transform:uppercase;color:${color}">${esc(text)}</p>`;
}

function heading(text: string) {
  return `<h1 class="h1" style="margin:0 0 18px;font-family:${FONT};font-size:36px;line-height:1;font-weight:800;letter-spacing:-0.04em;color:${C.ink}">${esc(text)}</h1>`;
}

function para(html: string, extra = "") {
  return `<p style="margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:1.55;color:${C.ink};${extra}">${html}</p>`;
}

function label(text: string) {
  return `<p style="margin:0 0 4px;font-family:${FONT};font-size:11px;line-height:1.4;letter-spacing:0.12em;text-transform:uppercase;color:${C.accent}">${esc(text)}</p>`;
}

function spacer(px: number) {
  return `<div style="height:${px}px;line-height:${px}px;font-size:0">&nbsp;</div>`;
}

function rule() {
  return `<div style="border-top:2px solid ${C.rule};height:0;line-height:0;font-size:0;margin:24px 0">&nbsp;</div>`;
}

// A solid "bulletproof" button that works in every email app.
function button(href: string, text: string, variant: "red" | "light" = "red") {
  const bg = variant === "red" ? C.accent : C.paper;
  const fg = variant === "red" ? C.paper : C.ink;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td bgcolor="${bg}" style="background:${bg}">
<a href="${esc(href)}" target="_blank" style="display:inline-block;padding:15px 20px;font-family:${FONT};font-size:15px;font-weight:800;line-height:1;color:${fg};text-decoration:none">${esc(text)} &rarr;</a>
</td></tr></table>`;
}

// The purchased pieces: photo, then title (linked to the artwork page).
function itemsBlock(items: EmailItem[], priceCents?: number) {
  return items
    .map((item, i) => {
      const title = item.href
        ? `<a href="${esc(item.href)}" target="_blank" style="color:${C.ink};text-decoration:none">${esc(item.title)}</a>`
        : esc(item.title);
      const image = item.imageUrl
        ? `<img src="${esc(item.imageUrl)}" alt="${esc(item.title)}" width="536" style="display:block;width:100%;max-width:536px;height:auto;border:0;margin:0 0 14px">`
        : "";
      const price =
        priceCents !== undefined && i === 0 && items.length === 1
          ? `<td align="right" valign="top" style="font-family:${FONT};font-size:18px;font-weight:800;color:${C.ink};white-space:nowrap;padding-left:12px">${esc(formatPrice(priceCents))}</td>`
          : "";
      return `${image}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ${
        i === items.length - 1 ? 4 : 22
      }px"><tr><td valign="top" style="font-family:${FONT};font-size:18px;line-height:1.3;font-weight:800;letter-spacing:-0.02em;color:${C.ink}">${title}</td>${price}</tr></table>`;
    })
    .join("");
}

function addressBlock(address: ShippingAddress | null) {
  const lines = shippingLines(address);
  if (!lines.length) {
    return para("No address came through. Check the payment in your Square Dashboard.", `color:${C.muted};font-size:15px`);
  }
  const html = lines.map((line, i) => (i === 0 && address?.name ? `<strong>${esc(line)}</strong>` : esc(line))).join("<br>");
  const phone = address?.phone ? `<br><span style="color:${C.muted}">${esc(address.phone)}</span>` : "";
  return `<p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.55;color:${C.ink}">${html}${phone}</p>`;
}

function buyerBlock(buyer: EmailBuyer) {
  const name = buyer.name ? `<strong>${esc(buyer.name)}</strong><br>` : "";
  const email = buyer.email
    ? `<a href="mailto:${esc(buyer.email)}" style="color:${C.ink}">${esc(buyer.email)}</a>`
    : `<span style="color:${C.muted}">No email came through</span>`;
  return `<p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.55;color:${C.ink}">${name}${email}</p>`;
}

// Two columns on wide screens, stacked on phones.
function twoColumns(left: string, right: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td class="col" valign="top" width="50%" style="padding:0 12px 16px 0">${left}</td>
<td class="col" valign="top" width="50%" style="padding:0 0 16px 0">${right}</td>
</tr></table>`;
}

// A grey panel, e.g. for tracking details or a quoted message.
function panel(html: string, accentBorder = false) {
  const border = accentBorder ? `border-left:4px solid ${C.accent};` : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td bgcolor="${C.surface}" style="background:${C.surface};${border}padding:18px 20px">${html}</td>
</tr></table>`;
}

// The red poster that closes the home page, as an email banner.
function commissionBanner() {
  return `<tr><td class="px" bgcolor="${C.accent}" style="background:${C.accent};padding:36px 32px">
<p style="margin:0 0 10px;font-family:${FONT};font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:${C.paper}">Commissions welcome</p>
<p class="poster" style="margin:0 0 16px;font-family:${FONT};font-size:46px;line-height:0.9;font-weight:800;letter-spacing:-0.05em;color:${C.paper}">Your wall.<br>Her drawing.</p>
<p style="margin:0 0 20px;font-family:${FONT};font-size:15px;line-height:1.55;color:${C.paper}">Share your idea and reference photos to get started.</p>
${button(`${siteUrl()}/commissions`, "Start a commission", "light")}
</td></tr>`;
}

function layout({
  preheader,
  content,
  audience,
}: {
  preheader: string;
  content: string;
  audience: "buyer" | "studio";
}) {
  const site = siteUrl();
  const year = new Date().getFullYear();
  const footer =
    audience === "buyer"
      ? `<p style="margin:0 0 6px;font-family:${FONT};font-size:13px;line-height:1.5;color:${C.ink}"><strong>STUDIOSABHA</strong> &nbsp;&middot;&nbsp; <a href="${esc(INSTAGRAM_URL)}" target="_blank" style="color:${C.ink}">@${esc(INSTAGRAM_HANDLE)}</a> &nbsp;&middot;&nbsp; <a href="${esc(site)}/contact" target="_blank" style="color:${C.ink}">Contact</a></p>
<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.5;color:${C.muted}">&copy; ${year} Sabha Sumaiya. All artwork and images &copy; Sabha Sumaiya. Payments by Square.</p>`
      : `<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.5;color:${C.muted}">Sent by your website, <a href="${esc(site)}" target="_blank" style="color:${C.muted}">StudioSabha</a>.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>StudioSabha</title>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;800&display=swap" rel="stylesheet">
<style>
body{margin:0;padding:0;background:${C.paper}}
a{text-underline-offset:3px}
@media (max-width:620px){
.px{padding-left:20px!important;padding-right:20px!important}
.h1{font-size:30px!important}
.poster{font-size:38px!important}
.col{display:block!important;width:100%!important;padding-right:0!important}
}
</style>
</head>
<body style="margin:0;padding:0;background:${C.paper}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.paper}">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.paper}" style="background:${C.paper}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${C.paper};border:2px solid ${C.rule}">
<tr><td class="px" style="padding:22px 32px;border-bottom:2px solid ${C.rule}">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="14" valign="middle" style="width:14px"><div style="width:14px;height:14px;background:${C.accent};font-size:0;line-height:0">&nbsp;</div></td>
<td style="padding-left:10px;font-family:${FONT};font-size:19px;line-height:1;font-weight:800;letter-spacing:-0.02em"><a href="${esc(site)}" target="_blank" style="color:${C.ink};text-decoration:none">STUDIOSABHA</a></td>
</tr></table>
</td></tr>
<tr><td class="px" style="padding:32px 32px 28px">
${content}
</td></tr>
${audience === "buyer" ? commissionBanner() : ""}
<tr><td class="px" style="padding:20px 32px;border-top:2px solid ${C.rule}">
${footer}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// ---------- the emails ----------

function worksTitle(items: EmailItem[]) {
  return items.map((i) => i.title).join(", ") || "a piece";
}

function contactLine(buyer: EmailBuyer) {
  return buyer.email
    ? `Buyer's email: ${buyer.email} (reply to this email to write to them).`
    : "Square didn't send the buyer's email; you'll find it on the payment in your Square Dashboard.";
}

// To Sabha when a payment completes.
export function saleEmail(items: EmailItem[], totalCents: number, buyer: EmailBuyer): Email {
  const works = worksTitle(items);
  const shipTo = shippingLines(buyer.address);
  const text = [
    `You sold ${works} for ${formatPrice(totalCents)}.`,
    "",
    "Ship to:",
    ...(shipTo.length ? shipTo : ["(No address came through; check the payment in your Square Dashboard.)"]),
    ...(buyer.address?.phone ? [`Phone: ${buyer.address.phone}`] : []),
    "",
    contactLine(buyer),
    "",
    "This order is also in the studio admin under Orders.",
  ].join("\n");

  const html = layout({
    audience: "studio",
    preheader: `${works} sold for ${formatPrice(totalCents)}. Here's where to ship it.`,
    content: [
      kicker("New order"),
      heading("You sold a piece!"),
      itemsBlock(items, totalCents),
      rule(),
      twoColumns(`${label("Ship to")}${addressBlock(buyer.address)}`, `${label("Buyer")}${buyerBlock(buyer)}`),
      panel(
        para(
          `<strong>Next:</strong> pack it up, then open <strong>Orders</strong> in the studio admin and click <strong>Mark as shipped</strong>. The buyer gets an email with the tracking number.`,
          "margin:0;font-size:15px"
        )
      ),
      buyer.email ? spacer(14) + para("Hit reply to write to the buyer.", `margin:0;font-size:14px;color:${C.muted}`) : "",
    ].join(""),
  });

  return { subject: `Sold: ${works}, ${formatPrice(totalCents)}`, text, html };
}

// To Sabha when someone paid for a piece that had already sold.
export function refundEmail(items: EmailItem[], totalCents: number, buyer: EmailBuyer): Email {
  const works = worksTitle(items);
  const text = [
    `${buyer.name ?? "A buyer"} paid ${formatPrice(totalCents)} for ${works}, but it had already sold to someone else a moment earlier, so there's no copy left for them.`,
    "",
    "Please refund this payment in your Square Dashboard (Transactions) and let the buyer know.",
    contactLine(buyer),
    "",
    `The order is marked "Needs refund" in the studio admin under Orders.`,
  ].join("\n");

  const steps = [
    "Refund the payment in your Square Dashboard, under <strong>Transactions</strong>.",
    "Let the buyer know. Hit reply to write to them.",
    "In the studio admin, open <strong>Orders</strong> and click <strong>I&rsquo;ve refunded it</strong>.",
  ]
    .map((step, i) => para(`<strong style="color:${C.accent}">${i + 1}.</strong>&nbsp; ${step}`, "margin:0 0 8px;font-size:15px"))
    .join("");

  const html = layout({
    audience: "studio",
    preheader: `${buyer.name ?? "A buyer"} paid for ${works}, but it had already sold. It needs a refund.`,
    content: [
      kicker("Action needed", C.accentText),
      heading("Refund needed"),
      para(
        `${esc(buyer.name ?? "A buyer")} paid <strong>${esc(formatPrice(totalCents))}</strong> for ${esc(works)}, but it had already sold to someone else a moment earlier, so there&rsquo;s no copy left for them.`
      ),
      itemsBlock(items),
      rule(),
      label("What to do"),
      steps,
      spacer(10),
      label("Buyer"),
      buyerBlock(buyer),
    ].join(""),
  });

  return { subject: `Refund needed: ${works}, ${formatPrice(totalCents)}`, text, html };
}

// To the buyer when Sabha marks the order shipped.
export function shippedEmail(
  name: string | null,
  items: EmailItem[],
  carrier: string | null,
  trackingNumber: string | null
): Email {
  const works = worksTitle(items);
  const firstName = name?.trim().split(/\s+/)[0];
  const link = trackingUrl(carrier, trackingNumber);
  const text = [
    firstName ? `Hi ${firstName},` : "Hello,",
    "",
    `Your order is on its way: ${works}.`,
    ...(carrier || trackingNumber ? [""] : []),
    ...(carrier ? [`Carrier: ${carrier}`] : []),
    ...(trackingNumber ? [`Tracking number: ${trackingNumber}`] : []),
    ...(link ? [`Track it: ${link}`] : []),
    "",
    "If you have any questions, just reply to this email.",
    "",
    "Thank you for your order,",
    "StudioSabha",
  ].join("\n");

  const tracking =
    carrier || trackingNumber
      ? panel(
          [
            carrier ? `${label("Carrier")}${para(esc(carrier), "margin:0 0 12px;font-size:16px;font-weight:600")}` : "",
            trackingNumber
              ? `${label("Tracking number")}${para(esc(trackingNumber), `margin:0 0 ${link ? 16 : 0}px;font-size:16px;font-weight:600;word-break:break-all`)}`
              : "",
            link ? button(link, "Track your package") : "",
          ].join("")
        ) + spacer(22)
      : "";

  const html = layout({
    audience: "buyer",
    preheader: `${works} is on its way to you.`,
    content: [
      kicker("On its way"),
      heading(items.length > 1 ? "Your order has shipped." : "Your piece has shipped."),
      para(`${firstName ? `Hi ${esc(firstName)}, good` : "Good"} news: your order is packed and on its way to you.`),
      spacer(6),
      itemsBlock(items),
      spacer(18),
      tracking,
      para("Questions about your order? Just reply to this email."),
      para(`Thank you for your order,<br><strong>StudioSabha</strong>`, "margin:0"),
    ].join(""),
  });

  return { subject: "Your StudioSabha order has shipped", text, html };
}

// To Sabha when someone sends the contact or commission form.
export function inquiryEmail(details: {
  typeLabel: string;
  name: string;
  email: string;
  subject: string | null;
  artworkLine: string | null;
  roughSize: string | null;
  photoCount: number;
  message: string;
}): Email {
  const { typeLabel, name, email, subject, artworkLine, roughSize, photoCount, message } = details;
  const header = [
    `${typeLabel} from ${name} <${email}>`,
    artworkLine ? `About: ${artworkLine}` : "",
    subject ? `Subject: ${subject}` : "",
    roughSize ? `Rough size: ${roughSize}` : "",
    photoCount ? `Reference photos: ${photoCount} (view them in the studio admin under Inquiries)` : "",
  ].filter(Boolean);

  const rows: [string, string][] = [
    ["From", `<strong>${esc(name)}</strong><br><a href="mailto:${esc(email)}" style="color:${C.ink}">${esc(email)}</a>`],
    ...(artworkLine ? [["About", esc(artworkLine)] as [string, string]] : []),
    ...(roughSize ? [["Rough size", esc(roughSize)] as [string, string]] : []),
    ...(photoCount
      ? [["Reference photos", `${photoCount} attached. View them in the studio admin under <strong>Inquiries</strong>.`] as [string, string]]
      : []),
  ];

  const html = layout({
    audience: "studio",
    preheader: `${typeLabel} from ${name}: ${message.slice(0, 90)}`,
    content: [
      kicker(typeLabel),
      heading(subject || `Message from ${name}`),
      rows.map(([k, v]) => `${label(k)}${para(v, "margin:0 0 16px;font-size:15px")}`).join(""),
      panel(para(multiline(message), "margin:0;font-size:15px"), true),
      spacer(16),
      para(`Hit reply to answer ${esc(name)}.`, `margin:0;font-size:14px;color:${C.muted}`),
    ].join(""),
  });

  return {
    subject: `${typeLabel}: ${subject ?? `message from ${name}`}`,
    text: `${header.join("\n")}\n\n${message}`,
    html,
  };
}

// Photo and artwork-page link for each ordered piece, for the emails above.
export async function loadEmailItems(
  supabase: SupabaseClient,
  items: { title_snapshot: string; artwork_id?: string | null }[]
): Promise<EmailItem[]> {
  const ids = Array.from(new Set(items.map((i) => i.artwork_id).filter((id): id is string => Boolean(id))));
  const { data: artworks } = ids.length
    ? await supabase.from("artworks").select("id, slug, image_urls").in("id", ids)
    : { data: [] as { id: string; slug: string | null; image_urls: string[] | null }[] };
  return items.map((item) => {
    const artwork = artworks?.find((a) => a.id === item.artwork_id);
    return {
      title: item.title_snapshot,
      imageUrl: artwork?.image_urls?.[0] ?? null,
      href: artwork?.slug ? `${siteUrl()}/artwork/${artwork.slug}` : null,
    };
  });
}
