DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.discord_webhook_logs'::regclass
      AND tgname = 'discord_webhook_logs_require_enabled_game'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER discord_webhook_logs_require_enabled_game
      BEFORE INSERT ON public.discord_webhook_logs
      FOR EACH ROW WHEN (NEW.game_slug IS NOT NULL)
      EXECUTE FUNCTION public.require_enabled_game();
  END IF;
END;
$$;
