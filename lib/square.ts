// Thin wrapper around Square's Checkout and Orders APIs using plain fetch, so
// we don't need the full Square SDK. Docs: https://developer.squareup.com/docs/checkout-api/overview

const SQUARE_BASE_URL =
  process.env.SQUARE_ENVIRONMENT === "production"
    ? "https://connect.squareup.com"
    : "https://connect.squareupsandbox.com";

function squareHeaders() {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.SQUARE_ACCESS_TOKEN}`,
    "Square-Version": "2024-08-21",
  };
}

type CheckoutItem = {
  artworkId: string;
  title: string;
  priceCents: number;
  quantity: number;
};

// Creates a hosted Square Checkout page and returns its URL.
// The shopper is redirected there to enter payment details; Square handles
// PCI compliance, so no card data ever touches our server. Square also asks
// for the buyer's shipping address (no shipping fee is charged).
export async function createSquareCheckoutLink(
  items: CheckoutItem[],
  redirectUrl: string
) {
  const res = await fetch(`${SQUARE_BASE_URL}/v2/online-checkout/payment-links`, {
    method: "POST",
    headers: squareHeaders(),
    body: JSON.stringify({
      idempotency_key: crypto.randomUUID(),
      order: {
        location_id: process.env.SQUARE_LOCATION_ID,
        line_items: items.map((item) => ({
          name: item.title,
          quantity: String(item.quantity),
          base_price_money: {
            amount: item.priceCents,
            currency: "USD",
          },
          metadata: { artwork_id: item.artworkId },
        })),
      },
      checkout_options: {
        redirect_url: redirectUrl,
        ask_for_shipping_address: true,
      },
    }),
  });

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`Square checkout link failed: ${res.status} ${errorBody}`);
  }

  const data = await res.json();
  return {
    checkoutUrl: data.payment_link.url as string,
    orderId: data.payment_link.order_id as string,
    paymentLinkId: data.payment_link.id as string,
  };
}

// Deletes a checkout page; Square also cancels its order, so it can no longer
// be paid. A page that is already gone counts as done.
export async function deleteSquarePaymentLink(paymentLinkId: string) {
  const res = await fetch(
    `${SQUARE_BASE_URL}/v2/online-checkout/payment-links/${encodeURIComponent(paymentLinkId)}`,
    { method: "DELETE", headers: squareHeaders() }
  );
  if (!res.ok && res.status !== 404) {
    throw new Error(`Square delete payment link failed: ${res.status} ${await res.text()}`);
  }
}

// Square's address format (also used on payments).
export type SquareAddress = {
  address_line_1?: string;
  address_line_2?: string;
  locality?: string;
  administrative_district_level_1?: string;
  postal_code?: string;
  country?: string;
  first_name?: string;
  last_name?: string;
};

export type SquareRecipient = {
  display_name?: string;
  email_address?: string;
  phone_number?: string;
  address?: SquareAddress;
};

// Who to ship to. Checkout saves the buyer's name, email, phone and address on
// the Square order's shipment fulfillment.
export async function getSquareOrderRecipient(orderId: string): Promise<SquareRecipient | null> {
  const res = await fetch(`${SQUARE_BASE_URL}/v2/orders/${encodeURIComponent(orderId)}`, {
    headers: squareHeaders(),
  });
  if (!res.ok) {
    throw new Error(`Square get order failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  const fulfillments: { shipment_details?: { recipient?: SquareRecipient } }[] = data.order?.fulfillments ?? [];
  return fulfillments.find((f) => f.shipment_details?.recipient)?.shipment_details?.recipient ?? null;
}
