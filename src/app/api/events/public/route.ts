import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';
import { standaloneEventRequest } from '@/server/groups/event-route';
import { PUBLIC_EVENT_RSVP_SELECT, EVENT_GUEST_RSVP_SELECT } from '@/lib/events';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    return null;
  }

  return createClient(url, key);
}

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneEventRequest(request, false, true);
  const groupId = request.nextUrl.searchParams.get('group_id');
  if (groupId && !uuid.test(groupId)) {
    return NextResponse.json({ error: 'Expected a UUID' }, { status: 400 });
  }
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  let eventsQuery = supabaseAdmin
    .from('events')
    .select(`
      *,
      event_rsvps(${PUBLIC_EVENT_RSVP_SELECT}),
      guest_event_rsvps(${EVENT_GUEST_RSVP_SELECT}),
      clan:group_id(id, name, slug)
    `)
    .eq('is_public', true);
  if (groupId) eventsQuery = eventsQuery.eq('group_id', groupId);
  const { data, error } = await eventsQuery
    .order('starts_at', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    return NextResponse.json({ error: 'Failed to load public events', details: error.message }, { status: 500 });
  }

  return NextResponse.json({ events: data || [] });
}