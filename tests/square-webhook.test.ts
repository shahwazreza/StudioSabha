// Tests for SignatureVerifier and PaymentController (design milestone §3),
// implemented by the POST /api/webhooks/square route. The database is the
// in-memory fake. Covers REQ-12 and NFR-3, plus the white-box branch tests
// for verifySignature (lab §4). Square's order lookup and the email to Sabha
// are mocked, so nothing leaves the test.
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));
jest.mock("@/lib/square", () => ({ getSquareOrderRecipient: jest.fn() }));
jest.mock("@/lib/email", () => ({ emailArtist: jest.fn() }));

import crypto from "crypto";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/webhooks/square/route";
import { createServiceClient } from "@/lib/supabase/server";
import { getSquareOrderRecipient } from "@/lib/square";
import { emailArtist } from "@/lib/email";
import { fakeSupabase, FakeSupabase } from "./helpers/fake-supabase";

const mockClient = createServiceClient as jest.Mock;
const mockRecipient = getSquareOrderRecipient as jest.Mock;
const mockEmail = emailArtist as jest.Mock;

// What Square checkout saves on the order when it asks for a shipping address.
const RECIPIENT = {
  display_name: "Jane Doe",
  email_address: "jane@example.com",
  phone_number: "+15125550100",
  address: {
    address_line_1: "123 Main St",
    address_line_2: "Apt 4",
    locality: "Austin",
    administrative_district_level_1: "TX",
    postal_code: "78701",
    country: "US",
  },
};
const KEY = "test-signature-key";
const SITE = "https://studiosabha.test";

let db: FakeSupabase;

// Square signs: notification URL + raw body, HMAC-SHA256, base64.
function sign(body: string, key = KEY) {
  return crypto.createHmac("sha256", key).update(SITE + "/api/webhooks/square" + body).digest("base64");
}

function paymentEvent(squareOrderId = "sq-order-1") {
  return JSON.stringify({
    type: "payment.updated",
    data: { object: { payment: { id: "pay-1", order_id: squareOrderId, status: "COMPLETED" } } },
  });
}

function notify(body: string, signature: string | null) {
  const headers: Record<string, string> = signature ? { "x-square-hmacsha256-signature": signature } : {};
  return POST(new NextRequest(`${SITE}/api/webhooks/square`, { method: "POST", body, headers }));
}

beforeEach(() => {
  process.env.SQUARE_WEBHOOK_SIGNATURE_KEY = KEY;
  process.env.NEXT_PUBLIC_SITE_URL = SITE;
  db = fakeSupabase({
    orders: [{ id: "order-1", square_order_id: "sq-order-1", status: "pending", total_cents: 10000 }],
    order_items: [{ order_id: "order-1", artwork_id: "art-1", size_id: null, quantity: 1, title_snapshot: "Monsoon" }],
    artworks: [{ id: "art-1", status: "available", quantity_available: 1 }],
  });
  mockClient.mockReset();
  mockClient.mockReturnValue(db);
  mockRecipient.mockReset();
  mockRecipient.mockResolvedValue(RECIPIENT);
  mockEmail.mockReset();
  mockEmail.mockResolvedValue(true);
});

describe("PaymentController.handlePaymentCompleted (REQ-12)", () => {
  test("TC-05: a verified payment marks the order Paid and sells out the last copy", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    const res = await notify(body, sign(body));

    // Assert
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(db.tables.orders[0]).toMatchObject({ status: "paid", square_payment_id: "pay-1" });
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 0, status: "sold_out" });
  });

  test("TC-06: a repeated notification for an order already Paid does not reduce stock again", async () => {
    // Arrange: a print with 3 in stock, so a second decrement would show
    db.tables.artworks[0].quantity_available = 3;
    const body = paymentEvent();

    // Act: Square sends the same event twice
    const first = await notify(body, sign(body));
    const second = await notify(body, sign(body));

    // Assert
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 2, status: "available" });
  });
});

