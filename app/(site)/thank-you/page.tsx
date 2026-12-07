import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "@/components/icons";

export const metadata: Metadata = {
  title: "Thank you | StudioSabha",
  robots: { index: false },
};

// Square sends buyers here after a successful payment. Nothing order-specific
// is shown, so the page needs no database lookup.
export default function ThankYouPage() {
  return (
    <div className="mx-auto max-w-page px-5 pb-16 pt-10 md:px-10 md:pb-24 md:pt-16">
      <div className="kicker mb-3">Order received</div>
      <h1 className="m-0 text-[clamp(40px,12vw,56px)] leading-[0.9] tracking-[-0.05em] md:text-[72px]">
        Thank you.
      </h1>
      <div className="mt-6 max-w-[560px] border-t-2 border-rule pt-5 text-lg">
        <p className="m-0">
          Your payment went through. Sabha has been told about your order and
          will be in touch by email about delivery.
        </p>
        <p className="m-0 mt-3 opacity-65">
          Questions in the meantime? Send a message through the contact page.
        </p>
      </div>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/shop" className="btn btn-primary">
          Back to the shop <ArrowRight />
        </Link>
        <Link href="/contact" className="btn btn-secondary">
          Contact
        </Link>
      </div>
    </div>
  );
}
