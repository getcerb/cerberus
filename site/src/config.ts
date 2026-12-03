import { getAddress, isAddress } from 'viem';
import { B } from './brand';
import { ELYSIUM_ID } from './lib/elysium';

// Addresses come from the build environment (site/.env.production, see .env.production.example). Unset = that
// piece is not deployed, and the site shows its "not live yet" state for it. Dev builds also accept
// ?vault=0x..&swap=0x.. etc. (see vault/Vault.tsx) so a local fork can be used.
const env = import.meta.env as Record<string, string | undefined>;
const addr = (name: string): `0x${string}` | null => {
  const v = env[name]?.trim();
  return v && isAddress(v) ? getAddress(v) : null;
};
const block = (name: string): bigint => {
  const v = env[name]?.trim();
  return v && /^\d+$/.test(v) ? BigInt(v) : 0n;
};

/** The one chain the vault, the swap, the tripwire and the launchpad live on. */
export const CHAIN_ID = ELYSIUM_ID;

/** The coin: a Montra launch on Elysium (native HYPE pair, fixed 1,000,000,000 supply). null until launched. */
export const TOKEN_ADDRESS = addr('VITE_TOKEN_ADDRESS');

/** CerberusVault (hash-signature vault). null until deploy. */
export const VAULT_ADDRESS = addr('VITE_VAULT_ADDRESS');
/** Elysium block the vault was deployed in (log scans start here). */
export const VAULT_BLOCK = block('VITE_VAULT_BLOCK');

/** The public post that coined "bunker mode" (a third party's post, not ours). */
export const DRAKE_TWEET = 'https://x.com/drakefjustin/status/2107837081313505768';

/** Official X account and source repo: set in brand.js once they exist under the product's name. */
export const X_URL: string | null = B.xUrl;
export const X_HANDLE: string | null = B.xHandle;
export const GITHUB_URL: string | null = B.github;

/** CerberusTripwire (ECDSA canary + escape hatch into the vault). null until deploy. */
export const TRIPWIRE_ADDRESS = addr('VITE_TRIPWIRE_ADDRESS');

/** CerberusLaunchpad (hash-signed coin launches that go through Montra's factory). null until deploy. */
export const LAUNCHPAD_ADDRESS = addr('VITE_LAUNCHPAD_ADDRESS');
/** Elysium block the launchpad was deployed in (log scans start here). */
export const LAUNCHPAD_BLOCK = block('VITE_LAUNCHPAD_BLOCK');

/** CerberusSwap (buy and sell inside the vault, 0.5% of the HYPE side). null until deploy. */
export const SWAP_ADDRESS = addr('VITE_SWAP_ADDRESS');
/** Elysium block CerberusSwap was deployed in. */
export const SWAP_BLOCK = block('VITE_SWAP_BLOCK');
/** The gasless relayer. Same origin: api/relay.js forwards to the relayer box. */
export const RELAY_URL = '/api/relay';
