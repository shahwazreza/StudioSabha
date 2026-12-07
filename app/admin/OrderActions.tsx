"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { markRefunded, markShipped } from "./order-actions";
import { CARRIERS } from "@/lib/types";

// "Mark as shipped": opens a short form for the carrier and tracking number
// (both optional) and whether to email the buyer.
export function ShipOrderButton({ orderId, buyerEmail }: { orderId: string; buyerEmail: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [carrier, setCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [notifyBuyer, setNotifyBuyer] = useState(Boolean(buyerEmail));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const result = await markShipped(orderId, { carrier, trackingNumber, emailBuyer: notifyBuyer }).catch(() => null);
    setSaving(false);
    if (!result || !result.ok) {
      setError(result?.error ?? "Something went wrong. Please try again.");
      return;
    }
    if (notifyBuyer && !result.emailed) {
      window.alert(`Marked as shipped, but the email to the buyer didn’t go out. You can let them know yourself at ${buyerEmail}.`);
    }
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn btn-primary px-4 py-3 text-[15px]">
        Mark as shipped
      </button>
    );
  }

  const carrierListId = `carriers-${orderId}`;
  return (
    <form onSubmit={submit} className="flex max-w-[520px] flex-col gap-3 border-2 border-rule p-4">
      <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
        <div className="field">
          <label htmlFor={`carrier-${orderId}`}>Carrier</label>
          <input
            id={`carrier-${orderId}`}
            list={carrierListId}
            value={carrier}
            onChange={(e) => setCarrier(e.target.value)}
            placeholder="e.g. USPS"
            maxLength={40}
            className="input"
          />
          <datalist id={carrierListId}>
            {CARRIERS.map((c) => <option key={c} value={c} />)}
          </datalist>
        </div>
        <div className="field">
          <label htmlFor={`tracking-${orderId}`}>Tracking number</label>
          <input
            id={`tracking-${orderId}`}
            value={trackingNumber}
            onChange={(e) => setTrackingNumber(e.target.value)}
            placeholder="Optional"
            maxLength={60}
            className="input"
          />
        </div>
      </div>
      {buyerEmail ? (
        <label className="flex items-start gap-2.5 text-sm">
          <input type="checkbox" checked={notifyBuyer} onChange={(e) => setNotifyBuyer(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
          <span>
            Email the buyer that it&rsquo;s on its way
            <span className="mt-0.5 block text-xs opacity-65">Includes the tracking number. Their reply comes to you.</span>
          </span>
        </label>
      ) : (
        <p className="m-0 text-sm opacity-65">No buyer email on this order, so no shipping email will be sent.</p>
      )}
      {error && <p className="m-0 text-sm text-accent-700">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={saving} className="btn btn-primary px-4 py-3 text-[15px]">
          {saving ? "Saving…" : "Confirm shipped"}
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={saving} className="btn btn-secondary px-4 py-3 text-[15px]">
          Cancel
        </button>
      </div>
    </form>
  );
}

// For a "needs refund" order, once Sabha has refunded it in Square.
export function MarkRefundedButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  async function confirmRefunded() {
    if (!window.confirm("Have you refunded this payment in your Square Dashboard?\n\nThis only updates the order here; the refund itself is done in Square.")) return;
    setSaving(true);
    const result = await markRefunded(orderId).catch(() => null);
    setSaving(false);
    if (!result || !result.ok) {
      window.alert(result?.error ?? "Something went wrong. Please try again.");
      return;
    }
    router.refresh();
  }

  return (
    <button type="button" onClick={confirmRefunded} disabled={saving} className="btn btn-primary px-4 py-3 text-[15px]">
      {saving ? "Saving…" : "I’ve refunded it"}
    </button>
  );
}
