-- Checkout holds, buyer shipping details and safe stock counts.
--
-- HOW TO RUN: Supabase > SQL Editor > New query, paste this whole file, Run.
-- Safe to run again.
--
-- What it does:
--   * Buy now holds a piece for 30 minutes. The hold is simply the unpaid
--     ("pending") order the site already saves at checkout; these two columns
--     let the site reuse or cancel that order's Square payment page.
--   * Order status can now also be:
--       expired       the 30 minutes ran out and the Square page was cancelled
--       needs_refund  the buyer paid, but the piece had already sold
--   * take_stock() takes sold copies off in one locked step, so two payments
--     arriving at the same moment can't both see "1 left".
-- The buyer's name, email and shipping address go in columns orders already
-- has (customer_name, customer_email, shipping_address).

alter table orders add column if not exists square_payment_link_id text;
alter table orders add column if not exists checkout_url text;

-- Every Square payment notification looks its order up by Square's order id.
create index if not exists orders_square_order_id_idx on orders (square_order_id);

-- Takes p_quantity copies off a piece (or off one of its sizes). Returns false,
-- and changes nothing, when there aren't enough left: the piece already sold.
create or replace function public.take_stock(p_artwork_id uuid, p_size_id uuid, p_quantity integer)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  remaining integer;
begin
  -- Lock the piece first, so two sales of the same piece run one after the other.
  perform 1 from artworks where id = p_artwork_id for update;
  if not found then
    return false;
  end if;

  if p_size_id is not null then
    update artwork_sizes
      set quantity_available = quantity_available - p_quantity
      where id = p_size_id and quantity_available >= p_quantity;
    if not found then
      return false;
    end if;
    -- A sized piece's total is the sum of its sizes.
    select coalesce(sum(quantity_available), 0) into remaining
      from artwork_sizes where artwork_id = p_artwork_id;
    update artworks
      set quantity_available = remaining,
          status = case when remaining = 0 then 'sold_out' else status end
      where id = p_artwork_id;
  else
    update artworks
      set quantity_available = quantity_available - p_quantity,
          status = case when quantity_available - p_quantity = 0 then 'sold_out' else status end
      where id = p_artwork_id and quantity_available >= p_quantity;
    if not found then
      return false;
    end if;
  end if;

  return true;
end;
$$;

-- Only the server (service role) may call it; visitors and logins may not.
revoke all on function public.take_stock(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.take_stock(uuid, uuid, integer) to service_role;
