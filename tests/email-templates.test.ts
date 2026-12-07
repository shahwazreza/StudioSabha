// Tests for the branded HTML emails (lib/email-templates.ts): the right
// pieces appear in each email, and anything a visitor typed is escaped so it
// can't inject HTML into an email.
import { inquiryEmail, refundEmail, saleEmail, shippedEmail } from "@/lib/email-templates";

const SITE = "https://studiosabha.test";
const ITEM = { title: "Monsoon (A3)", imageUrl: "https://cdn.test/monsoon.jpg", href: `${SITE}/artwork/monsoon` };
const BUYER = {
  name: "Jane Doe",
  email: "jane@example.com",
  address: { name: "Jane Doe", phone: "+15125550100", line1: "123 Main St", line2: null, city: "Austin", state: "TX", postal_code: "78701", country: "US" },
};

beforeEach(() => {
  process.env.NEXT_PUBLIC_SITE_URL = SITE;
});

describe("Buyer emails", () => {
  test("the shipping email has the logo, the piece's photo, a tracking button and the commission banner", () => {
    // Act
    const { html, text } = shippedEmail("Jane Doe", [ITEM], "USPS", "9400 1000");

    // Assert
    expect(html).toContain("STUDIOSABHA");
    expect(html).toContain("Your piece has shipped.");
    expect(html).toContain('src="https://cdn.test/monsoon.jpg"');
    expect(html).toContain(`href="${SITE}/artwork/monsoon"`);
    expect(html).toContain('href="https://tools.usps.com/go/TrackConfirmAction?tLabels=94001000"');
    expect(html).toContain("Track your package");
    expect(html).toContain("Your wall.<br>Her drawing.");
    expect(html).toContain(`href="${SITE}/commissions"`);
    expect(text).toContain("Tracking number: 9400 1000");
  });

  test("without tracking details, the shipping email leaves out the tracking panel", () => {
    // Act
    const { html } = shippedEmail(null, [{ title: "Monsoon" }], null, null);

    // Assert
    expect(html).toContain("Good news: your order is packed");
    expect(html).not.toContain("Track your package");
    expect(html).not.toContain("Tracking number");
  });
});

describe("Studio emails (to Sabha)", () => {
  test("the sale email shows the price, ship-to address and buyer, without the commission banner", () => {
    // Act
    const { html, subject } = saleEmail([ITEM], 4500, BUYER);

    // Assert
    expect(subject).toBe("Sold: Monsoon (A3), $45");
    expect(html).toContain("You sold a piece!");
    expect(html).toContain("$45");
    expect(html).toContain("<strong>Jane Doe</strong><br>123 Main St<br>Austin, TX 78701<br>US");
    expect(html).toContain("+15125550100");
    expect(html).toContain('href="mailto:jane@example.com"');
    expect(html).toContain("Mark as shipped");
    expect(html).not.toContain("Her drawing.");
  });

  test("the refund email lists the three steps", () => {
    // Act
    const { html } = refundEmail([ITEM], 4500, BUYER);

    // Assert
    expect(html).toContain("Refund needed");
    expect(html).toContain("Transactions");
    expect(html).toContain("I&rsquo;ve refunded it");
  });

  test("the inquiry email shows the details and the message with its line breaks", () => {
    // Act
    const { html, subject } = inquiryEmail({
      typeLabel: "Commission", name: "Sam", email: "sam@example.com", subject: "Portrait of my dog",
      artworkLine: null, roughSize: "A3", photoCount: 2, message: "Hello!\nHere are some photos.",
    });

    // Assert
    expect(subject).toBe("Commission: Portrait of my dog");
    expect(html).toContain("Portrait of my dog");
    expect(html).toContain("2 attached");
    expect(html).toContain("Hello!<br>Here are some photos.");
  });
});

describe("Escaping what visitors type", () => {
  test("HTML in a name, address or message is shown as text, never run", () => {
    // Arrange
    const evil = '<script>alert("x")</script>';

    // Act
    const sale = saleEmail([{ title: "Monsoon" }], 4500, { ...BUYER, name: evil, address: { ...BUYER.address, name: evil, line1: evil } });
    const inquiry = inquiryEmail({
      typeLabel: "Question", name: evil, email: "a@b.co", subject: evil, artworkLine: null, roughSize: null, photoCount: 0, message: evil,
    });

    // Assert
    for (const { html } of [sale, inquiry]) {
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    }
  });
});
