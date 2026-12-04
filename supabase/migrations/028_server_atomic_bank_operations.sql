BEGIN;

CREATE OR REPLACE FUNCTION public.server_apply_bank_transaction(
  p_bank_id uuid, p_actor_id uuid, p_action text, p_resource_id uuid DEFAULT NULL,
  p_quantity integer DEFAULT NULL, p_amount bigint DEFAULT NULL,
  p_notes text DEFAULT NULL, p_request_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_bank public.guild_banks;
  v_request public.resource_requests;
  v_role text;
  v_level integer;
  v_minimum integer;
  v_deposit boolean;
  v_withdraw boolean;
  v_manage boolean;
  v_quantity integer;
  v_resource uuid;
  v_notes text;
  v_balance numeric;
BEGIN
  IF p_actor_id IS NULL OR p_action IS NULL OR p_action NOT IN ('deposit', 'withdraw', 'adjust_gold', 'fulfill_request')
    OR (p_notes IS NOT NULL AND length(p_notes) > 1000) THEN
    RAISE EXCEPTION 'Invalid bank transaction' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_bank FROM public.guild_banks WHERE id = p_bank_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bank not found' USING ERRCODE = 'P0002'; END IF;
  SELECT role INTO v_role FROM public.group_members
    WHERE group_id = v_bank.group_id AND user_id = p_actor_id FOR SHARE;
  v_level := CASE v_role WHEN 'admin' THEN 5 WHEN 'officer' THEN 4 WHEN 'member' THEN 3 ELSE 0 END;
  IF v_level = 0 THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501'; END IF;
  SELECT COALESCE(overrides.guild_bank_deposit, true), COALESCE(overrides.guild_bank_withdraw, true),
    COALESCE((to_jsonb(overrides)->>'guild_bank_manage')::boolean, v_role IN ('admin', 'officer'))
    INTO v_deposit, v_withdraw, v_manage FROM public.group_permission_overrides AS overrides
    WHERE overrides.group_id = v_bank.group_id AND overrides.role = v_role FOR SHARE;
  IF NOT FOUND THEN
    v_deposit := true; v_withdraw := true; v_manage := v_role IN ('admin', 'officer');
  END IF;

  IF p_action = 'adjust_gold' THEN
    IF p_amount IS NULL OR p_amount = 0 OR p_amount NOT BETWEEN -9007199254740991 AND 9007199254740991 THEN
      RAISE EXCEPTION 'Invalid currency amount' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_action = 'fulfill_request' THEN
    IF NOT v_manage THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501'; END IF;
    SELECT * INTO v_request FROM public.resource_requests
      WHERE id = p_request_id AND bank_id = v_bank.id AND status = 'approved' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Approved request not found' USING ERRCODE = 'P0002'; END IF;
    v_resource := v_request.resource_id;
    v_quantity := v_request.quantity;
    v_notes := 'Fulfilled request: ' || COALESCE(NULLIF(v_request.reason, ''), v_request.id::text);
    IF length(v_notes) > 1000 THEN RAISE EXCEPTION 'Invalid transaction notes' USING ERRCODE = '22023'; END IF;
  ELSE
    v_resource := p_resource_id; v_quantity := p_quantity; v_notes := p_notes;
  END IF;
  IF p_action = 'deposit' OR (p_action = 'adjust_gold' AND p_amount > 0) THEN
    v_minimum := CASE v_bank.deposit_min_role WHEN 'admin' THEN 5 WHEN 'officer' THEN 4 WHEN 'member' THEN 3 ELSE 99 END;
    IF NOT v_deposit OR v_level < v_minimum THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501'; END IF;
  ELSE
    v_minimum := CASE v_bank.withdraw_min_role WHEN 'admin' THEN 5 WHEN 'officer' THEN 4 WHEN 'member' THEN 3 ELSE 99 END;
    IF NOT v_withdraw OR v_level < v_minimum THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501'; END IF;
  END IF;

  IF p_action = 'adjust_gold' THEN
    v_balance := COALESCE(v_bank.gold_balance, 0)::numeric + p_amount;
    IF v_balance < 0 OR v_balance > 9007199254740991 THEN
      RAISE EXCEPTION 'Invalid resulting bank balance' USING ERRCODE = '22003';
    END IF;
    UPDATE public.guild_banks SET gold_balance = v_balance::bigint, updated_at = now() WHERE id = v_bank.id;
    INSERT INTO public.bank_transactions(bank_id, transaction_type, quantity, gold_amount, user_id, notes)
    VALUES (v_bank.id, (CASE WHEN p_amount > 0 THEN 'deposit' ELSE 'withdrawal' END)::public.bank_transaction_type,
      0, p_amount, p_actor_id, v_notes);
    RETURN jsonb_build_object('success', true, 'gold_balance', v_balance);
  END IF;

  IF v_quantity IS NULL OR v_quantity <= 0 THEN RAISE EXCEPTION 'Invalid quantity' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.resource_catalog WHERE id = v_resource AND game_slug = v_bank.game_slug) THEN
    RAISE EXCEPTION 'Resource not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_action = 'deposit' THEN
    INSERT INTO public.bank_inventory AS inventory (bank_id, resource_id, quantity)
    VALUES (v_bank.id, v_resource, v_quantity)
    ON CONFLICT (bank_id, resource_id) DO UPDATE
      SET quantity = inventory.quantity + EXCLUDED.quantity, last_updated_at = now();
  ELSE
    UPDATE public.bank_inventory SET quantity = quantity - v_quantity, last_updated_at = now()
      WHERE bank_id = v_bank.id AND resource_id = v_resource
        AND quantity - COALESCE(reserved_quantity, 0) >= v_quantity;
    IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient resources' USING ERRCODE = '22023'; END IF;
  END IF;
  INSERT INTO public.bank_transactions(bank_id, resource_id, transaction_type, quantity, user_id, notes)
    VALUES (v_bank.id, v_resource, (CASE WHEN p_action = 'deposit' THEN 'deposit' ELSE 'withdrawal' END)::public.bank_transaction_type,
      CASE WHEN p_action = 'deposit' THEN v_quantity ELSE -v_quantity END, p_actor_id, v_notes);
  IF p_action = 'fulfill_request' THEN
    UPDATE public.resource_requests SET status = 'fulfilled', fulfilled_at = now() WHERE id = v_request.id;
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.server_apply_bank_transaction(uuid, uuid, text, uuid, integer, bigint, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.server_apply_bank_transaction(uuid, uuid, text, uuid, integer, bigint, text, uuid)
  TO service_role;

-- Bank writes must use the server API so they cannot bypass permissions or audit.
REVOKE INSERT, UPDATE, DELETE ON public.guild_banks, public.bank_inventory,
  public.bank_transactions, public.resource_requests FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  v_table text;
  v_columns text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['guild_banks', 'bank_inventory', 'bank_transactions', 'resource_requests'] LOOP
    SELECT string_agg(format('%I', column_name), ', ' ORDER BY ordinal_position) INTO v_columns
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name = v_table;
    EXECUTE format('REVOKE INSERT (%1$s), UPDATE (%1$s) ON public.%2$I FROM PUBLIC, anon, authenticated',
      v_columns, v_table);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_bank_resource_transaction(uuid, uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_bank_gold_transaction(uuid, bigint, text)
  FROM PUBLIC, anon, authenticated;

INSERT INTO public.migration_history(filename) VALUES ('028_server_atomic_bank_operations.sql') ON CONFLICT DO NOTHING;
COMMIT;
