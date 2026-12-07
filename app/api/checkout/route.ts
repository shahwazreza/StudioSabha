import { NextRequest, NextResponse } from "next/server";
import { createSquareCheckoutLink, deleteSquarePaymentLink } from "@/lib/square";
import { createServiceClient } from "@/lib/supabase/server";
import { saleEnded } from "@/lib/types";
import { siteUrl } from "@/lib/site";
import {
  HOLD_COOKIE,
  HOLD_COOKIE_MAX_AGE,
  activeHolds,
  expireStaleHolds,
  firstHoldEnds,
  heldQuantity,
  holdsFor,
} from "@/lib/holds";

// The availability check below reads cookies and the database on every call.
export const dynamic = "force-dynamic";

const RESERVED_MESSAGE = "Someone is checking out with this piece right now.";

// Single-item "Buy now". The browser only says WHICH piece (and which size);
// title and price always come from the database, so a shopper can't change
// what they pay.
export async function POST(req: NextRequest) {
  const { artworkId, sizeId } = (await req.json().catch(() => ({}))) as {
    artworkId?: string;
    sizeId?: string;
  };

  if (!artworkId || typeof artworkId !== "string") {
    return NextResponse.json({ error: "No artwork selected." }, { status: 400 });
  }

  const supabase = createServiceClient();
  const { data: artwork } = await supabase
    .from("artworks")
    .select("id, title, price_cents, compare_at_cents, sale_ends_at, status, quantity_available")
    .eq("id", artworkId)
    .maybeSingle();

  // Re-check stock right before checkout so two shoppers can't both buy the
  // last copy of a one-of-a-kind original.
  if (!artwork || artwork.status !== "available" || artwork.quantity_available < 1) {
    return NextResponse.json({ error: "Sorry, this piece is no longer available." }, { status: 409 });
  }
  // Pieces offered in several sizes: the chosen size sets the price and stock.
  const { data: sizes } = await supabase
    .from("artwork_sizes")
    .select("id, label, price_cents, compare_at_cents, quantity_available")
    .eq("artwork_id", artwork.id);
  let size: { id: string; label: string; price_cents: number; compare_at_cents: number | null; quantity_available: number } | null = null;
  if (sizes?.length) {
    size = sizes.find((s) => s.id === sizeId) ?? null;
    if (!size) {
      return NextResponse.json({ error: "Please choose a size." }, { status: 400 });
    }
    if (size.quantity_available < 1) {
      return NextResponse.json({ error: `Sorry, ${size.label} is sold out.` }, { status: 409 });
    }
  }

  // After the piece's "End sale on" date, the original price applies again.
  const ended = saleEnded(artwork);
  const effective = (price: number, original: number | null) => (ended && original && original > price ? original : price);
  const priceCents = size
    ? effective(size.price_cents, size.compare_at_cents)
    : effective(artwork.price_cents, artwork.compare_at_cents);
  if (!Number.isInteger(priceCents) || priceCents < 100) {
    return NextResponse.json({ error: "This piece isn't priced yet. Please ask about it instead." }, { status: 409 });
  }

  // Holds: copies other shoppers are paying for right now don't count as in stock.
  try {
    await expireStaleHolds(supabase);
  } catch (err) {
    console.error("Expiring old checkouts failed:", err);
  }
  const holds = holdsFor(await activeHolds(supabase), artwork.id, size?.id ?? null);

  // Same browser clicking Buy now again (e.g. after pressing Back on Square's
  // page): send it back to the checkout it already started.
  const ownOrderId = req.cookies.get(HOLD_COOKIE)?.value;
  const own = holds.find((h) => h.orderId === ownOrderId && h.checkoutUrl);
  if (own) return NextResponse.json({ checkoutUrl: own.checkoutUrl });

  const inStock = size ? size.quantity_available : artwork.quantity_available;
  if (inStock - heldQuantity(holds) < 1) {
    return NextResponse.json({ error: RESERVED_MESSAGE, reservedUntil: firstHoldEnds(holds) }, { status: 409 });
  }

  const item = {
    artworkId: artwork.id,
    title: size ? `${artwork.title} (${size.label})` : artwork.title,
    priceCents,
    quantity: 1,
  };

  let link: Awaited<ReturnType<typeof createSquareCheckoutLink>>;
  try {
    link = await createSquareCheckoutLink([item], `${siteUrl()}/thank-you`);
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Could not start checkout." }, { status: 500 });
  }

  // The pending order is the hold; the Square webhook flips it to "paid" and
  // takes the copy out of stock once payment actually completes.
  const { data: order } = await supabase
    .from("orders")
    .insert({
      square_order_id: link.orderId,
      square_payment_link_id: link.paymentLinkId,
      checkout_url: link.checkoutUrl,
      total_cents: item.priceCents,
      status: "pending",
    })
    .select()
    .single();
  const { error: itemError } = order
    ? await supabase.from("order_items").insert({
        order_id: order.id,
        artwork_id: item.artworkId,
        title_snapshot: item.title,
        price_cents_snapshot: item.priceCents,
        quantity: item.quantity,
        ...(size ? { size_id: size.id, size_label: size.label } : {}),
      })
    : { error: null };

  // Without a saved order a payment couldn't be matched to the piece, so
  // cancel the Square page rather than let it be paid.
  if (!order || itemError) {
    console.error("Saving the order failed:", itemError);
    if (order) await supabase.from("orders").delete().eq("id", order.id);
    await deleteSquarePaymentLink(link.paymentLinkId).catch((err) => console.error(err));
    return NextResponse.json({ error: "Could not start checkout." }, { status: 500 });
  }

  const res = NextResponse.json({ checkoutUrl: link.checkoutUrl });
  res.cookies.set(HOLD_COOKIE, order.id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/checkout",
    maxAge: HOLD_COOKIE_MAX_AGE,
  });
  return res;
}

// Is this piece (or size) held by another shopper right now? The artwork
// page asks so it can show "Reserved" instead of Buy now.
export async function GET(req: NextRequest) {
  const artworkId = req.nextUrl.searchParams.get("artworkId");
  const sizeId = req.nextUrl.searchParams.get("sizeId") || null;
  if (!artworkId) return NextResponse.json({ error: "No artwork selected." }, { status: 400 });

  const supabase = createServiceClient();
  const ownOrderId = req.cookies.get(HOLD_COOKIE)?.value;
  const holds = holdsFor(await activeHolds(supabase), artworkId, sizeId).filter((h) => h.orderId !== ownOrderId);
  if (!holds.length) return NextResponse.json({ reserved: false });

  const { data: stock } = sizeId
    ? await supabase.from("artwork_sizes").select("quantity_available").eq("id", sizeId).eq("artwork_id", artworkId).maybeSingle()
    : await supabase.from("artworks").select("quantity_available").eq("id", artworkId).maybeSingle();
  const inStock = stock?.quantity_available ?? 0;
  if (inStock - heldQuantity(holds) >= 1) return NextResponse.json({ reserved: false });

  return NextResponse.json({ reserved: true, reservedUntil: firstHoldEnds(holds) });
}
