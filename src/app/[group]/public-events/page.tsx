import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { getDataBackend } from '@/server/data/backend';
import { getPrisma } from '@/server/data/prisma';
import { PublicClanEventsView } from '@/components/views/PublicClanEventsView';
import { PublicEventsPageWrapper } from '@/components/views/PublicEventsPageWrapper';

interface PageProps {
  params: Promise<{ group: string }>;
}

async function findGroupBySlug(slug: string) {
  if (getDataBackend() === 'postgres') {
    return getPrisma().groups.findUnique({
      where: { slug },
      select: { id: true, name: true, slug: true },
    });
  }

  const { data } = await supabase
    .from('groups')
    .select('id, name, slug')
    .eq('slug', slug)
    .single();
  return data;
}

export async function generateMetadata(props: PageProps) {
  const params = await props.params;
  const group = await findGroupBySlug(params.group);

  return {
    title: group ? `${group.name} - Public Events` : 'Public Events',
  };
}

export default async function PublicGroupEventsPage(props: PageProps) {
  const params = await props.params;
  const group = await findGroupBySlug(params.group);

  if (!group) redirect('/');

  return (
    <PublicEventsPageWrapper>
      <PublicClanEventsView groupId={group.id} groupName={group.name} groupSlug={group.slug} />
    </PublicEventsPageWrapper>
  );
}
