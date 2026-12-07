// Tests for SignatureVerifier and PaymentController (design milestone §3),
// implemented by the POST /api/webhooks/square route. The database is the
// in-memory fake. Covers REQ-12 and NFR-3, plus the white-box branch tests
// for verifySignature (lab §4).
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));

import crypto from "crypto";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/webhooks/square/route";
import { createServiceClient } from "@/lib/supabase/server";
import { fakeSupabase, FakeSupabase } from "./helpers/fake-supabase";

const mockClient = createServiceClient as jest.Mock;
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
    orders: [{ id: "order-1", square_order_id: "sq-order-1", status: "pending" }],
    order_items: [{ order_id: "order-1", artwork_id: "art-1", size_id: null, quantity: 1 }],
    artworks: [{ id: "art-1", status: "available", quantity_available: 1 }],
  });
  mockClient.mockReset();
  mockClient.mockReturnValue(db);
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
