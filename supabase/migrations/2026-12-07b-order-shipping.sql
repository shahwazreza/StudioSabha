-- Managing orders in the studio admin: mark shipped (with tracking) and mark
-- refunded.
--
-- HOW TO RUN: Supabase > SQL Editor > New query, paste this whole file, Run.
-- Run it after 2026-10-07n-admin-only.sql (it uses is_admin()). Safe to run again.
--
-- Order status can now also be:
--   fulfilled  Sabha marked it shipped (shown as "Shipped")
--   refunded   a "needs refund" order that Sabha has refunded in Square

alter table orders add column if not exists shipped_at timestamptz;
alter table orders add column if not exists shipping_carrier text;
alter table orders add column if not exists tracking_number text;
alter table orders add column if not exists refunded_at timestamptz;

-- Only the artist can change orders (she could already only view them).
drop policy if exists "Admin updates orders" on orders;
create policy "Admin updates orders"
  on orders for update
  using (public.is_admin()) with check (public.is_admin());