describe("PaymentController: buyer details and the email to Sabha", () => {
  test("TC-12: the buyer's name, email and shipping address from Square are saved on the order", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    await notify(body, sign(body));

    // Assert
    expect(mockRecipient).toHaveBeenCalledWith("sq-order-1");
    expect(db.tables.orders[0]).toMatchObject({
      status: "paid",
      customer_name: "Jane Doe",
      customer_email: "jane@example.com",
      shipping_address: {
        name: "Jane Doe",
        phone: "+15125550100",
        line1: "123 Main St",
        line2: "Apt 4",
        city: "Austin",
        state: "TX",
        postal_code: "78701",
        country: "US",
      },
    });
  });

  test("TC-13: Sabha is emailed what sold and where to ship it, with replies going to the buyer", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    await notify(body, sign(body));

    // Assert
    expect(mockEmail).toHaveBeenCalledTimes(1);
    const email = mockEmail.mock.calls[0][0];
    expect(email.subject).toBe("Sold: Monsoon, $100");
    expect(email.replyTo).toBe("jane@example.com");
    expect(email.text).toContain("Ship to:\nJane Doe\n123 Main St\nApt 4\nAustin, TX 78701\nUS\nPhone: +15125550100");
  });

  test("the sale email also comes as a designed HTML email, with the piece's photo", async () => {
    // Arrange: the piece has a photo and a web address
    Object.assign(db.tables.artworks[0], { slug: "monsoon", image_urls: ["https://cdn.test/monsoon.jpg"] });
    const body = paymentEvent();

    // Act
    await notify(body, sign(body));

    // Assert
    const { html } = mockEmail.mock.calls[0][0];
    expect(html).toContain("STUDIOSABHA");
    expect(html).toContain('src="https://cdn.test/monsoon.jpg"');
    expect(html).toContain(`href="${SITE}/artwork/monsoon"`);
  });

  test("if Square's order can't be read, the payment is still recorded using the payment's own details", async () => {
    // Arrange
    mockRecipient.mockRejectedValue(new Error("Square is down"));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    const body = JSON.stringify({
      type: "payment.updated",
      data: { object: { payment: {
        id: "pay-1", order_id: "sq-order-1", status: "COMPLETED", buyer_email_address: "jane@example.com",
        shipping_address: { first_name: "Jane", last_name: "Doe", address_line_1: "123 Main St", locality: "Austin" },
      } } },
    });

    // Act
    const res = await notify(body, sign(body));
    quiet.mockRestore();

    // Assert
    expect(res.status).toBe(200);
    expect(db.tables.orders[0]).toMatchObject({
      status: "paid",
      customer_name: "Jane Doe",
      customer_email: "jane@example.com",
      shipping_address: expect.objectContaining({ line1: "123 Main St", city: "Austin" }),
    });
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 0, status: "sold_out" });
  });

  test("blank placeholder fields from Square are ignored in favour of the payment's real details", async () => {
    // Arrange: what Square's sandbox sent: a recipient whose name is just spaces, no address
    mockRecipient.mockResolvedValue({ display_name: "  ", email_address: "", address: { address_line_1: " " } });
    const body = JSON.stringify({
      type: "payment.updated",
      data: { object: { payment: {
        id: "pay-1", order_id: "sq-order-1", status: "COMPLETED", buyer_email_address: "jane@example.com",
        shipping_address: { first_name: "Jane", last_name: "Doe", address_line_1: "123 Main St", locality: "Austin", country: "US" },
      } } },
    });

    // Act
    await notify(body, sign(body));

    // Assert
    expect(db.tables.orders[0]).toMatchObject({
      customer_name: "Jane Doe",
      customer_email: "jane@example.com",
      shipping_address: expect.objectContaining({ name: "Jane Doe", line1: "123 Main St", city: "Austin", country: "US" }),
    });
    expect(mockEmail.mock.calls[0][0].text).toContain("Ship to:\nJane Doe\n123 Main St\nAustin\nUS");
  });

  test("a payment that matches no website order (e.g. an in-person Square sale) is ignored", async () => {
    // Arrange
    const body = paymentEvent("sq-in-person");

    // Act
    const res = await notify(body, sign(body));

    // Assert
    expect(res.status).toBe(200);
    expect(db.writes.filter((w) => w.op === "rpc")).toHaveLength(0); // no stock taken
    expect(db.tables.orders[0].status).toBe("pending");
    expect(db.tables.artworks[0].quantity_available).toBe(1);
    expect(mockEmail).not.toHaveBeenCalled();
  });

  test("a repeated notification sends Sabha only one email", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    await notify(body, sign(body));
    await notify(body, sign(body));

    // Assert
    expect(mockEmail).toHaveBeenCalledTimes(1);
  });
});

