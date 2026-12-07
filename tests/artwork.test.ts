// Unit tests for the Artwork entity (design milestone §3), whose pricing
// rules live in lib/types.ts. Covers REQ-5 (sale price and sale end date).
import { Artwork, pieceSale, saleEnded, saleInfo, shopOrder, withSaleExpiry } from "@/lib/types";

const DAY = 24 * 60 * 60 * 1000;

function makeArtwork(overrides: Partial<Artwork> = {}): Artwork {
  return {
    id: "art-1",
    title: "Monsoon",
    slug: "monsoon",
    description: null,
    medium: "Oil on canvas",
    dimensions: "24 x 36 in",
    price_cents: 10000,
    compare_at_cents: null,
    sale_ends_at: null,
    is_print: false,
    quantity_available: 1,
    image_urls: [],
    status: "available",
    catalogue_number: 1,
    edition: null,
    signed: true,
    marked_new_at: null,
    home_slide: false,
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
    ...overrides,
  };
}

describe("Artwork: sale price and sale end date (REQ-5)", () => {
  test("TC-01: before the sale end date, the sale price shows beside the original price", () => {
    // Arrange: a $100 piece on sale for $80 until tomorrow
    const artwork = makeArtwork({
      price_cents: 8000,
      compare_at_cents: 10000,
      sale_ends_at: new Date(Date.now() + DAY).toISOString(),
    });

    // Act
    const shown = withSaleExpiry(artwork);
    const sale = pieceSale(shown);

    // Assert
    expect(shown.price_cents).toBe(8000);
    expect(sale).toEqual({ was: "$100", save: "$20", percent: 20 });
  });

  const END = "2026-12-01T05:00:00.000Z"; // midnight, Dec 1, Eastern time
  const endMs = Date.parse(END);

  test.each([
    { label: "1 ms before the end date", saleEndsAt: END, now: endMs - 1, ended: false },
    { label: "exactly at the end date", saleEndsAt: END, now: endMs, ended: true },
    { label: "1 ms after the end date", saleEndsAt: END, now: endMs + 1, ended: true },
    { label: "a year later with no end date set", saleEndsAt: null, now: endMs + 365 * DAY, ended: false },
  ])("boundary: checked $label, the sale has ended = $ended", ({ saleEndsAt, now, ended }) => {
    // Arrange
    const artwork = makeArtwork({ price_cents: 8000, compare_at_cents: 10000, sale_ends_at: saleEndsAt });

    // Act
    const result = saleEnded(artwork, now);

    // Assert
    expect(result).toBe(ended);
  });

  test("negative: an 'original' price that is not higher than the price is never shown as a sale", () => {
    // Arrange: original lower than, equal to, or missing; or a $0 price
    const cases: [number, number | null][] = [
      [8000, 5000],
      [8000, 8000],
      [8000, null],
      [0, 5000],
    ];

    // Act
    const results = cases.map(([price, original]) => saleInfo(price, original));

    // Assert
    expect(results).toEqual([null, null, null, null]);
  });

  test("after the sale end date, the piece and each of its sizes go back to the original price", () => {
    // Arrange: sale ended yesterday; one size was discounted, one was not
    const artwork = makeArtwork({
      price_cents: 8000,
      compare_at_cents: 10000,
      sale_ends_at: new Date(Date.now() - DAY).toISOString(),
      sizes: [
        { id: "s1", artwork_id: "art-1", label: "A3", price_cents: 4500, compare_at_cents: 6000, quantity_available: 5, sort_order: 0 },
        { id: "s2", artwork_id: "art-1", label: "A2", price_cents: 9000, compare_at_cents: null, quantity_available: 2, sort_order: 1 },
      ],
    });

    // Act
    const shown = withSaleExpiry(artwork);

    // Assert
    expect(shown.price_cents).toBe(10000);
    expect(shown.compare_at_cents).toBeNull();
    expect(shown.sizes?.map((s) => s.price_cents)).toEqual([6000, 9000]);
    expect(pieceSale(shown)).toBeNull();
  });
});

describe("Shop order: NEW pieces first, then the most recently added", () => {
  const added = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();

  test("a piece added later goes to the top, even without the NEW label", () => {
    // Arrange: an older piece listed before a newer one
    const older = makeArtwork({ id: "older", created_at: added(30) });
    const newer = makeArtwork({ id: "newer", created_at: added(1) });

    // Act
    const order = shopOrder([older, newer]).map((a) => a.id);

    // Assert
    expect(order).toEqual(["newer", "older"]);
  });

  test("a NEW piece stays first however long ago it was added", () => {
    // Arrange: added 90 days ago but marked NEW yesterday, vs. a piece added today
    const markedNew = makeArtwork({ id: "marked-new", created_at: added(90), marked_new_at: added(1) });
    const addedToday = makeArtwork({ id: "added-today", created_at: added(0) });

    // Act
    const order = shopOrder([addedToday, markedNew]).map((a) => a.id);

    // Assert
    expect(order).toEqual(["marked-new", "added-today"]);
  });

  test("several NEW pieces: the most recently marked comes first, then the rest newest first", () => {
    // Arrange
    const pieces = [
      makeArtwork({ id: "plain-old", created_at: added(40) }),
      makeArtwork({ id: "new-earlier", created_at: added(5), marked_new_at: added(10) }),
      makeArtwork({ id: "plain-recent", created_at: added(2) }),
      makeArtwork({ id: "new-latest", created_at: added(50), marked_new_at: added(3) }),
    ];

    // Act
    const order = shopOrder(pieces).map((a) => a.id);

    // Assert
    expect(order).toEqual(["new-latest", "new-earlier", "plain-recent", "plain-old"]);
  });

  test("once the NEW label expires, the piece falls back to its place by date added", () => {
    // Arrange: marked NEW 61 days ago (NEW lasts 60 days)
    const expired = makeArtwork({ id: "expired-new", created_at: added(100), marked_new_at: added(61) });
    const recent = makeArtwork({ id: "recent", created_at: added(10) });

    // Act
    const order = shopOrder([expired, recent]).map((a) => a.id);

    // Assert
    expect(order).toEqual(["recent", "expired-new"]);
  });
});
