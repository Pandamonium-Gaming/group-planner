import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { BuildLibrary } from '../BuildLibrary';
import type { BuildWithDetails } from '@/lib/types';

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/contexts/ArchiveStatusContext', () => ({ useArchiveStatus: () => ({ isGameArchived: false }) }));

const build: BuildWithDetails = {
  id: 'build-1', created_by: 'user-1', group_id: 'group-1', name: 'Local fighter',
  primary_archetype: 'fighter', skills: [], augments: [], equipment: {}, stats: {}, tags: [],
  visibility: 'public', views_count: 0, likes_count: 0, copies_count: 0, created_at: '', updated_at: '',
};
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); });

it.each(['like', 'copy'] as const)('shows %s denials in the library', async action => {
  const failure = jest.fn().mockRejectedValue(new Error('Local build operation denied'));
  render(<BuildLibrary builds={[build]} onCreateBuild={jest.fn()} onLike={failure} onCopy={failure} />);
  const button = screen.getByRole('button', { name: action === 'like' ? 'builds.likeBuild' : 'builds.copyBuild' });
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Local build operation denied');
});

it('retains the create form and entered values when the server rejects a build', async () => {
  render(<BuildLibrary builds={[]} onCreateBuild={jest.fn().mockRejectedValue(new Error('Build creation denied'))}
    onLike={jest.fn()} onCopy={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'builds.createBuild' }));
  fireEvent.change(screen.getByLabelText('builds.primaryArchetype'), { target: { value: 'fighter' } });
  fireEvent.change(screen.getByLabelText('builds.buildName'), { target: { value: 'Keep my build' } });
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Build creation denied');
  expect(screen.getByLabelText('builds.buildName')).toHaveValue('Keep my build');
});
