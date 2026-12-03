import type { Chain, Hex } from 'viem';

export const ELYSIUM_ID: 99901;
export const ELYSIUM_RPC: string;
export const NATIVE: string;
export const CHAIN_NAME: string;
export const EXPLORER: string | null;
export const ADDR: Readonly<{
  poolManager: Hex;
  positionManager: Hex;
  universalRouter: Hex;
  v4Quoter: Hex;
  permit2: Hex;
  multicall3: Hex;
  create2Proxy: Hex;
  whype: Hex;
  montraFactory: Hex;
  montraHook: Hex;
}>;
export const MONTRA_POOL: Readonly<{ fee: number; tickSpacing: number; hooks: Hex }>;
export const MONTRA_CONFIG_URL: string;
export function montraTokenUrl(a: string): string;
export const elysium: Chain;
export function exAddr(a: string): string | undefined;
export function exTx(h: string): string | undefined;
