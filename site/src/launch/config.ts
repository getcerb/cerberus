import { getAddress, isAddress, type Hex } from 'viem';
import { CHAIN_ID as HOME_CHAIN, LAUNCHPAD_ADDRESS, LAUNCHPAD_BLOCK, VAULT_ADDRESS } from '../config';
import { EXPLORER as ELYSIUM_EXPLORER } from '../lib/elysium';

// dev-only overrides for fork tests: ?launchpad=0x..&lpblock=N&vault=0x..
const q = () => new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
const devAddr = (name: string): Hex | null => {
  if (!import.meta.env.DEV) return null;
  const v = q().get(name);
  return v && isAddress(v) ? getAddress(v) : null;
};

export const LAUNCHPAD: Hex | null = devAddr('launchpad') ?? LAUNCHPAD_ADDRESS;
export const DEPLOY_BLOCK: bigint = import.meta.env.DEV && q().get('lpblock') ? BigInt(q().get('lpblock')!) : LAUNCHPAD_BLOCK;
export const VAULT: Hex | null = devAddr('vault') ?? VAULT_ADDRESS;
export const CHAIN_ID = HOME_CHAIN;
export const EXPLORER = ELYSIUM_EXPLORER ?? '';

/** Every coin launched here: 1,000,000,000 supply (fixed in the launchpad contract), 18 decimals. */
export const SUPPLY = 1_000_000_000n * 10n ** 18n;
