// Elysium (chain 99901): the one chain the vault, the swap, the tripwire and the launchpad run on.
// Shared by the site and the node scripts in launch/ and launchpad/, so there is one copy of every address.
//
// Every address below was read back from the chain on 2026-11-29 (code present, and the cross-references agree:
// quoter.poolManager(), universalRouter.poolManager() and .V4_POSITION_MANAGER(), positionManager.poolManager(),
// .permit2() and .WETH9(), factory.poolManager(), factory.getModuleSet(0).hook; WHYPE name/symbol/decimals).
import { defineChain } from 'viem';

export const ELYSIUM_ID = 99901;
export const ELYSIUM_RPC = 'https://rpc.montramarkets.xyz';
export const NATIVE = 'HYPE';
export const CHAIN_NAME = 'Elysium';
/** Block explorer base URL. None has been confirmed for this chain yet: while null, links render as plain text. */
export const EXPLORER = null;

export const ADDR = Object.freeze({
  poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1',
  positionManager: '0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518',
  universalRouter: '0xA13f7611115752DEB2B13813BDDE16A5073e4b45',
  v4Quoter: '0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  create2Proxy: '0x4e59b44847b379578588920cA78FbF26c0B4956C',
  whype: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81',
  montraFactory: '0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15',
  montraHook: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC',
});

/** Every Montra coin trades in one Uniswap v4 pool: native HYPE / coin, dynamic-fee flag, spacing 200, Montra's hook. */
export const MONTRA_POOL = Object.freeze({ fee: 0x800000, tickSpacing: 200, hooks: ADDR.montraHook });
export const MONTRA_CONFIG_URL = 'https://api.montramarkets.xyz/api/config';
/** A coin's page on Montra (where it trades outside the vault). */
export const montraTokenUrl = a => `https://montramarkets.xyz/token/${String(a).toLowerCase()}`;

export const elysium = defineChain({
  id: ELYSIUM_ID,
  name: CHAIN_NAME,
  nativeCurrency: { name: NATIVE, symbol: NATIVE, decimals: 18 },
  rpcUrls: { default: { http: [ELYSIUM_RPC] } },
  contracts: { multicall3: { address: ADDR.multicall3 } },
});

export const exAddr = a => (EXPLORER ? `${EXPLORER}/address/${a}` : undefined);
export const exTx = h => (EXPLORER ? `${EXPLORER}/tx/${h}` : undefined);
