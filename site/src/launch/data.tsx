// One shared poll for the launch pages: the launchpad's coins (chain), what Montra says about them (its API), the
// HYPE price and the gas price. Draws the last snapshot instantly.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { LAUNCHPAD } from './config';
import { client, loadCoins, type CoinRow } from './market';
import { fetchPrices } from '../prices';

interface Market {
  coins: CoinRow[] | null;
  /** HYPE in USD (from Montra's API), null when unknown */
  usd: number | null;
  gasGwei: number | null;
  error: string | null;
  refresh(): void;
}

const Ctx = createContext<Market | null>(null);
const SNAP = `cerberus:launch:coins:v2:${LAUNCHPAD}`;

function loadSnap(): CoinRow[] | null {
  try {
    const raw = sessionStorage.getItem(SNAP);
    if (!raw) return null;
    return JSON.parse(raw, (_k, v) => (typeof v === 'string' && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
  } catch {
    return null;
  }
}

function saveSnap(c: CoinRow[]) {
  try {
    sessionStorage.setItem(SNAP, JSON.stringify(c, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
  } catch {
    /* ignore */
  }
}

export function MarketProvider({ children }: { children: ReactNode }) {
  const [coins, setCoins] = useState<CoinRow[] | null>(() => (LAUNCHPAD ? loadSnap() : []));
  const [usd, setUsd] = useState<number | null>(null);
  const [gasGwei, setGas] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const [p, g] = await Promise.all([fetchPrices().catch(() => null), client.getGasPrice().catch(() => null)]);
      if (p?.hype) setUsd(p.hype);
      if (g) setGas(Number(g) / 1e9);
      if (!LAUNCHPAD) return;
      const c = await loadCoins();
      setCoins(c);
      saveSnap(c);
      setError(null);
    } catch (e) {
      setError((e as Error).message?.split('\n')[0] ?? 'RPC error');
      setCoins(c => c ?? []);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, 20_000);
    return () => clearInterval(t);
  }, [load]);

  return <Ctx.Provider value={{ coins, usd, gasGwei, error, refresh: load }}>{children}</Ctx.Provider>;
}

export function useMarket(): Market {
  const v = useContext(Ctx);
  if (!v) throw new Error('useMarket outside MarketProvider');
  return v;
}
