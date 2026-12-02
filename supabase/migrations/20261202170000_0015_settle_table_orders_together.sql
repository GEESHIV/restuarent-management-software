ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_batch_id uuid;

CREATE OR REPLACE FUNCTION public.settle_table_orders(
  p_order_ids uuid[],
  p_method text
)
RETURNS TABLE (
  payment_batch_id uuid,
  amount numeric,
  settled_order_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_restaurant_id uuid;
  v_table_id uuid;
  v_order_count integer;
  v_unique_order_count integer;
  v_total numeric;
  v_batch_id uuid := gen_random_uuid();
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_method IS NULL OR p_method NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  IF p_order_ids IS NULL OR cardinality(p_order_ids) = 0 THEN
    RAISE EXCEPTION 'At least one order is required';
  END IF;

  PERFORM o.id
  FROM public.orders AS o
  WHERE o.id = ANY(p_order_ids)
  ORDER BY o.id
  FOR UPDATE;

  SELECT o.restaurant_id, o.table_id
  INTO v_restaurant_id, v_table_id
  FROM public.orders AS o
  WHERE o.id = p_order_ids[1];

  IF v_restaurant_id IS NULL
     OR NOT public.is_restaurant_staff(v_restaurant_id) THEN
    RAISE EXCEPTION 'Not authorized to settle these orders';
  END IF;

  SELECT count(*), coalesce(sum(o.total), 0)
  INTO v_order_count, v_total
  FROM public.orders AS o
  WHERE o.id = ANY(p_order_ids)
    AND o.restaurant_id = v_restaurant_id
    AND o.table_id IS NOT DISTINCT FROM v_table_id
    AND o.payment_status = 'unpaid'
    AND o.status <> 'cancelled';

  SELECT count(DISTINCT requested.order_id)
  INTO v_unique_order_count
  FROM unnest(p_order_ids) AS requested(order_id);

  IF v_order_count <> cardinality(p_order_ids)
     OR v_unique_order_count <> cardinality(p_order_ids) THEN
    RAISE EXCEPTION 'Orders must be unique, unpaid, and from the same table';
  END IF;

  IF v_table_id IS NULL AND v_order_count <> 1 THEN
    RAISE EXCEPTION 'Non-table orders must be settled individually';
  END IF;

  IF v_table_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.orders AS o
    WHERE o.restaurant_id = v_restaurant_id
      AND o.table_id = v_table_id
      AND o.payment_status = 'unpaid'
      AND o.status <> 'cancelled'
      AND NOT (o.id = ANY(p_order_ids))
  ) THEN
    RAISE EXCEPTION 'All unpaid orders for the table must be settled together';
  END IF;

  INSERT INTO public.payments (order_id, restaurant_id, amount, method, payment_batch_id)
  SELECT o.id, o.restaurant_id, o.total, p_method, v_batch_id
  FROM public.orders AS o
  WHERE o.id = ANY(p_order_ids);

  UPDATE public.orders AS o
  SET payment_status = 'paid',
      payment_method = p_method,
      status = 'completed'
  WHERE o.id = ANY(p_order_ids);

  IF v_table_id IS NOT NULL THEN
    UPDATE public.restaurant_tables AS t
    SET status = CASE
      WHEN EXISTS (
        SELECT 1
        FROM public.orders AS o
        WHERE o.table_id = v_table_id
          AND o.payment_status = 'unpaid'
          AND o.status <> 'cancelled'
      ) THEN 'occupied'
      ELSE 'available'
    END
    WHERE t.id = v_table_id;
  END IF;

  RETURN QUERY SELECT v_batch_id, v_total, v_order_count;
END;
$$;

REVOKE ALL ON FUNCTION public.settle_table_orders(uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_table_orders(uuid[], text) TO authenticated;
