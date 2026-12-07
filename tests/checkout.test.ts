// Tests for CheckoutController (design milestone §3), implemented by the
// POST /api/checkout route. The database is the in-memory fake and Square is
// a stub, so no real order or payment link is ever created.
// Covers REQ-5, REQ-9, REQ-10 and REQ-11, plus the 30-minute checkout hold.
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));
jest.mock("@/lib/square", () => ({ createSquareCheckoutLink: jest.fn(), deleteSquarePaymentLink: jest.fn() }));

import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/checkout/route";
import { createServiceClient } from "@/lib/supabase/server";
import { createSquareCheckoutLink, deleteSquarePaymentLink } from "@/lib/square";
import { HOLD_COOKIE } from "@/lib/holds";
import { fakeSupabase, FakeSupabase, Row } from "./helpers/fake-supabase";

const mockClient = createServiceClient as jest.Mock;
const mockSquare = createSquareCheckoutLink as jest.Mock;
const mockDeleteLink = deleteSquarePaymentLink as jest.Mock;
const MINUTE = 60 * 1000;
const DAY = 24 * MINUTE * 60;

let db: FakeSupabase;

function artwork(overrides: Row = {}): Row {
  return {
    id: "art-1",
    title: "Monsoon",
    price_cents: 10000,
    compare_at_cents: null,
    sale_ends_at: null,
    status: "available",
    quantity_available: 1,
    ...overrides,
  };
}

const SIZES: Row[] = [
  { id: "size-a3", artwork_id: "art-1", label: "A3", price_cents: 4500, compare_at_cents: null, quantity_available: 2 },
  { id: "size-a2", artwork_id: "art-1", label: "A2", price_cents: 9000, compare_at_cents: null, quantity_available: 1 },
];

function useDatabase(artworks: Row[], sizes: Row[] = [], orders: Row[] = [], orderItems: Row[] = []) {
  db = fakeSupabase({ artworks, artwork_sizes: sizes, orders, order_items: orderItems });
  mockClient.mockReturnValue(db);
}

// An unpaid checkout another shopper started `minutesAgo` minutes ago.
function heldBy(orderId: string, minutesAgo: number, item: Row = {}) {
  return {
    order: {
      id: orderId,
      status: "pending",
      created_at: new Date(Date.now() - minutesAgo * MINUTE).toISOString(),
      square_payment_link_id: `link-${orderId}`,
      checkout_url: `https://square.test/pay/${orderId}`,
    },
    item: { order_id: orderId, artwork_id: "art-1", size_id: null, quantity: 1, ...item },
  };
}

function buyNow(body: object, cookie?: string) {
  return POST(
    new NextRequest("http://localhost/api/checkout", {
      method: "POST",
      body: JSON.stringify(body),
      headers: cookie ? { cookie: `${HOLD_COOKIE}=${cookie}` } : {},
    })
  );
}

function checkReserved(query: string, cookie?: string) {
  return GET(
    new NextRequest(`http://localhost/api/checkout?${query}`, {
      headers: cookie ? { cookie: `${HOLD_COOKIE}=${cookie}` } : {},
    })
  );
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://studiosabha.test";
  mockSquare.mockReset();
  mockSquare.mockResolvedValue({ checkoutUrl: "https://square.test/pay/1", orderId: "sq-order-1", paymentLinkId: "link-1" });
  mockDeleteLink.mockReset();
  mockDeleteLink.mockResolvedValue(undefined);
});

