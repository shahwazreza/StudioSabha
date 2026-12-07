import { Resend } from "resend";

// Sends email through Resend. Email is a convenience on top of what's saved in
// the database, so it is skipped until Resend is set up, and a failure is
// logged and reported as false rather than stopping the request.
async function send({ to, subject, text, replyTo }: { to: string; subject: string; text: string; replyTo?: string | null }) {
  const { RESEND_API_KEY, RESEND_FROM_EMAIL } = process.env;
  if (!RESEND_API_KEY || !RESEND_FROM_EMAIL) return false;

  try {
    const { error } = await new Resend(RESEND_API_KEY).emails.send({
      from: RESEND_FROM_EMAIL,
      to,
      subject,
      text,
      ...(replyTo ? { reply_to: replyTo } : {}),
    });
    if (error) {
      console.error("Resend send failed:", error);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Resend send failed:", err);
    return false;
  }
}

// To Sabha (ARTIST_NOTIFY_EMAIL): new inquiries and sales.
export async function emailArtist({ subject, text, replyTo }: { subject: string; text: string; replyTo?: string | null }) {
  const to = process.env.ARTIST_NOTIFY_EMAIL;
  if (!to) return false;
  return send({ to, subject, text, replyTo });
}

// To a buyer (e.g. "your order has shipped"). Their replies go to Sabha.
export async function emailBuyer({ to, subject, text }: { to: string; subject: string; text: string }) {
  return send({ to, subject, text, replyTo: process.env.ARTIST_NOTIFY_EMAIL });
}
