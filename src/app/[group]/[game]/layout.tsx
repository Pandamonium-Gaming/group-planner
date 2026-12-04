'use client';

import { use, ReactNode, useState, useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useAuthContext } from '@/components/auth/AuthProvider';
import { useLanguage } from '@/contexts/LanguageContext';
import { useGroupData } from '@/hooks/useGroupData';
import { useGroupMembership } from '@/hooks/useGroupMembership';
import { usePermissions } from '@/hooks/usePermissions';
import { useGameArchiveStatus } from '@/hooks/useGameArchiveStatus';
import { ClanLoadingScreen } from '@/components/screens/ClanLoadingScreen';
import { ClanErrorScreen } from '@/components/screens/ClanErrorScreen';
import { ClanLoginScreen } from '@/components/screens/ClanLoginScreen';
import { GroupHeader } from './GroupHeader';
import { ClanTabNav } from '@/components/layout/ClanTabNav';
import { InlineFooter } from '@/components/layout/Footer';
import { ArchivedGameBanner } from '@/components/common/ArchivedGameBanner';
import { ArchiveStatusProvider } from '@/contexts/ArchiveStatusContext';
import { GameLayoutProvider } from '@/contexts/GameLayoutContext';
import { GuildRankProvider } from '@/contexts/GuildRankContext';
import { DynamicFavicon } from '@/components/common/DynamicFavicon';
import { Users } from 'lucide-react';
import { getAllGames } from '@/lib/games';
import { getGroupGamesWithStatus } from '@/lib/group-games';
import { Tab } from '@/components/common/tabs';
import { getClientAuthStack } from '@/lib/authStack';

// Determine active tab from pathname
function getActiveTabFromPath(pathname: string): Tab {
  const segments = pathname.split('/').filter(Boolean);
  const page = segments[2] || 'characters';
  
  const tabMap: Record<string, Tab> = {
    'characters': 'characters',
    'professions': 'professions',
    'classes': 'classes',
    'events': 'events',
    'matrix': 'matrix',
    'hangar': 'matrix',
    'fleet': 'matrix',
    'ships': 'ships',
    'parties': 'parties',
    'siege': 'siege',
    'achievements': 'achievements',
    'alliances': 'alliances',
    'builds': 'builds',
    'economy': 'economy',
    'settings': 'manage',
    'more': 'more',
  };
  
  return tabMap[page] || 'characters';
}

