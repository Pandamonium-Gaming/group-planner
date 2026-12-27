import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GuildBankView } from '../GuildBankView';
import type { BankInventoryWithResource, GuildBank, ResourceCatalog } from '@/lib/types';

jest.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
jest.mock('@/components/ui/Modal', () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
  ModalFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const resource: ResourceCatalog = {
  id: 'resource-1', game_slug: 'aoc', name: 'Copper ore', category: 'raw_material',
  rarity: 'common', base_value: 1, is_craftable: false, created_at: '',
};
const bank: GuildBank = {
  id: 'bank-1', group_id: 'group-1', game_slug: 'aoc', name: 'Bank',
  deposit_min_role: 'member', withdraw_min_role: 'member', gold_balance: 0,
  created_at: '', updated_at: '',
};
const item: BankInventoryWithResource = {
  id: 'item-1', bank_id: bank.id, resource_id: resource.id, quantity: 5,
  reserved_quantity: 2, last_updated_at: '', resource,
};

it('withdraws a selected inventory item and resets the general withdrawal form', async () => {
  const onWithdraw = jest.fn().mockResolvedValue(undefined);
  render(<GuildBankView bank={bank} inventory={[item]} transactions={[]}
    resourceCatalog={[resource]} onWithdraw={onWithdraw} />);

  fireEvent.click(screen.getByRole('button', { name: 'bank.withdraw: Copper ore' }));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(within(dialog).getByLabelText('loot.amount *')).toBeInTheDocument());
  expect(within(dialog).getByText('Copper ore')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: /Max \(3\)/ }));
  expect(within(dialog).getByLabelText('loot.amount *')).toHaveValue(3);
  fireEvent.click(within(dialog).getByRole('button', { name: 'bank.withdraw' }));
  await waitFor(() => expect(onWithdraw).toHaveBeenCalledWith({ resource_id: resource.id, quantity: 3, notes: undefined }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: 'bank.withdraw' }));
  const generalDialog = await screen.findByRole('dialog');
  await waitFor(() => expect(within(generalDialog).getByLabelText('bank.searchResources')).toBeInTheDocument());
});

it('does not offer item withdrawal without permission and disables fully reserved items', () => {
  const { rerender } = render(<GuildBankView bank={bank} inventory={[item]} transactions={[]} />);
  expect(screen.queryByRole('button', { name: 'bank.withdraw: Copper ore' })).not.toBeInTheDocument();
  rerender(<GuildBankView bank={bank} inventory={[{ ...item, reserved_quantity: 5 }]} transactions={[]}
    onWithdraw={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'bank.withdraw: Copper ore' })).toBeDisabled();
});