describe("CheckoutController.createCheckout", () => {
  test("TC-02: after the sale end date, checkout charges the original price (REQ-5)", async () => {
    // Arrange: $100 piece that was on sale for $80 until yesterday
    useDatabase([artwork({ price_cents: 8000, compare_at_cents: 10000, sale_ends_at: new Date(Date.now() - DAY).toISOString() })]);

    // Act
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ checkoutUrl: "https://square.test/pay/1" });
    expect(mockSquare).toHaveBeenCalledWith([expect.objectContaining({ title: "Monsoon", priceCents: 10000 })], expect.any(String));
    expect(db.tables.orders).toEqual([expect.objectContaining({ status: "pending", total_cents: 10000 })]);
  });

  test("TC-03: Buy now on a sold piece shows 'no longer available' and creates no order (REQ-10)", async () => {
    // Arrange: the last copy was sold a moment ago
    useDatabase([artwork({ status: "sold_out", quantity_available: 0 })]);

    // Act
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Sorry, this piece is no longer available." });
    expect(mockSquare).not.toHaveBeenCalled();
    expect(db.tables.orders ?? []).toHaveLength(0);
  });

  test("TC-04: a piece with sizes cannot start checkout until a size is chosen (REQ-11)", async () => {
    // Arrange
    useDatabase([artwork()], SIZES);

    // Act: no sizeId sent
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Please choose a size." });
    expect(mockSquare).not.toHaveBeenCalled();
    expect(db.tables.orders ?? []).toHaveLength(0);
  });

  test("with a size chosen, checkout uses that size's database price, not a price sent by the browser (REQ-11, REQ-9)", async () => {
    // Arrange
    useDatabase([artwork()], SIZES);

    // Act: a tampered request also sends its own price and title
    const res = await buyNow({ artworkId: "art-1", sizeId: "size-a3", priceCents: 1, title: "Free" });

    // Assert
    expect(res.status).toBe(200);
    expect(mockSquare).toHaveBeenCalledWith(
      [{ artworkId: "art-1", title: "Monsoon (A3)", priceCents: 4500, quantity: 1 }],
      "https://studiosabha.test/thank-you"
    );
    expect(db.tables.order_items).toEqual([expect.objectContaining({ size_label: "A3", price_cents_snapshot: 4500 })]);
  });

  test.each([
    { stock: 0, status: 409 },
    { stock: 1, status: 200 },
  ])("boundary: with $stock in stock, Buy now returns HTTP $status (REQ-10)", async ({ stock, status }) => {
    // Arrange
    useDatabase([artwork({ quantity_available: stock })]);

    // Act
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(res.status).toBe(status);
  });
});

describe("Checkout hold: Buy now holds a copy for 30 minutes", () => {
  test("TC-11: while one shopper is paying for the last copy, a second shopper is told it's reserved", async () => {
    // Arrange: a one-of-a-kind original
    useDatabase([artwork()]);

    // Act: two shoppers click Buy now, one after the other
    const first = await buyNow({ artworkId: "art-1" });
    const second = await buyNow({ artworkId: "art-1" });
    const body = await second.json();

    // Assert: only the first gets a Square page; the second learns when it frees up
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(body.error).toBe("Someone is checking out with this piece right now.");
    const minutesLeft = (new Date(body.reservedUntil).getTime() - Date.now()) / MINUTE;
    expect(minutesLeft).toBeGreaterThan(29);
    expect(minutesLeft).toBeLessThanOrEqual(30);
    expect(mockSquare).toHaveBeenCalledTimes(1);
    expect(db.tables.orders).toHaveLength(1);
  });

  test("the hold is saved on the order: its Square page, and a cookie for this browser", async () => {
    // Arrange
    useDatabase([artwork()]);

    // Act
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(db.tables.orders[0]).toMatchObject({
      status: "pending",
      square_order_id: "sq-order-1",
      square_payment_link_id: "link-1",
      checkout_url: "https://square.test/pay/1",
    });
    expect(res.cookies.get(HOLD_COOKIE)?.value).toBe(db.tables.orders[0].id);
  });

  test("the same browser clicking Buy now again (after Back) gets its own checkout, not 'reserved'", async () => {
    // Arrange: this browser already started checkout
    useDatabase([artwork()]);
    const first = await buyNow({ artworkId: "art-1" });
    const cookie = first.cookies.get(HOLD_COOKIE)!.value;

    // Act
    const again = await buyNow({ artworkId: "art-1" }, cookie);

    // Assert: same Square page, no second order
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ checkoutUrl: "https://square.test/pay/1" });
    expect(mockSquare).toHaveBeenCalledTimes(1);
    expect(db.tables.orders).toHaveLength(1);
  });

  test.each([
    { minutesAgo: 29, status: 409 },
    { minutesAgo: 31, status: 200 },
  ])("boundary: a hold started $minutesAgo minutes ago makes Buy now return HTTP $status", async ({ minutesAgo, status }) => {
    // Arrange
    const hold = heldBy("old-order", minutesAgo);
    useDatabase([artwork()], [], [hold.order], [hold.item]);

    // Act
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(res.status).toBe(status);
  });

  test("an expired hold's Square page is cancelled and its order marked expired", async () => {
    // Arrange: someone abandoned checkout 31 minutes ago
    const hold = heldBy("old-order", 31);
    useDatabase([artwork()], [], [hold.order], [hold.item]);

    // Act
    await buyNow({ artworkId: "art-1" });

    // Assert
    expect(mockDeleteLink).toHaveBeenCalledWith("link-old-order");
    expect(db.tables.orders.find((o) => o.id === "old-order")).toMatchObject({ status: "expired" });
  });

  test("if Square can't cancel an expired hold's page, the order stays pending to retry next time", async () => {
    // Arrange
    const hold = heldBy("old-order", 31);
    useDatabase([artwork()], [], [hold.order], [hold.item]);
    mockDeleteLink.mockRejectedValue(new Error("Square is down"));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});

    // Act
    const res = await buyNow({ artworkId: "art-1" });
    quiet.mockRestore();

    // Assert: the new shopper can still buy; the old order is left for a retry
    expect(res.status).toBe(200);
    expect(db.tables.orders.find((o) => o.id === "old-order")).toMatchObject({ status: "pending" });
  });

  test("expired checkouts older than a week are deleted to save space; paid orders are kept", async () => {
    // Arrange
    const eightDaysAgo = new Date(Date.now() - 8 * DAY).toISOString();
    useDatabase([artwork()], [], [
      { id: "abandoned", status: "expired", created_at: eightDaysAgo },
      { id: "sale", status: "paid", created_at: eightDaysAgo },
    ]);

    // Act
    await buyNow({ artworkId: "art-1" });

    // Assert
    const ids = db.tables.orders.map((o) => o.id);
    expect(ids).not.toContain("abandoned");
    expect(ids).toContain("sale");
  });

  test.each([
    { stock: 1, status: 409 },
    { stock: 2, status: 200 },
  ])("boundary: a print with $stock in stock and 1 copy held returns HTTP $status", async ({ stock, status }) => {
    // Arrange
    const hold = heldBy("other-shopper", 5);
    useDatabase([artwork({ is_print: true, quantity_available: stock })], [], [hold.order], [hold.item]);

    // Act
    const res = await buyNow({ artworkId: "art-1" });

    // Assert
    expect(res.status).toBe(status);
  });

  test("a hold on one size doesn't block another size", async () => {
    // Arrange: the only A2 is held; A3 is free
    const hold = heldBy("other-shopper", 5, { size_id: "size-a2" });
    useDatabase([artwork()], SIZES, [hold.order], [hold.item]);

    // Act
    const a2 = await buyNow({ artworkId: "art-1", sizeId: "size-a2" });
    const a3 = await buyNow({ artworkId: "art-1", sizeId: "size-a3" });

    // Assert
    expect(a2.status).toBe(409);
    expect(a3.status).toBe(200);
  });
});

