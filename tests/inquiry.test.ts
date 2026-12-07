// Tests for the Inquiry API component (design milestone §2), implemented by
// the POST /api/contact route. The database and photo storage are the
// in-memory fake; Resend is mocked so no email is ever sent.
// Covers REQ-14 (reference photos) and NFR-4 (rate limit).
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));
jest.mock("resend", () => ({ Resend: jest.fn() }));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/contact/route";
import { createServiceClient } from "@/lib/supabase/server";
import { fakeSupabase, FakeSupabase, Row } from "./helpers/fake-supabase";

const mockClient = createServiceClient as jest.Mock;
const TWO_MB = 2 * 1024 * 1024;
const MINUTE = 60 * 1000;

let db: FakeSupabase;

function useDatabase(inquiries: Row[] = []) {
  db = fakeSupabase({ inquiries });
  mockClient.mockReturnValue(db);
}

// A small file that starts with the JPEG signature bytes (FF D8 FF).
function photo(bytes = 1024) {
  const data = new Uint8Array(bytes);
  data.set([0xff, 0xd8, 0xff, 0xe0]);
  return new File([data], "reference.jpg", { type: "image/jpeg" });
}

function sendInquiry({ email = "visitor@example.com", type = "commission", photos = 0, photoBytes = 1024 } = {}) {
  const form = new FormData();
  form.set("name", "Test Visitor");
  form.set("email", email);
  form.set("message", "Could you paint a portrait from these photos?");
  form.set("inquiry_type", type);
  for (let i = 0; i < photos; i++) form.append("photos", photo(photoBytes));
  return POST(new NextRequest("http://localhost/api/contact", { method: "POST", body: form }));
}

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  useDatabase();
});

describe("Inquiry API: reference photos on a Commission (REQ-14)", () => {
  test.each([
    { name: "at minimum", photos: 0, status: 200, error: undefined, saved: 1 },
    { name: "partition 1-5", photos: 3, status: 200, error: undefined, saved: 1 },
    { name: "TC-07 at maximum", photos: 5, status: 200, error: undefined, saved: 1 },
    { name: "TC-08 just above maximum", photos: 6, status: 400, error: "Please attach at most 5 photos.", saved: 0 },
    { name: "partition 6 or more", photos: 8, status: 400, error: "Please attach at most 5 photos.", saved: 0 },
  ])("$name: a Commission with $photos reference photos returns HTTP $status", async ({ photos, status, error, saved }) => {
    // Arrange: done in beforeEach (empty inquiries table)

    // Act
    const res = await sendInquiry({ photos });
    const body = await res.json();

    // Assert
    expect(res.status).toBe(status);
    expect(body.error).toBe(error);
    expect(db.tables.inquiries).toHaveLength(saved);
    expect(db.uploads).toHaveLength(saved ? photos : 0);
  });

  test.each([
    { label: "exactly 2 MB", bytes: TWO_MB, status: 200, error: undefined, saved: 1 },
    { label: "2 MB + 1 byte", bytes: TWO_MB + 1, status: 400, error: "One of the photos is too large.", saved: 0 },
  ])("boundary: a reference photo of $label returns HTTP $status", async ({ bytes, status, error, saved }) => {
    // Arrange: done in beforeEach

    // Act
    const res = await sendInquiry({ photos: 1, photoBytes: bytes });
    const body = await res.json();

    // Assert
    expect(res.status).toBe(status);
    expect(body.error).toBe(error);
    expect(db.tables.inquiries).toHaveLength(saved);
  });
});

describe("Inquiry API: rate limit (NFR-4)", () => {
  test("TC-10: the 4th inquiry from one email within 10 minutes gets a 'please wait' message", async () => {
    // Arrange: done in beforeEach (empty inquiries table)
    const statuses: number[] = [];
    let lastBody: { error?: string } = {};

    // Act: four inquiries in a row from the same address
    for (let i = 0; i < 4; i++) {
      const res = await sendInquiry({ type: "question" });
      statuses.push(res.status);
      lastBody = await res.json();
    }

    // Assert
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(lastBody.error).toMatch(/please wait/i);
    expect(db.tables.inquiries).toHaveLength(3);
  });

  test.each([
    { minutesAgo: 9, status: 429 },
    { minutesAgo: 11, status: 200 },
  ])("boundary: with 3 earlier inquiries sent $minutesAgo minutes ago, a new one returns HTTP $status", async ({ minutesAgo, status }) => {
    // Arrange
    const sentAt = new Date(Date.now() - minutesAgo * MINUTE).toISOString();
    useDatabase([1, 2, 3].map((n) => ({ id: `old-${n}`, email: "visitor@example.com", created_at: sentAt })));

    // Act
    const res = await sendInquiry({ type: "question" });

    // Assert
    expect(res.status).toBe(status);
  });
});
