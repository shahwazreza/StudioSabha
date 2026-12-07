import { OrderCard, OrdersTable, SectionHeading } from "../components";
import { MarkRefundedButton, ShipOrderButton } from "../OrderActions";
import { getAdminOrders } from "@/lib/admin-data";

export const dynamic = "force-dynamic";

export default async function AdminOrdersPage() {
  const orders = await getAdminOrders();
  // Oldest first: whoever has waited longest gets their piece first.
  const toShip = orders.filter((o) => o.status === "paid").reverse();
  const needsRefund = orders.filter((o) => o.status === "needs_refund").reverse();

  return (
    <>
      <div className="border-b-2 border-rule px-5 pb-[18px] pt-6 md:px-10 md:pb-6 md:pt-9">
        <div className="kicker mb-1.5">Paid through Square</div>
        <h1 className="m-0 text-[34px] leading-[0.95] tracking-[-0.04em] md:text-[56px]">Orders</h1>
      </div>
      <div className="flex flex-col gap-9 px-5 py-5 md:px-10 md:py-7">
        {needsRefund.length > 0 && (
          <section>
            <SectionHeading title={`Needs refund (${needsRefund.length})`} />
            {needsRefund.map((o) => (
              <OrderCard
                key={o.id}
                order={o}
                note="This piece sold to someone else just before this payment. Refund it in your Square Dashboard (Transactions), let the buyer know, then mark it here."
              >
                <MarkRefundedButton orderId={o.id} />
              </OrderCard>
            ))}
          </section>
        )}

        <section>
          <SectionHeading title={toShip.length ? `To ship (${toShip.length})` : "To ship"} />
          {toShip.length ? (
            toShip.map((o) => (
              <OrderCard key={o.id} order={o}>
                <ShipOrderButton orderId={o.id} buyerEmail={o.customer_email} />
              </OrderCard>
            ))
          ) : (
            <p className="m-0 border-t-2 border-rule py-4 opacity-65">Nothing to ship right now.</p>
          )}
        </section>

        <section>
          <SectionHeading title="All orders" />
          <OrdersTable orders={orders} />
        </section>
      </div>
    </>
  );
}
