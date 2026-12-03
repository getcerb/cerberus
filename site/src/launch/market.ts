// What the launch pages show comes from two places, and the pages say which is which:
//   - the launchpad contract on Elysium (who launched, with which one-time key, the signed fields, the signature);
//   - Montra's public API (name, picture, price, market cap, holders). Montra runs the token, its pool and the
//     numbers about them; if its API is down those cells are empty, the on-chain part still works.
import { decodeEventLog, type Hex, type Log } from 'viem';
import launchpadAbi from './abi/CerberusLaunchpad';
import { client as chainClient } from '../chains';
import { CHAIN_ID, LAUNCHPAD } from './config';
import { MONTRA_CONFIG_URL } from '../lib/elysium';
import type { LaunchParams } from './pq/digest';
import { cget, cset } from './cache';

export const client = chainClient(CHAIN_ID);

export const lp = () => {
  if (!LAUNCHPAD) throw new Error('Launchpad not deployed yet.');
  return LAUNCHPAD;
};

/** As reported by Montra's API. Every field may be missing. */
export interface MontraInfo {
  name?: string;
  symbol?: string;
  imageUrl?: string;
  description?: string;
  priceUsd?: number;
  marketCapUsd?: number;
  volume24hUsd?: number;
  holders?: number;
  totalFeePips?: number;
  stage?: string;
}

export interface CoinRow {
  token: Hex;
  identity: Hex;
  creator: Hex;
  leaf: number;
  launchedAt: number;
  launchBlock: bigint;
  poolId: Hex;
  montra: MontraInfo | null;
}

const API = MONTRA_CONFIG_URL.replace(/\/config$/, '');
const httpsOnly = (u: unknown) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

export async function montraInfo(token: Hex): Promise<MontraInfo | null> {
  try {
    const r = await fetch(`${API}/tokens/${token.toLowerCase()}`, { signal: AbortSignal.timeout(8_000) });
    if (!r.ok) return null;
    const j = (await r.json()) as Record<string, unknown>;
    return {
      name: str(j.name, 64),
      symbol: str(j.symbol, 24),
      imageUrl: httpsOnly(j.imageUrl),
      description: str(j.description, 600),
      priceUsd: num(j.priceUsd),
      marketCapUsd: num(j.marketCapUsd),
      volume24hUsd: num(j.volume24hUsd),
      holders: num(j.holders),
      totalFeePips: num(j.totalFeePips),
      stage: str((j.graduation as { stage?: unknown } | undefined)?.stage, 24),
    };
  } catch {
    return null;
  }
}

/** The coins launched through the launchpad, newest first (the newest 200). */
export async function loadCoins(): Promise<CoinRow[]> {
  const address = lp();
  const count = (await client.readContract({ address, abi: launchpadAbi, functionName: 'coinsCount' })) as bigint;
  if (count === 0n) return [];
  const from = count > 200n ? count - 200n : 0n;
  const tokens = (await client.readContract({ address, abi: launchpadAbi, functionName: 'coinsSlice', args: [from, 200n] })) as readonly Hex[];
  const recs = await client.multicall({
    contracts: tokens.map(t => ({ address, abi: launchpadAbi, functionName: 'coins', args: [t] }) as const),
    allowFailure: false,
  });
  const infos = await Promise.all(tokens.map(t => montraInfo(t)));
  return tokens
    .map((token, i) => {
      const r = recs[i] as readonly [Hex, Hex, number, bigint, bigint, Hex];
      return { token, identity: r[0], creator: r[1], leaf: Number(r[2]), launchedAt: Number(r[3]), launchBlock: r[4], poolId: r[5], montra: infos[i] };
    })
    .reverse();
}

/** Everything the launch transaction logged: the signed fields and the signature over them. */
export interface LaunchInfo {
  tx: Hex;
  identity: Hex;
  creator: Hex;
  leaf: number;
  name: string;
  symbol: string;
  devBuy: bigint;
  devTokens: bigint;
  params: LaunchParams;
  platform: Hex;
  platformShareBps: number;
  digest: Hex;
  seed: Hex;
  root: Hex;
  wots: Hex[];
  auth: Hex[];
}

const infoCache = new Map<string, Promise<LaunchInfo | null>>();

export function launchInfo(token: Hex, launchBlock: bigint): Promise<LaunchInfo | null> {
  const key = `launchinfo:v2:${CHAIN_ID}:${LAUNCHPAD}:${token.toLowerCase()}`;
  let p = infoCache.get(key);
  if (!p) {
    p = (async () => {
      const hit = await cget<LaunchInfo>(key);
      if (hit) return hit;
      const logs = await client.getLogs({ address: lp(), fromBlock: launchBlock, toBlock: launchBlock });
      const info = parseLaunch(logs, token);
      if (info) cset(key, info).catch(() => {});
      return info;
    })();
    infoCache.set(key, p);
    p.catch(() => infoCache.delete(key));
  }
  return p;
}

function parseLaunch(logs: Log[], token: Hex): LaunchInfo | null {
  const out: Partial<LaunchInfo> = {};
  for (const l of logs) {
    let ev: { eventName: string; args: Record<string, unknown> };
    try {
      ev = decodeEventLog({ abi: launchpadAbi, data: l.data, topics: l.topics }) as never;
    } catch {
      continue;
    }
    const a = ev.args;
    if (String(a.token ?? '').toLowerCase() !== token.toLowerCase()) continue;
    if (ev.eventName === 'Launched') {
      Object.assign(out, { tx: l.transactionHash, identity: a.identity, creator: a.creator, leaf: Number(a.leaf), name: a.name, symbol: a.symbol, devBuy: a.devBuy, devTokens: a.devTokens });
    } else if (ev.eventName === 'Params') {
      out.params = a.params as LaunchParams;
    } else if (ev.eventName === 'Payees') {
      out.platform = a.platform as Hex;
      out.platformShareBps = Number(a.platformShareBps);
    } else if (ev.eventName === 'Attested') {
      Object.assign(out, { digest: a.digest, seed: a.seed, root: a.root, wots: [...(a.wots as Hex[])], auth: [...(a.auth as Hex[])] });
    }
  }
  return out.tx && out.params && out.digest && out.platform ? (out as LaunchInfo) : null;
}

/** Montra fee tiers that are quoted in native HYPE: one per fee level (the lowest tier id of each). */
export interface Tier {
  id: bigint;
  feePips: number;
}

export async function tiers(): Promise<Tier[]> {
  const r = await fetch(MONTRA_CONFIG_URL, { signal: AbortSignal.timeout(8_000) });
  if (!r.ok) throw new Error('Montra did not answer.');
  const j = (await r.json()) as { configs?: { id: number; quote: string; totalFeePips: number; enabled: boolean }[] };
  const seen = new Map<number, Tier>();
  for (const c of j.configs ?? []) {
    if (!c.enabled || !/^0x0{40}$/i.test(c.quote) || seen.has(c.totalFeePips)) continue;
    seen.set(c.totalFeePips, { id: BigInt(c.id), feePips: c.totalFeePips });
  }
  return [...seen.values()].sort((a, b) => a.feePips - b.feePips).slice(0, 8);
}
