/** @jest-environment node */
import { submitAnonymousGuestRsvp } from '../anonymous-guest-rsvp';
import { submitGuestRsvp } from '../guest-rsvp';
import { submitStandaloneGuest } from '@/server/groups/guest-event-service';
import { MemberRequestError } from '@/server/groups/member-request';
jest.mock('@/server/groups/guest-event-service', () => ({ submitStandaloneGuest: jest.fn() }));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const backend = process.env.APP_DATA_BACKEND;
const input = { eventId: 'event-one', guestName: 'Local guest', guestEmail: '', classId: null, role: 'tank' as const };
beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (backend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = backend;
  jest.restoreAllMocks();
});
it('submits anonymous and allied requests through the standalone service with signed identity', async () => {
  jest.mocked(submitStandaloneGuest).mockResolvedValue({ success: true, data: { id: 'guest', status: 'waitlisted' } });
  expect(await submitAnonymousGuestRsvp(input)).toMatchObject({ data: { status: 'waitlisted' } });
  expect(submitStandaloneGuest).toHaveBeenCalledWith(null, input, false);
  expect(auth).not.toHaveBeenCalled();
  const allied = { ...input, alliedClanId: 'allied-group' };
  await submitGuestRsvp(allied);
  expect(submitStandaloneGuest).toHaveBeenLastCalledWith('signed-user', allied, true);
});
it('surfaces domain failures and hides internal details rather than retrying remotely', async () => {
  jest.mocked(submitStandaloneGuest).mockRejectedValueOnce(new MemberRequestError(409, 'Event signups are closed'))
    .mockRejectedValueOnce(new Error('private database detail'));
  expect(await submitAnonymousGuestRsvp(input)).toEqual({ error: 'Event signups are closed' });
  expect(await submitGuestRsvp({ ...input, alliedClanId: 'allied-group' })).toEqual({ error: 'Failed to register for event' });
  expect(submitStandaloneGuest).toHaveBeenCalledTimes(2);
});
