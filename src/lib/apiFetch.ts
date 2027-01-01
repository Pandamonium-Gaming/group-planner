import { getClientAuthStack } from '@/lib/authStack';

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers ?? (typeof Request !== 'undefined' && input instanceof Request
    ? input.headers : undefined));

  if (getClientAuthStack() === 'v1' && !headers.has('Authorization')) {
    const { getSession } = await import('@/lib/auth');
    const session = await getSession();
    if (session?.access_token) {
      headers.set('Authorization', `Bearer ${session.access_token}`);
    }
  }

  return fetch(input, { ...init, headers });
}
