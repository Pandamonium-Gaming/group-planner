import React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import SettingsPage from '../page';
import { getClientAuthStack } from '@/lib/authStack';

const mockGranted = new Set<string>();
jest.mock('@/contexts/GameLayoutContext', () => ({
  useGameLayoutContext: () => ({
    group: { id: 'group-one', wowforever_custom_ranks: [] }, groupSlug: 'local', gameSlug: 'wowforever',
    userId: 'signed-user', membership: { role: 'officer' }, refreshGroupData: jest.fn(),
    hasPermission: (permission: string) => mockGranted.has(permission),
  }),
}));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useGroupMembership', () => ({ useGroupMembership: () => ({ members: [], canManageMembers: false }) }));
jest.mock('@/lib/auth', () => ({ getGroupBySlug: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: jest.fn() }));
jest.mock('@/components/settings/RankManagement', () => ({ RankManagement: () => null }));
jest.mock('@/components/settings/GameRankSettings', () => ({ GameRankSettings: () => <div>rank-panel</div> }));
jest.mock('@/components/settings/GameRecruitmentSettings', () => ({ GameRecruitmentSettings: () => <div>recruitment-panel</div> }));
jest.mock('@/components/settings/ClanSettings', () => ({ ClanSettings: () => <div>discord-panel</div> }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }));

beforeEach(() => {
  mockGranted.clear();
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
});

it.each([
  ['settings_edit', 'discord-panel'],
  ['settings_edit_roles', 'rank-panel'],
  ['recruitment_manage', 'recruitment-panel'],
])('shows only the v2 panel authorized by %s', (permission, panel) => {
  mockGranted.add(permission);
  render(<SettingsPage />);
  for (const name of ['discord-panel', 'rank-panel', 'recruitment-panel']) {
    if (name === panel) expect(screen.getByText(name)).toBeInTheDocument();
    else expect(screen.queryByText(name)).not.toBeInTheDocument();
  }
});

it('preserves the original settings-edit visibility in v1', () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  mockGranted.add('settings_edit');
  render(<SettingsPage />);
  for (const name of ['discord-panel', 'rank-panel', 'recruitment-panel']) expect(screen.getByText(name)).toBeInTheDocument();
});
