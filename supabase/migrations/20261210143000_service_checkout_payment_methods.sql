-- Track the payment method used for ambulance bookings.
-- Existing rows remain NULL so historical payment methods are not guessed.
alter table public.ambulance_bookings
  add column if not exists payment_method text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.ambulance_bookings'::regclass
      and conname = 'ambulance_bookings_payment_method_check'
  ) then
    alter table public.ambulance_bookings
      add constraint ambulance_bookings_payment_method_check
      check (payment_method is null or payment_method in ('cod','online'));
  end if;
end
$$;
