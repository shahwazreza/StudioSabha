// Tests for CheckoutController (design milestone §3), implemented by the
// POST /api/checkout route. The database is the in-memory fake and Square is
// a stub, so no real order or payment link is ever created.
// Covers REQ-5, REQ-9, REQ-10 and REQ-11.
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));
jest.mock("@/lib/square", () => ({ createSquareCheckoutLink: jest.fn() }));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/checkout/route";
import { createServiceClient } from "@/lib/supabase/server";
import { createSquareCheckoutLink } from "@/lib/square";
import { fakeSupabase, FakeSupabase, Row } from "./helpers/fake-supabase";

const mockClient = createServiceClient as jest.Mock;
const mockSquare = createSquareCheckoutLink as jest.Mock;
const DAY = 24 * 60 * 60 * 1000;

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

function useDatabase(artworks: Row[], sizes: Row[] = []) {
  db = fakeSupabase({ artworks, artwork_sizes: sizes });
  mockClient.mockReturnValue(db);
}

function buyNow(body: object) {
  return POST(new NextRequest("http://localhost/api/checkout", { method: "POST", body: JSON.stringify(body) }));
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://studiosabha.test";
  mockSquare.mockReset();
  mockSquare.mockResolvedValue({ checkoutUrl: "https://square.test/pay/1", orderId: "sq-order-1" });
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
      "https://studiosabha.test/"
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
