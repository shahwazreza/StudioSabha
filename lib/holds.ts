// Checkout holds: clicking Buy now holds that copy for HOLD_MINUTES, so
// nobody else can start paying for it at the same time. A hold is just the
// unpaid ("pending") order saved at checkout; nothing extra is stored and no
// scheduled job is needed: a pending order older than HOLD_MINUTES no longer
// counts, and the next Buy now anywhere on the site cancels its Square page.
import type { SupabaseClient } from "@supabase/supabase-js";
import { deleteSquarePaymentLink } from "@/lib/square";

export const HOLD_MINUTES = 30;
const HOLD_MS = HOLD_MINUTES * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Remembers which hold belongs to this browser, so pressing Back on Square's
// page and clicking Buy now again reuses it instead of being blocked by it.
export const HOLD_COOKIE = "studio_checkout";
export const HOLD_COOKIE_MAX_AGE = HOLD_MINUTES * 60;

export type Hold = {
  orderId: string;
  checkoutUrl: string | null;
  endsAt: string;
  artworkId: string | null;
  sizeId: string | null;
  quantity: number;
};

// Unpaid checkouts started within the last HOLD_MINUTES.
export async function activeHolds(supabase: SupabaseClient, now = Date.now()): Promise<Hold[]> {
  const { data: orders } = await supabase
    .from("orders")
    .select("id, created_at, checkout_url")
    .eq("status", "pending")
    .gte("created_at", new Date(now - HOLD_MS).toISOString());
  if (!orders?.length) return [];

  const { data: items } = await supabase
    .from("order_items")
    .select("order_id, artwork_id, size_id, quantity")
    .in("order_id", orders.map((o) => o.id));

  return (items ?? []).flatMap((item) => {
    const order = orders.find((o) => o.id === item.order_id);
    if (!order) return [];
    return [{
      orderId: order.id,
      checkoutUrl: order.checkout_url ?? null,
      endsAt: new Date(new Date(order.created_at).getTime() + HOLD_MS).toISOString(),
      artworkId: item.artwork_id ?? null,
      sizeId: item.size_id ?? null,
      quantity: item.quantity ?? 1,
    }];
  });
}

// Holds on one piece (or one of its sizes).
export function holdsFor(holds: Hold[], artworkId: string, sizeId: string | null) {
  return holds.filter((h) => h.artworkId === artworkId && h.sizeId === sizeId);
}

export function heldQuantity(holds: Hold[]) {
  return holds.reduce((sum, h) => sum + h.quantity, 0);
}

// When the first of these holds runs out.
export function firstHoldEnds(holds: Hold[]) {
  return holds.map((h) => h.endsAt).sort()[0] ?? null;
}

// Unpaid checkouts older than HOLD_MINUTES: delete their Square page (which
// also cancels the Square order) and mark them expired. If Square can't be
// reached, the order stays pending and is tried again next time. Expired
// orders are removed after a week to save database space.
export async function expireStaleHolds(supabase: SupabaseClient, now = Date.now()) {
  const { data: stale } = await supabase
    .from("orders")
    .select("id, square_payment_link_id")
    .eq("status", "pending")
    .lt("created_at", new Date(now - HOLD_MS).toISOString())
    .limit(20);

  await Promise.all(
    (stale ?? []).map(async (order) => {
      try {
        if (order.square_payment_link_id) await deleteSquarePaymentLink(order.square_payment_link_id);
      } catch (err) {
        console.error("Could not cancel an expired Square checkout:", err);
        return;
      }
      await supabase.from("orders").update({ status: "expired" }).eq("id", order.id).eq("status", "pending");
    })
  );

  await supabase
    .from("orders")
    .delete()
    .eq("status", "expired")
    .lt("created_at", new Date(now - 7 * DAY_MS).toISOString());
}