describe("Checkout: Square's return address", () => {
  test("a trailing slash on NEXT_PUBLIC_SITE_URL still sends buyers to /thank-you (not //thank-you)", async () => {
    // Arrange
    process.env.NEXT_PUBLIC_SITE_URL = "https://studiosabha.test/";
    useDatabase([artwork()]);

    // Act
    await buyNow({ artworkId: "art-1" });

    // Assert
    expect(mockSquare).toHaveBeenCalledWith(expect.any(Array), "https://studiosabha.test/thank-you");
  });
});

describe("Checkout hold: the artwork page asks whether to show 'Reserved'", () => {
  test("another shopper's hold on the last copy shows as reserved", async () => {
    // Arrange
    const hold = heldBy("other-shopper", 5);
    useDatabase([artwork()], [], [hold.order], [hold.item]);

    // Act
    const res = await checkReserved("artworkId=art-1");
    const body = await res.json();

    // Assert
    expect(body.reserved).toBe(true);
    expect(new Date(body.reservedUntil).getTime()).toBeGreaterThan(Date.now() + 24 * MINUTE);
  });

  test("the shopper holding it doesn't see their own hold as reserved", async () => {
    // Arrange
    const hold = heldBy("my-order", 5);
    useDatabase([artwork()], [], [hold.order], [hold.item]);

    // Act
    const res = await checkReserved("artworkId=art-1", "my-order");

    // Assert
    expect(await res.json()).toEqual({ reserved: false });
  });

  test("with no holds, the piece isn't reserved", async () => {
    // Arrange
    useDatabase([artwork()]);

    // Act
    const res = await checkReserved("artworkId=art-1");

    // Assert
    expect(await res.json()).toEqual({ reserved: false });
  });
});