describe("PaymentController: two people pay for the last copy", () => {
  test("TC-14: a payment for a piece that already sold is flagged 'needs refund' and Sabha is emailed", async () => {
    // Arrange: the last copy sold to someone else a moment ago
    db.tables.artworks[0] = { id: "art-1", status: "sold_out", quantity_available: 0 };
    const body = paymentEvent();

    // Act
    const res = await notify(body, sign(body));

    // Assert
    expect(res.status).toBe(200);
    expect(db.tables.orders[0]).toMatchObject({ status: "needs_refund", customer_email: "jane@example.com" });
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 0, status: "sold_out" });
    const email = mockEmail.mock.calls[0][0];
    expect(email.subject).toBe("Refund needed: Monsoon, $100");
    expect(email.text).toContain("Please refund this payment in your Square Dashboard");
    expect(email.replyTo).toBe("jane@example.com");
  });

  test("of two payments for the last copy, the first is paid and the second needs a refund", async () => {
    // Arrange: a second shopper's order for the same piece
    db.tables.orders.push({ id: "order-2", square_order_id: "sq-order-2", status: "pending", total_cents: 10000 });
    db.tables.order_items.push({ order_id: "order-2", artwork_id: "art-1", size_id: null, quantity: 1, title_snapshot: "Monsoon" });
    const first = paymentEvent("sq-order-1");
    const second = paymentEvent("sq-order-2");

    // Act
    await notify(first, sign(first));
    await notify(second, sign(second));

    // Assert
    expect(db.tables.orders.map((o) => o.status)).toEqual(["paid", "needs_refund"]);
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 0, status: "sold_out" });
  });

  test("a payment that arrives just after its 30-minute hold expired still counts if the piece is available", async () => {
    // Arrange
    db.tables.orders[0].status = "expired";
    const body = paymentEvent();

    // Act
    await notify(body, sign(body));

    // Assert
    expect(db.tables.orders[0].status).toBe("paid");
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 0, status: "sold_out" });
  });

  test("a sized piece: the bought size and the piece's total both go down", async () => {
    // Arrange: A3 x2 and A2 x1; the buyer chose A3
    db.tables.artworks[0].quantity_available = 3;
    db.tables.artwork_sizes = [
      { id: "size-a3", artwork_id: "art-1", quantity_available: 2 },
      { id: "size-a2", artwork_id: "art-1", quantity_available: 1 },
    ];
    db.tables.order_items[0].size_id = "size-a3";
    const body = paymentEvent();

    // Act
    await notify(body, sign(body));

    // Assert
    expect(db.tables.artwork_sizes.map((s) => s.quantity_available)).toEqual([1, 1]);
    expect(db.tables.artworks[0]).toMatchObject({ quantity_available: 2, status: "available" });
  });
});

describe("SignatureVerifier.verify (NFR-3)", () => {
  test("TC-09: a payment notification signed with the wrong key is rejected with 401 and changes nothing", async () => {
    // Arrange: a forged "payment completed" event for a real pending order
    const body = paymentEvent();

    // Act
    const res = await notify(body, sign(body, "attacker-key"));

    // Assert
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid signature" });
    expect(mockClient).not.toHaveBeenCalled();
    expect(db.writes).toHaveLength(0);
    expect(db.tables.orders[0].status).toBe("pending");
    expect(db.tables.artworks[0].quantity_available).toBe(1);
  });

  // White-box tests (lab §4): one test per branch of verifySignature.
  test("B1: a notification with no signature header is rejected with 401", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    const res = await notify(body, null);

    // Assert
    expect(res.status).toBe(401);
    expect(mockClient).not.toHaveBeenCalled();
  });

  test("B2: when the server has no signature key configured, every notification is rejected with 401", async () => {
    // Arrange
    const body = paymentEvent();
    const signature = sign(body);
    delete process.env.SQUARE_WEBHOOK_SIGNATURE_KEY;

    // Act
    const res = await notify(body, signature);

    // Assert
    expect(res.status).toBe(401);
    expect(mockClient).not.toHaveBeenCalled();
  });

  test("B3: a signature of the wrong length is rejected with 401", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    const res = await notify(body, "abc");

    // Assert
    expect(res.status).toBe(401);
    expect(mockClient).not.toHaveBeenCalled();
  });

  test("B4: a body changed after signing (same-length signature) is rejected with 401", async () => {
    // Arrange: signed for one order, then the order id is swapped
    const signature = sign(paymentEvent("sq-order-1"));
    const tampered = paymentEvent("sq-order-9");

    // Act
    const res = await notify(tampered, signature);

    // Assert
    expect(signature).toHaveLength(44);
    expect(res.status).toBe(401);
    expect(mockClient).not.toHaveBeenCalled();
  });

  test("a trailing slash on NEXT_PUBLIC_SITE_URL doesn't break the signature check", async () => {
    // Arrange: the address saved in the host's settings as "https://studiosabha.test/"
    process.env.NEXT_PUBLIC_SITE_URL = SITE + "/";
    const body = paymentEvent();

    // Act: Square signs with the address registered in its dashboard (no trailing slash)
    const res = await notify(body, sign(body));

    // Assert
    expect(res.status).toBe(200);
    expect(db.tables.orders[0].status).toBe("paid");
  });

  test("B5: a correctly signed notification is accepted with 200", async () => {
    // Arrange
    const body = paymentEvent();

    // Act
    const res = await notify(body, sign(body));

    // Assert
    expect(res.status).toBe(200);
    expect(mockClient).toHaveBeenCalledTimes(1);
  });
});
