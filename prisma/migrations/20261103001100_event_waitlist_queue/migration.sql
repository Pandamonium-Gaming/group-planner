BEGIN;

ALTER TABLE public.event_rsvps ADD COLUMN waitlisted_at timestamptz;
ALTER TABLE public.guest_event_rsvps ADD COLUMN waitlisted_at timestamptz;
ALTER TABLE public.guest_event_rsvps DROP CONSTRAINT guest_event_rsvps_status_check;
ALTER TABLE public.guest_event_rsvps ADD CONSTRAINT guest_event_rsvps_status_check
  CHECK (status IN ('attending', 'maybe', 'declined', 'waitlisted'));
ALTER TABLE public.group_permission_overrides ADD COLUMN events_manage_rsvps boolean;
ALTER TABLE public.group_permission_overrides ADD COLUMN guild_bank_manage boolean;

INSERT INTO public.migration_history (filename) VALUES ('standalone_event_waitlist_queue');
COMMIT;
