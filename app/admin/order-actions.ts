"use server";

import { createClient } from "@/lib/supabase/server";
import { emailBuyer } from "@/lib/email";
import { trackingUrl } from "@/lib/types";

export type OrderActionResult = { ok: true; emailed?: boolean } | { ok: false; error: string };

// Anyone could call a server action directly, so each one first checks that
// the logged-in account is the artist. The database rules check again.
async function adminClient() {
  const supabase = createClient();
  const { data: isAdmin, error } = await supabase.rpc("is_admin");
  return error || isAdmin !== true ? null : supabase;
}

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// A paid order is packed and sent: record the carrier and tracking number
// (both optional) and, if asked, email the buyer that it's on its way.
export async function markShipped(
  orderId: string,
  details: { carrier?: string; trackingNumber?: string; emailBuyer?: boolean }
): Promise<OrderActionResult> {
  const supabase = await adminClient();
  if (!supabase) return { ok: false, error: "Please log in again." };

  const carrier = clean(details.carrier, 40) || null;
  const trackingNumber = clean(details.trackingNumber, 60) || null;

  // Only an order still waiting to ship can be marked shipped.
  const { data: order } = await supabase
    .from("orders")
    .update({
      status: "fulfilled",
      shipped_at: new Date().toISOString(),
      shipping_carrier: carrier,
      tracking_number: trackingNumber,
    })
    .eq("id", orderId)
    .eq("status", "paid")
    .select("id, customer_name, customer_email")
    .maybeSingle();
  if (!order) return { ok: false, error: "This order couldn't be marked as shipped. Refresh the page and try again." };

  if (!details.emailBuyer || !order.customer_email) return { ok: true, emailed: false };

  const { data: items } = await supabase.from("order_items").select("title_snapshot").eq("order_id", order.id);
  const works = (items ?? []).map((i) => i.title_snapshot).join(", ") || "your order";
  const emailed = await emailBuyer({
    to: order.customer_email,
    ...shippedEmail(order.customer_name, works, carrier, trackingNumber),
  });
  return { ok: true, emailed };
}

// A "needs refund" order (two people paid for the last copy) after Sabha has
// refunded the payment in Square. Its stock was never taken, so nothing to restock.
export async function markRefunded(orderId: string): Promise<OrderActionResult> {
  const supabase = await adminClient();
  if (!supabase) return { ok: false, error: "Please log in again." };

  const { data: order } = await supabase
    .from("orders")
    .update({ status: "refunded", refunded_at: new Date().toISOString() })
    .eq("id", orderId)
    .eq("status", "needs_refund")
    .select("id")
    .maybeSingle();
  if (!order) return { ok: false, error: "This order couldn't be marked as refunded. Refresh the page and try again." };
  return { ok: true };
}

function shippedEmail(name: string | null, works: string, carrier: string | null, trackingNumber: string | null) {
  const firstName = name?.trim().split(/\s+/)[0];
  const link = trackingUrl(carrier, trackingNumber);
  return {
    subject: "Your StudioSabha order has shipped",
    text: [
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
    ].join("\n"),
  };
}
