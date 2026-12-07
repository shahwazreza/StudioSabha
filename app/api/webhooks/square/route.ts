import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { getSquareOrderRecipient, SquareAddress, SquareRecipient } from "@/lib/square";
import { emailArtist } from "@/lib/email";
import { ShippingAddress, formatPrice, shippingLines } from "@/lib/types";
import { siteUrl } from "@/lib/site";

type SquarePayment = {
  id: string;
  order_id?: string;
  status?: string;
  buyer_email_address?: string;
  shipping_address?: SquareAddress;
};

type Buyer = { name: string | null; email: string | null; address: ShippingAddress | null };

// Configure this URL in Square Developer Dashboard > Webhooks, subscribed to
// the "payment.updated" event. Docs:
// https://developer.squareup.com/docs/webhooks/overview
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get("x-square-hmacsha256-signature");

  if (!verifySignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const event = JSON.parse(rawBody);
  const payment: SquarePayment | undefined = event.type === "payment.updated" ? event.data?.object?.payment : undefined;
  if (payment?.status === "COMPLETED" && payment.order_id) {
    await recordPayment(payment, payment.order_id);
  }

  return NextResponse.json({ received: true });
}

async function recordPayment(payment: SquarePayment, squareOrderId: string) {
  const supabase = createServiceClient();

  // Only an unpaid order is marked paid: pending, or expired (its Square page
  // was paid just as the hold ran out). Square can send the same event more
  // than once; this makes sure stock is only taken off once. Payments that
  // match no website order (e.g. Sabha's in-person Square sales) are ignored.
  const { data: order } = await supabase
    .from("orders")
    .update({ status: "paid", square_payment_id: payment.id })
    .eq("square_order_id", squareOrderId)
    .in("status", ["pending", "expired"])
    .select()
    .maybeSingle();
  if (!order) return;

  const { data: items } = await supabase
    .from("order_items")
    .select("artwork_id, size_id, quantity, title_snapshot")
    .eq("order_id", order.id);

  // Take the sold copies out of stock (one locked step in the database). If
  // there's none left, someone else paid for the last copy first.
  let alreadySold = false;
  for (const item of items ?? []) {
    if (!item.artwork_id) continue;
    const { data: taken, error } = await supabase.rpc("take_stock", {
      p_artwork_id: item.artwork_id,
      p_size_id: item.size_id ?? null,
      p_quantity: item.quantity,
    });
    if (error) console.error("take_stock failed:", error.message);
    else if (taken === false) alreadySold = true;
  }

  const buyer = await buyerDetails(payment, squareOrderId);
  await supabase
    .from("orders")
    .update({
      status: alreadySold ? "needs_refund" : "paid",
      customer_name: buyer.name,
      customer_email: buyer.email,
      shipping_address: buyer.address,
    })
    .eq("id", order.id);

  const works = (items ?? []).map((i) => i.title_snapshot).join(", ") || "a piece";
  await emailArtist({
    ...(alreadySold ? refundEmail(works, order.total_cents, buyer) : saleEmail(works, order.total_cents, buyer)),
    replyTo: buyer.email,
  });
}

// Name, email, phone and shipping address from Square checkout. They're on
// the Square order; the payment's own fields are a fallback.
async function buyerDetails(payment: SquarePayment, squareOrderId: string): Promise<Buyer> {
  let recipient: SquareRecipient | null = null;
  try {
    recipient = await getSquareOrderRecipient(squareOrderId);
  } catch (err) {
    console.error("Could not read the buyer's details from Square:", err);
  }
  // Square can send placeholder fields that are blank or just spaces; treat
  // those as missing so the fallbacks below are used instead.
  const text = (value: string | undefined | null) => value?.trim() || null;
  const hasStreet = (addr: SquareAddress | undefined) => Boolean(text(addr?.address_line_1));
  const a = hasStreet(recipient?.address) ? recipient!.address! : hasStreet(payment.shipping_address) ? payment.shipping_address! : null;
  const name = text(recipient?.display_name) || text([a?.first_name, a?.last_name].map(text).filter(Boolean).join(" "));
  const email = text(recipient?.email_address) || text(payment.buyer_email_address);
  const address: ShippingAddress | null = a
    ? {
        name,
        phone: text(recipient?.phone_number),
        line1: text(a.address_line_1),
        line2: text(a.address_line_2),
        city: text(a.locality),
        state: text(a.administrative_district_level_1),
        postal_code: text(a.postal_code),
        country: text(a.country),
      }
    : null;
  return { name, email, address };
}

function contactLine(buyer: Buyer) {
  return buyer.email
    ? `Buyer's email: ${buyer.email} (reply to this email to write to them).`
    : "Square didn't send the buyer's email; you'll find it on the payment in your Square Dashboard.";
}

function saleEmail(works: string, totalCents: number, buyer: Buyer) {
  const shipTo = shippingLines(buyer.address);
  return {
    subject: `Sold: ${works}, ${formatPrice(totalCents)}`,
    text: [
      `You sold ${works} for ${formatPrice(totalCents)}.`,
      "",
      "Ship to:",
      ...(shipTo.length ? shipTo : ["(No address came through; check the payment in your Square Dashboard.)"]),
      ...(buyer.address?.phone ? [`Phone: ${buyer.address.phone}`] : []),
      "",
      contactLine(buyer),
      "",
      "This order is also in the studio admin under Orders.",
    ].join("\n"),
  };
}

function refundEmail(works: string, totalCents: number, buyer: Buyer) {
  return {
    subject: `Refund needed: ${works}, ${formatPrice(totalCents)}`,
    text: [
      `${buyer.name ?? "A buyer"} paid ${formatPrice(totalCents)} for ${works}, but it had already sold to someone else a moment earlier, so there's no copy left for them.`,
      "",
      "Please refund this payment in your Square Dashboard (Transactions) and let the buyer know.",
      contactLine(buyer),
      "",
      `The order is marked "Needs refund" in the studio admin under Orders.`,
    ].join("\n"),
  };
}

function verifySignature(rawBody: string, signature: string | null) {
  if (!signature || !process.env.SQUARE_WEBHOOK_SIGNATURE_KEY) return false;
  const hmac = crypto.createHmac("sha256", process.env.SQUARE_WEBHOOK_SIGNATURE_KEY);
  hmac.update(siteUrl() + "/api/webhooks/square" + rawBody);
  const expected = Buffer.from(hmac.digest("base64"));
  const given = Buffer.from(signature);
  // timingSafeEqual throws on different lengths, so check that first.
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
