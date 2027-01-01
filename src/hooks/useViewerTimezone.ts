'use client';

import { useEffect, useState } from 'react';
import { useAuthContext } from '@/components/auth/AuthProvider';

export function useViewerTimezone(): string | null {
  const { user, profile } = useAuthContext();
  const [deviceTimezone, setDeviceTimezone] = useState('UTC');

  useEffect(() => {
    const timer = setTimeout(() => setDeviceTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone), 0);
    return () => clearTimeout(timer);
  }, []);

  return user ? profile?.timezone || null : deviceTimezone;
}
