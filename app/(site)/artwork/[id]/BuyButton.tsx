"use client";

import { useEffect, useState } from "react";
import { isDemoMode } from "@/lib/demo-data";
import { ArrowRight } from "@/components/icons";

// "around 3:45 PM", in the visitor's own time zone.
function heldUntilText(iso: string | null | undefined) {
  if (!iso) return "";
  const time = new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return ` If they don't finish, it's available again around ${time}.`;
}

// The page shows Buy now twice (desktop and the phone's pinned bar); both
// share one availability check.
const reservedChecks = new Map<string, Promise<{ reserved?: boolean; reservedUntil?: string | null } | null>>();
function checkReserved(query: string) {
  let check = reservedChecks.get(query);
  if (!check) {
    check = fetch(`/api/checkout?${query}`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null); // the server checks again on Buy now anyway
    reservedChecks.set(query, check);
    setTimeout(() => reservedChecks.delete(query), 5000);
  }
  return check;
}

// Only the artwork id is sent; the server looks up the real title and price.
export default function BuyButton({
  artworkId,
  sizeId,
  className = "",
}: {
  artworkId: string;
  sizeId?: string; // required by the server when the piece has sizes
  className?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demoMessage, setDemoMessage] = useState(false);
  // Set while another shopper is paying for the last copy (a 30-minute hold).
  const [reservedUntil, setReservedUntil] = useState<string | null | false>(false);

  useEffect(() => {
    if (isDemoMode) return;
    let cancelled = false;
    setReservedUntil(false);
    setError(null);
    const params = new URLSearchParams({ artworkId, ...(sizeId ? { sizeId } : {}) });
    checkReserved(params.toString()).then((body) => {
      if (!cancelled && body?.reserved) setReservedUntil(body.reservedUntil ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [artworkId, sizeId]);

  async function handleBuy() {
    if (isDemoMode) {
      setDemoMessage(true);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artworkId, sizeId }),
      });
      const body = await res.json().catch(() => ({}));
      if (body.reservedUntil !== undefined) {
        setReservedUntil(body.reservedUntil ?? null);
        setLoading(false);
        return;
      }
      if (!res.ok) throw new Error(body.error ?? "Checkout could not be started.");
      window.location.href = body.checkoutUrl;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong starting checkout. Please try again.");
      setLoading(false);
    }
  }

  const reserved = reservedUntil !== false;

  return (
    <div className={className}>
      <button
        type="button"
        onClick={handleBuy}
        disabled={loading || reserved}
        className="btn btn-primary w-full py-[18px] text-[17px]"
      >
        {reserved ? "Reserved" : <>{loading ? "Starting checkout…" : "Buy now"} <ArrowRight /></>}
      </button>
      {reserved && (
        <p className="mt-2 text-sm opacity-65">
          Someone is checking out with this piece right now.{heldUntilText(reservedUntil)}
        </p>
      )}
      {error && <p className="mt-2 text-sm text-accent-700">{error}</p>}
      {demoMessage && (
        <p className="mt-2 text-sm opacity-65">
          This is a demo &mdash; once Square is connected, this button opens
          real checkout.
        </p>
      )}
    </div>
  );
}
