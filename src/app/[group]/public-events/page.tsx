import { redirect } from 'next/navigation';
import { findPublicEventsGroupBySlug } from '@/server/groups/group-repository';
import { PublicClanEventsView } from '@/components/views/PublicClanEventsView';
import { PublicEventsPageWrapper } from '@/components/views/PublicEventsPageWrapper';

interface PageProps {
  params: Promise<{ group: string }>;
}

export async function generateMetadata(props: PageProps) {
  const params = await props.params;
  const group = await findPublicEventsGroupBySlug(params.group);

  return {
    title: group ? `${group.name} - Public Events` : 'Public Events',
  };
}

export default async function PublicGroupEventsPage(props: PageProps) {
  const params = await props.params;
  const group = await findPublicEventsGroupBySlug(params.group);

  if (!group) redirect('/');

  return (
    <PublicEventsPageWrapper>
      <PublicClanEventsView groupId={group.id} groupName={group.name} groupSlug={group.slug} />
    </PublicEventsPageWrapper>
  );
}
