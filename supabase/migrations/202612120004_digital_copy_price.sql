-- Owner-approved optional digital-copy price. Existing checkout snapshots stay unchanged.
update public.cart_settings set digital_addon_price_cents = 1500 where singleton = true;