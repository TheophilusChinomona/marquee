import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, test, expect, vi } from 'vitest';
import type { DesktopApi } from '../api/types';
import { HouseholdSettings, useHousehold } from './Household';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const scope = { baseUrl: 'https://example.test/', localId: 'desktop', providerId: 'a' };

function Result({api, providerId = 'a'}: { api: DesktopApi; providerId?: string }) {
  const page = useHousehold(api, { ...scope, providerId }, 0, true);
  return <p>{page?.items[0]?.name}</p>;
}

test('reading a household profile is opt-in and isolated by provider, with no automatic watch sync', async () => {
  const householdPicks = vi.fn(async () => ({
    items: [{name: 'Firelight', categoryId: 'a', ref: {kind: 'movie' as const, id: 'discover:movie:5'}}],
    state: 'ready', retryAfterS: 15,
  }));
  const api = { bootstrap: vi.fn(), householdProfiles: async () => [{ id: 'remote', name: 'Theo' }], householdPicks };
  const view = render(<HouseholdSettings api={api} scope={scope} name="Theo" />);
  await screen.findByRole('option', { name: /Theo/ });
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'remote'}});
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByRole('button', {name:'Save preferences'}));
  view.rerender(<Result api={api}/>);
  expect(await screen.findByText('Firelight')).toBeTruthy();
  expect(householdPicks).toHaveBeenCalledWith({...scope, remoteId:'remote', sync:false});
  view.rerender(<Result api={api} providerId="b"/>);
  expect(screen.queryByText('Firelight')).toBeNull();
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(householdPicks).toHaveBeenCalledTimes(1);
});

test('creating a new profile requires explicit sync consent', async () => {
  const api = {bootstrap: vi.fn(), householdProfiles: async () => [], householdPicks: vi.fn().mockResolvedValue({items:[], state:'cold_start'})};
  const view = render(<HouseholdSettings api={api} scope={scope} name="Theo" />);
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'new'}});
  const save = screen.getByRole('button', {name:'Save preferences'}) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(save);
  view.rerender(<Result api={api}/>);
  await waitFor(() => expect(api.householdPicks).toHaveBeenCalledWith({...scope, remoteId:'new', sync:true}));
});