export default function GameLayout({ 
  params, 
  children 
}: { 
  params: Promise<{ group: string; game: string }>;
  children: ReactNode;
}) {
  const { group: groupSlug, game: gameSlug } = use(params);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user, profile, loading: authLoading, signIn, signOut } = useAuthContext();
  const { t } = useLanguage();

  const activeTab = getActiveTabFromPath(pathname || '');

  const {
    group,
    characters,
    loading: groupLoading,
    error: groupError,
    addCharacter,
    updateCharacter,
    deleteCharacter,
    setProfessionRank,
    refresh: refreshGroupData,
    updateMember,
    deleteMember,
  } = useGroupData(groupSlug, gameSlug);

  const {
    membership,
    members,
    loading: membershipLoading,
    apply,
    canManageMembers,
    refresh: refreshMembership,
  } = useGroupMembership(group?.id || null, user?.id || null, gameSlug);

  const { hasPermission } = usePermissions(group?.id || undefined);

  const { isArchived: isGameArchived } = useGameArchiveStatus(groupSlug, gameSlug);

  const [enabledGames, setEnabledGames] = useState<Array<{ slug: string; name: string; icon: string; iconUrl?: string; archived: boolean }>>([]);

  const displayName = profile?.display_name || user?.email || 'User';
  const guildIconUrl = group?.group_icon_url || undefined;

  // Fetch game status info
  useEffect(() => {
    async function fetchGames() {
      if (!group?.id) return;
      
      const gameStatuses = await getGroupGamesWithStatus(group.id);
      const allGames = getAllGames();
      
      const gamesWithStatus = allGames
        .map(game => {
          const status = gameStatuses.find(gs => gs.game_slug === game.id);
          return {
            slug: game.id,
            name: game.name,
            icon: game.icon,
            iconUrl: game.iconUrl,
            archived: status?.archived || false
          };
        })
        .filter(game => gameStatuses.some(gs => gs.game_slug === game.slug));

      setEnabledGames(gamesWithStatus.length > 0
        ? gamesWithStatus
        : allGames.map((game) => ({
            slug: game.id,
            name: game.name,
            icon: game.icon,
            iconUrl: game.iconUrl,
            archived: false,
          }))
      );
    }
    
    fetchGames();
  }, [group?.id]);

  // Loading state - show loading screen
  if (authLoading || groupLoading || membershipLoading) {
    return <ClanLoadingScreen />;
  }

  // Not logged in
  if (!user) {
    const redirectPath = `${pathname || `/${groupSlug}/${gameSlug}`}${searchParams?.toString() ? `?${searchParams.toString()}` : ''}`;
    return (
      <ClanLoginScreen
        title={t('group.loginRequired')}
        message={t('group.signInToAccess', { name: groupSlug })}
        onSignIn={() => {
          localStorage.setItem('authRedirectTo', redirectPath);
          signIn();
        }}
        signInLabel={t('common.continueWithDiscord')}
        homeLabel={t('common.returnHome')}
      />
    );
  }

  // Not a member
  if (!membership) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center max-w-md mx-auto p-6">
          <Users className="w-12 h-12 text-indigo-400 mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-white mb-2">{t('group.joinClan')}</h2>
          <p className="text-slate-400 mb-6">
            {t('group.applyDescription', { name: group?.name || groupSlug })}
          </p>
          <button
            onClick={apply}
            className="flex items-center justify-center gap-2 w-full px-6 py-3 bg-indigo-500 hover:bg-indigo-600 text-white font-medium rounded-lg transition-colors cursor-pointer"
          >
            <Users className="w-5 h-5" />
            {t('group.applyToJoin')}
          </button>
          <Link
            href="/"
            className="inline-block mt-6 text-slate-400 hover:text-white transition-colors"
          >
            ← {t('common.returnHome')}
          </Link>
        </div>
      </div>
    );
  }

  // Error state
  if (groupError) {
    return (
      <ClanErrorScreen 
        title={t('group.errorLoading')}
        message={t('group.connectionErrorMessage')}
        error={groupError}
        retryLabel={t('common.retryConnection')}
        onRetry={() => window.location.reload()}
        homeLabel={t('common.returnHome')}
      />
    );
  }

  // Get current game name for the banner
  const currentGame = enabledGames.find(g => g.slug === gameSlug);
  const gameName = currentGame?.name || gameSlug;

  // Context value for child pages
  const contextValue = {
    group,
    characters,
    groupSlug,
    gameSlug,
    addCharacter,
    updateCharacter,
    deleteCharacter,
    setProfessionRank,
    refreshGroupData,
    refreshMembership,
    updateMember,
    deleteMember,
    membership,
    canManageMembers,
    hasPermission,
    userId: user?.id || null,
    userTimezone: profile?.timezone || 'UTC',
  };

  return (
    <ArchiveStatusProvider isGameArchived={isGameArchived}>
      <GameLayoutProvider value={contextValue}>
        <div className="h-screen flex flex-col overflow-hidden bg-grid-pattern">
          <DynamicFavicon iconUrl={guildIconUrl} />
          {isGameArchived && <ArchivedGameBanner gameName={gameName} />}
          
          {/* Static Header */}
          <GroupHeader
            groupName={group?.name || ''}
            groupSlug={groupSlug}
            gameSlug={gameSlug}
            enabledGames={enabledGames}
            characterCount={characters.length}
            role={membership.role || ''}
            displayName={displayName}
            onSignOut={signOut}
            guildIconUrl={guildIconUrl}
          />

          {/* Dynamic Content Area */}
          <main className="flex-1 overflow-y-auto">
            <div className="max-w-7xl mx-auto px-4 py-6 pb-4">
              <GuildRankProvider group={group} gameSlug={gameSlug} characters={characters} members={members}>
                {children}
              </GuildRankProvider>
            </div>
          </main>

          {/* Static Bottom Nav + Footer */}
          <div className="shrink-0">
            <ClanTabNav
              canManage={hasPermission('settings_edit') || (getClientAuthStack() === 'v2'
                && (hasPermission('settings_edit_roles') || hasPermission('recruitment_manage')))}
              initialTab={activeTab}
              gameSlug={gameSlug}
              groupSlug={groupSlug}
            />
            <InlineFooter />
          </div>
        </div>
      </GameLayoutProvider>
    </ArchiveStatusProvider>
  );
}
