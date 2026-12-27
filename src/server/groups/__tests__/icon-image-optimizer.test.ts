import { hasLocalMatch } from 'next/dist/shared/lib/match-local-pattern';
import config from '../../../../next.config';

it('allows versioned group icons without allowing query strings on other local images', () => {
  const patterns = config.images?.localPatterns;
  expect(hasLocalMatch(patterns, '/api/group/icons?group_id=group&v=version')).toBe(true);
  expect(hasLocalMatch(patterns, '/games/icon.png')).toBe(true);
  expect(hasLocalMatch(patterns, '/api/other?group_id=group')).toBe(false);
});
