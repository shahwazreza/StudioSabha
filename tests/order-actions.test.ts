// Tests for managing orders in the studio admin: the markShipped and
// markRefunded server actions. The database is the in-memory fake (logged in
// as the artist unless a test says otherwise) and the buyer email is mocked,
// so nothing is sent.
jest.mock("@/lib/supabase/server", () => ({ createClient: jest.fn() }));
jest.mock("@/lib/email", () => ({ emailBuyer: jest.fn() }));

import { markRefunded, markShipped } from "@/app/admin/order-actions";
import { createClient } from "@/lib/supabase/server";
import { emailBuyer } from "@/lib/email";
import { fakeSupabase, FakeSupabase } from "./helpers/fake-supabase";

const mockClient = createClient as jest.Mock;
const mockEmail = emailBuyer as jest.Mock;

let db: FakeSupabase;

function useDatabase({ admin = true, buyerEmail = "jane@example.com" as string | null } = {}) {
  db = fakeSupabase(
    {
      orders: [
        { id: "order-1", status: "paid", customer_name: "Jane Doe", customer_email: buyerEmail },
        { id: "order-2", status: "needs_refund", customer_name: "Sam Lee", customer_email: "sam@example.com" },
      ],
      order_items: [
        { order_id: "order-1", title_snapshot: "Monsoon (A3)" },
        { order_id: "order-2", title_snapshot: "Monsoon" },
      ],
    },
    { is_admin: () => admin }
  );
  mockClient.mockReturnValue(db);
}

beforeEach(() => {
  mockEmail.mockReset();
  mockEmail.mockResolvedValue(true);
  useDatabase();
});

describe("Mark as shipped", () => {
  test("TC-15: a paid order is marked shipped with its tracking, and the buyer is emailed a tracking link", async () => {
    // Arrange: done in beforeEach

    // Act
    const result = await markShipped("order-1", { carrier: " USPS ", trackingNumber: "9400 1000 0000", emailBuyer: true });

    // Assert
    expect(result).toEqual({ ok: true, emailed: true });
    expect(db.tables.orders[0]).toMatchObject({ status: "fulfilled", shipping_carrier: "USPS", tracking_number: "9400 1000 0000" });
    expect(Date.now() - new Date(db.tables.orders[0].shipped_at).getTime()).toBeLessThan(5000);
    expect(mockEmail).toHaveBeenCalledTimes(1);
    const email = mockEmail.mock.calls[0][0];
    expect(email.to).toBe("jane@example.com");
    expect(email.subject).toBe("Your StudioSabha order has shipped");
    expect(email.text).toContain("Hi Jane,");
    expect(email.text).toContain("Your order is on its way: Monsoon (A3).");
    expect(email.text).toContain("Tracking number: 9400 1000 0000");
    expect(email.text).toContain("Track it: https://tools.usps.com/go/TrackConfirmAction?tLabels=940010000000");
  });

  test("with 'Email the buyer' unticked, the order is marked shipped and no email is sent", async () => {
    // Act
    const result = await markShipped("order-1", { carrier: "UPS", trackingNumber: "1Z999", emailBuyer: false });

    // Assert
    expect(result).toEqual({ ok: true, emailed: false });
    expect(db.tables.orders[0].status).toBe("fulfilled");
    expect(mockEmail).not.toHaveBeenCalled();
  });

  test("carrier and tracking number are optional; the email then just says it's on its way", async () => {
    // Act
    await markShipped("order-1", { carrier: "", trackingNumber: "  ", emailBuyer: true });

    // Assert
    expect(db.tables.orders[0]).toMatchObject({ status: "fulfilled", shipping_carrier: null, tracking_number: null });
    const { text } = mockEmail.mock.calls[0][0];
    expect(text).not.toContain("Carrier:");
    expect(text).not.toContain("Tracking number:");
  });

  test("a carrier without a known tracking page gets the number but no link", async () => {
    // Act
    await markShipped("order-1", { carrier: "Canada Post", trackingNumber: "CP123", emailBuyer: true });

    // Assert
    const { text } = mockEmail.mock.calls[0][0];
    expect(text).toContain("Carrier: Canada Post");
    expect(text).toContain("Tracking number: CP123");
    expect(text).not.toContain("Track it:");
  });

  test("an order with no buyer email is still marked shipped, without an email", async () => {
    // Arrange
    useDatabase({ buyerEmail: null });

    // Act
    const result = await markShipped("order-1", { emailBuyer: true });

    // Assert
    expect(result).toEqual({ ok: true, emailed: false });
    expect(db.tables.orders[0].status).toBe("fulfilled");
    expect(mockEmail).not.toHaveBeenCalled();
  });

  test("if the email fails, the order is still marked shipped and the admin is told", async () => {
    // Arrange
    mockEmail.mockResolvedValue(false);

    // Act
    const result = await markShipped("order-1", { emailBuyer: true });

    // Assert
    expect(result).toEqual({ ok: true, emailed: false });
    expect(db.tables.orders[0].status).toBe("fulfilled");
  });

  test("an order already shipped can't be shipped again (no second email)", async () => {
    // Arrange
    await markShipped("order-1", { emailBuyer: true });

    // Act
    const again = await markShipped("order-1", { emailBuyer: true });

    // Assert
    expect(again.ok).toBe(false);
    expect(mockEmail).toHaveBeenCalledTimes(1);
  });

  test("a 'needs refund' order can't be marked shipped", async () => {
    // Act
    const result = await markShipped("order-2", { emailBuyer: true });

    // Assert
    expect(result.ok).toBe(false);
    expect(db.tables.orders[1].status).toBe("needs_refund");
    expect(mockEmail).not.toHaveBeenCalled();
  });
});

describe("Mark as refunded", () => {
  test("TC-16: a 'needs refund' order is marked refunded once Sabha has refunded it in Square", async () => {
    // Act
    const result = await markRefunded("order-2");

    // Assert
    expect(result).toEqual({ ok: true });
    expect(db.tables.orders[1].status).toBe("refunded");
    expect(Date.now() - new Date(db.tables.orders[1].refunded_at).getTime()).toBeLessThan(5000);
  });

  test("an ordinary paid order can't be marked refunded (only double sales need refunds)", async () => {
    // Act
    const result = await markRefunded("order-1");

    // Assert
    expect(result.ok).toBe(false);
    expect(db.tables.orders[0].status).toBe("paid");
  });
});

describe("Only the artist can manage orders", () => {
  test("TC-17: a logged-in account that isn't the artist can't mark orders shipped or refunded", async () => {
    // Arrange
    useDatabase({ admin: false });

    // Act
    const shipped = await markShipped("order-1", { emailBuyer: true });
    const refunded = await markRefunded("order-2");

    // Assert
    expect(shipped).toEqual({ ok: false, error: "Please log in again." });
    expect(refunded).toEqual({ ok: false, error: "Please log in again." });
    expect(db.writes).toHaveLength(0);
    expect(db.tables.orders.map((o) => o.status)).toEqual(["paid", "needs_refund"]);
    expect(mockEmail).not.toHaveBeenCalled();
  });
});
