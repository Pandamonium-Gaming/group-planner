'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  GuildBank,
  ResourceCatalog,
  BankInventoryWithResource,
  BankTransactionWithDetails,
  ResourceRequestWithDetails,
  ResourceCategory,
} from '@/lib/types';

export interface ResourceTransactionData {
  resource_id: string;
  quantity: number;
  notes?: string;
}

export interface ResourceRequestData {
  resource_id: string;
  character_id?: string;
  quantity: number;
  reason?: string;
}

interface UseGuildBankReturn {
  bank: GuildBank | null;
  inventory: BankInventoryWithResource[];
  transactions: BankTransactionWithDetails[];
  requests: ResourceRequestWithDetails[];
  resourceCatalog: ResourceCatalog[];
  loading: boolean;
  error: string | null;
  initializeBank: () => Promise<GuildBank>;
  updateBankSettings: (settings: Partial<Pick<GuildBank, 'name' | 'description' | 'deposit_min_role' | 'withdraw_min_role'>>) => Promise<void>;
  deposit: (data: ResourceTransactionData) => Promise<void>;
  withdraw: (data: ResourceTransactionData) => Promise<void>;
  adjustGold: (amount: number, notes?: string) => Promise<void>;
  createRequest: (data: ResourceRequestData) => Promise<void>;
  approveRequest: (requestId: string) => Promise<void>;
  denyRequest: (requestId: string) => Promise<void>;
  fulfillRequest: (requestId: string) => Promise<void>;
  searchResources: (query: string, category?: ResourceCategory) => ResourceCatalog[];
  refresh: () => Promise<void>;
}

interface GuildBankResponse {
  bank: GuildBank | null;
  inventory: BankInventoryWithResource[];
  transactions: BankTransactionWithDetails[];
  requests: ResourceRequestWithDetails[];
  resourceCatalog: ResourceCatalog[];
}

function isGuildBankResponse(value: unknown): value is GuildBankResponse {
  return Boolean(value && typeof value === 'object'
    && 'bank' in value && 'inventory' in value && Array.isArray(value.inventory)
    && 'transactions' in value && Array.isArray(value.transactions)
    && 'requests' in value && Array.isArray(value.requests)
    && 'resourceCatalog' in value && Array.isArray(value.resourceCatalog));
}

export function useGuildBank(groupId: string | null, gameSlug = 'aoc'): UseGuildBankReturn {
  const [bank, setBank] = useState<GuildBank | null>(null);
  const [inventory, setInventory] = useState<BankInventoryWithResource[]>([]);
  const [transactions, setTransactions] = useState<BankTransactionWithDetails[]>([]);
  const [requests, setRequests] = useState<ResourceRequestWithDetails[]>([]);
  const [resourceCatalog, setResourceCatalog] = useState<ResourceCatalog[]>([]);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async (body: Record<string, unknown>): Promise<unknown> => {
    setError(null);
    try {
      const response = await apiFetch('/api/group/bank', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, game_slug: gameSlug }),
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error('Invalid JSON response from guild bank API');
      }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Guild bank request failed (${response.status})`;
        throw new Error(message);
      }
      return payload;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Guild bank request failed');
      throw err;
    }
  }, [gameSlug]);

  const fetchData = useCallback(async () => {
    if (!groupId) {
      setBank(null);
      setInventory([]);
      setTransactions([]);
      setRequests([]);
      setResourceCatalog([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch(`/api/group/bank?group_id=${encodeURIComponent(groupId)}&game_slug=${encodeURIComponent(gameSlug)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error('Invalid JSON response from guild bank API');
      }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Failed to load guild bank (${response.status})`;
        throw new Error(message);
      }
      if (!isGuildBankResponse(payload)) throw new Error('Invalid guild bank response');
      setBank(payload.bank);
      setInventory(payload.inventory);
      setTransactions(payload.transactions);
      setRequests(payload.requests);
      setResourceCatalog(payload.resourceCatalog);
    } catch (err) {
      console.error('Error fetching guild bank:', err);
      setBank(null);
      setInventory([]);
      setTransactions([]);
      setRequests([]);
      setResourceCatalog([]);
      setError(err instanceof Error ? err.message : 'Failed to load guild bank');
    } finally {
      setLoading(false);
    }
  }, [groupId, gameSlug]);

  useEffect(() => {
    const timerId = setTimeout(() => { void fetchData(); }, 0);
    return () => clearTimeout(timerId);
  }, [fetchData]);

  const initializeBank = async (): Promise<GuildBank> => {
    if (!groupId) throw new Error('No clan selected');
    const payload = await callApi({ action: 'initialize_bank', group_id: groupId });
    if (!payload || typeof payload !== 'object' || !('bank' in payload) || !payload.bank) {
      throw new Error('Invalid guild bank response');
    }
    await fetchData();
    return payload.bank as GuildBank;
  };

  const updateBankSettings = async (
    settings: Partial<Pick<GuildBank, 'name' | 'description' | 'deposit_min_role' | 'withdraw_min_role'>>,
  ) => {
    if (!bank) throw new Error('Bank not initialized');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_settings', group_id: groupId, settings });
    await fetchData();
  };

  const deposit = async (data: ResourceTransactionData) => {
    if (!bank) throw new Error('Bank not initialized');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'deposit', group_id: groupId, ...data });
    await fetchData();
  };

  const withdraw = async (data: ResourceTransactionData) => {
    if (!bank) throw new Error('Bank not initialized');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'withdraw', group_id: groupId, ...data });
    await fetchData();
  };

  const adjustGold = async (amount: number, notes?: string) => {
    if (!bank) throw new Error('Bank not initialized');
    if (!groupId) throw new Error('No clan selected');
    if (!Number.isSafeInteger(amount) || amount === 0) {
      throw new Error('Gold amount must be a non-zero safe integer');
    }
    await callApi({ action: 'adjust_gold', group_id: groupId, amount, notes });
    await fetchData();
  };

  const createRequest = async (data: ResourceRequestData) => {
    if (!bank) throw new Error('Bank not initialized');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'create_request', group_id: groupId, ...data });
    await fetchData();
  };

  const approveRequest = async (requestId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'approve_request', group_id: groupId, request_id: requestId });
    await fetchData();
  };

  const denyRequest = async (requestId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'deny_request', group_id: groupId, request_id: requestId });
    await fetchData();
  };

  const fulfillRequest = async (requestId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'fulfill_request', group_id: groupId, request_id: requestId });
    await fetchData();
  };

  const searchResources = (query: string, category?: ResourceCategory): ResourceCatalog[] => (
    resourceCatalog.filter(resource => resource.name.toLowerCase().includes(query.toLowerCase())
      && (!category || resource.category === category))
  );

  return {
    bank,
    inventory,
    transactions,
    requests,
    resourceCatalog,
    loading,
    error,
    initializeBank,
    updateBankSettings,
    deposit,
    withdraw,
    adjustGold,
    createRequest,
    approveRequest,
    denyRequest,
    fulfillRequest,
    searchResources,
    refresh: fetchData,
  };
}
