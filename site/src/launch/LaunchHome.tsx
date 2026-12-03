import { B } from '../brand';
import { useEffect, useMemo, useState } from 'react';
import { hexToBytes, keccak256, toBytes } from 'viem';
import { LAUNCHPAD } from './config';
import { useMarket } from './data';
import { shortId } from './keys';
import { ago, usd } from './format';
import { digitsOf } from './pq/xmss.js';
import { launchInfo, type CoinRow, type LaunchInfo } from './market';
import { Avatar, Fingerprint, Matrix, Spin, go } from './ui';

type Sort = 'new' | 'mcap';

export default function LaunchHome() {
  const m = useMarket();
  const [sort, setSort] = useState<Sort>('new');
  const rows = useMemo(() => {
    const list = [...(m.coins ?? [])];
    if (sort === 'mcap') list.sort((a, b) => (b.montra?.marketCapUsd ?? 0) - (a.montra?.marketCapUsd ?? 0));
    return list;
  }, [m.coins, sort]);
  const empty = !LAUNCHPAD || (m.coins !== null && rows.length === 0);

  return (
    <section className="sec lp" id="launch">
      <div className="lp-head">
        <div>
          <h1 className="display lp-h">Launchpad</h1>
          <p className="sec-p">
            Coins launched on Montra with a post-quantum signature. The launch transaction checks a hash-based
            signature over every field of the coin before Montra creates it, then burns that key. The coin, its pool
            and its fees are Montra's; the proof of who launched it is ours.
          </p>
          <div className="row" style={{ marginTop: 18, flexWrap: 'wrap' }}>
            <a className="btn primary lg" href="#launch/new">Launch a coin</a>
            <a className="btn lg" href="#launch/keys">My launch keys</a>
          </div>
        </div>
        <div className="lp-spec">
          <div><span>Signature</span><b>XMSS · WOTS w16</b></div>
          <div><span>Checked by</span><b>the launch tx</b></div>
          <div><span>Coin and pool</span><b>Montra · HYPE pair</b></div>
          <div><span>Supply</span><b>1,000,000,000</b></div>
          <div><span>Creator fees</span><b>50% creator / 50% platform</b></div>
          <div><span>Dev bag</span><b>wallet or your {B.account}</b></div>
          <div><span>Admin keys in our contract</span><b>0</b></div>
        </div>
      </div>

      {empty ? (
        <Bench live={!!LAUNCHPAD} />
      ) : (
        <>
          <div className="lp-board-h">
            <h2 className="display">Coins</h2>
            <span className="dim mono small">{m.coins?.length ?? 0} launched here</span>
            <span className="grow" />
            <div className="seg">
              {([['new', 'New'], ['mcap', 'Top']] as const).map(([k, l]) => (
                <button key={k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>{l}</button>
              ))}
            </div>
          </div>
          {m.error && <p className="err" style={{ marginBottom: 10 }}>RPC: {m.error}</p>}
          {m.coins === null ? (
            <div className="panel lp-empty"><Spin /></div>
          ) : (
            <div className="lcards">
              {rows.map(c => <Card key={c.token} c={c} />)}
            </div>
          )}
          <p className="dim small" style={{ marginTop: 10 }}>Names, pictures and market numbers come from Montra's API. The signature and the creator come from the chain.</p>
        </>
      )}

      <div className="lp-steps">
        <div><span className="n">01</span><b>Phrase</b><p>One 24-word {B.account} phrase grows 1,024 one-time launch keys in your browser. The same phrase opens your vault.</p></div>
        <div><span className="n">02</span><b>Sign</b><p>One key signs everything: name, ticker, links, fee tier, dev buy, where the bag and the fees go, your wallet.</p></div>
        <div><span className="n">03</span><b>Verify</b><p>The launch transaction checks the signature and burns the key before Montra creates the coin. No server.</p></div>
        <div><span className="n">04</span><b>Trade</b><p>The coin trades on Montra like any other, and can be bought and sold from inside the vault.</p></div>
      </div>
    </section>
  );
}

export function useLaunch(c: Pick<CoinRow, 'token' | 'launchBlock'> | null) {
  const [info, setInfo] = useState<LaunchInfo | null>(null);
  useEffect(() => {
    if (!c) return setInfo(null);
    let dead = false;
    launchInfo(c.token, c.launchBlock).then(i => !dead && setInfo(i)).catch(() => {});
    return () => {
      dead = true;
    };
  }, [c?.token, c?.launchBlock]); // eslint-disable-line react-hooks/exhaustive-deps
  return info;
}

function Card({ c }: { c: CoinRow }) {
  const info = useLaunch(c);
  const open = () => go(`#coin/${c.token}`);
  const name = c.montra?.name ?? info?.name ?? '…';
  const symbol = c.montra?.symbol ?? info?.symbol ?? '';
  return (
    <div className="lcard" onClick={open} role="link" tabIndex={0} onKeyDown={e => e.key === 'Enter' && open()}>
      <div className="lcard-img">
        {c.montra?.imageUrl ? <img src={c.montra.imageUrl} alt={`${name} image`} loading="lazy" /> : <Fingerprint digest={info?.digest} height={60} width={2} gap={1} />}
        <span className="lchip ok badge">✓ PQ · #{c.leaf}</span>
        <span className="age">{ago(c.launchedAt)}</span>
      </div>
      <div className="lcard-b">
        <div className="lcard-t">
          <b>${symbol}</b>
          <span>{name}</span>
        </div>
        <Fingerprint digest={info?.digest} height={12} gap={1} fill />
        <div className="lcard-n">
          <div><span className="k">MCap</span><span className="v">{usd(c.montra?.marketCapUsd)}</span></div>
          <div><span className="k">24h vol</span><span className="v">{usd(c.montra?.volume24hUsd)}</span></div>
          <div><span className="k">Holders</span><span className="v">{c.montra?.holders ?? '—'}</span></div>
        </div>
        <div className="row small dim">by <span className="idc">{shortId(c.identity)}</span></div>
      </div>
    </div>
  );
}

export function CoinAvatar({ c, size }: { c: CoinRow; size: number }) {
  const info = useLaunch(c);
  return <Avatar src={c.montra?.imageUrl} digest={info?.digest} size={size} />;
}

/** Empty board: type a ticker, watch the real Winternitz encoding of a message about it light up. */
function Bench({ live }: { live: boolean }) {
  const [t, setT] = useState(`${B.ticker}`);
  const tick = t.trim().toUpperCase() || `${B.ticker}`;
  const digest = useMemo(() => keccak256(toBytes(`cerberus/launch/bench/${tick}`)), [tick]);
  const digits = useMemo(() => digitsOf(hexToBytes(digest)), [digest]);
  const steps = digits.reduce((a, d) => a + (15 - d), 0);
  return (
    <div className="lp-bench">
      <div className="lp-bench-l">
        <span className="kicker">{live ? 'No coins yet. Be the first.' : 'The launchpad is not deployed yet. You can make your phrase now.'}</span>
        <h2 className="display">Explore the signature encoding</h2>
        <p className="dim2">
          The real Winternitz encoding: 64 message digits and 3 checksum digits (highlighted), each a hash chain 16
          steps tall. Change the ticker to see its encoding. This demonstration does not sign a launch.
        </p>
        <div className="lp-bench-in">
          <span>$</span>
          <input value={t} maxLength={12} spellCheck={false} aria-label="ticker" onChange={e => setT(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} />
        </div>
        <a className="btn primary lg" href={`#launch/new?ticker=${encodeURIComponent(tick)}`}>Launch ${tick} →</a>
      </div>
      <div className="lp-bench-r">
        <div className="k">
          <span>67 chains × 16 steps</span>
          <span>verifier walks {steps} hashes</span>
        </div>
        <Matrix digest={digest} />
        <div className="hexline">
          {digits.slice(0, 64).map(d => d.toString(16)).join('')}
          <b>{digits.slice(64).map(d => d.toString(16)).join('')}</b>
        </div>
      </div>
    </div>
  );
}
