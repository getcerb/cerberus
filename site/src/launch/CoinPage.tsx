import { B } from '../brand';
import { NATIVE, exAddr, montraTokenUrl } from '../lib/elysium';
import { useEffect, useState } from 'react';
import { formatEther, formatUnits, hexToBytes, zeroHash, type Hex } from 'viem';
import launchpadAbi from './abi/CerberusLaunchpad';
import { CHAIN_ID, LAUNCHPAD } from './config';
import { useMarket } from './data';
import { shortId } from './keys';
import { ago, compact, errText, short, usd } from './format';
import { client, type CoinRow, type LaunchInfo } from './market';
import { launchDigest } from './pq/digest';
import * as xmss from './pq/xmss.js';
import { AddrLink, Avatar, Copy, Ext, Spin, TxLink } from './ui';
import { useLaunch } from './LaunchHome';

const safeUrl = (u?: string) => (u && /^https:\/\//i.test(u) ? u : '');

export default function CoinPage({ address }: { address: Hex }) {
  const m = useMarket();
  const row = (m.coins ?? []).find(c => c.token.toLowerCase() === address?.toLowerCase()) ?? null;
  const info = useLaunch(row);

  if (!LAUNCHPAD) return <section className="sec lp"><div className="panel lp-empty"><b>The launchpad is not deployed yet.</b><a href="#launch">Back to the launchpad</a></div></section>;
  if (m.coins !== null && !row) return <section className="sec lp"><div className="panel lp-empty"><b>No coin at this address on {short(LAUNCHPAD)}.</b><a href="#launch">Back to coins</a></div></section>;
  if (!row) return <section className="sec lp"><div className="panel lp-empty"><Spin /></div></section>;

  const mo = row.montra;
  const name = mo?.name ?? info?.name ?? '…';
  const symbol = mo?.symbol ?? info?.symbol ?? '';
  const soc = info?.params.profile.socials;
  const link = { website: safeUrl(soc?.website), x: safeUrl(soc?.twitter), telegram: safeUrl(soc?.telegram) };
  const desc = info?.params.profile.description ?? mo?.description;
  const toVault = !!info && info.params.devVault !== zeroHash;

  return (
    <section className="sec lp lp-coin">
      <a className="dim small mono" href="#launch">← all coins</a>
      <div className="coin-top">
        <Avatar src={mo?.imageUrl} digest={info?.digest} size={56} />
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <h1>{name}</h1>
            <span className="tk">${symbol}</span>
            <span className="lchip ok" title="The launch transaction verified this coin's hash-based signature">✓ PQ-signed · key #{row.leaf}</span>
          </div>
          <div className="row small dim2" style={{ marginTop: 4, flexWrap: 'wrap', gap: 12 }}>
            <span>
              CA <Copy text={row.token} label={<span className="mono">{short(row.token, 6)}</span>} />
            </span>
            <span>
              by <span className="idc">{shortId(row.identity)}</span> · <AddrLink a={row.creator} />
            </span>
            <span>{ago(row.launchedAt)} ago</span>
          </div>
        </div>
        <span className="grow" />
        <div className="coin-links">
          <Ext href={montraTokenUrl(row.token)} className="btn sm primary">Trade on Montra</Ext>
          <a className="btn sm" href={`#vault?buy=${row.token}`}>Buy inside the vault</a>
          {link.website && <Ext href={link.website} className="btn sm">Website</Ext>}
          {link.x && <Ext href={link.x} className="btn sm">X</Ext>}
          {link.telegram && <Ext href={link.telegram} className="btn sm">Telegram</Ext>}
          {exAddr(row.token) && <Ext href={exAddr(row.token)!} className="btn sm">Explorer</Ext>}
        </div>
      </div>
      {desc && <p className="dim2" style={{ margin: '-4px 0 14px', maxWidth: 780 }}>{desc}</p>}

      <div className="lstats lstats-4">
        <div><div className="k">Price</div><div className="v">{mo?.priceUsd != null ? `$${mo.priceUsd < 0.01 ? mo.priceUsd.toPrecision(3) : mo.priceUsd.toFixed(4)}` : '—'}</div></div>
        <div><div className="k">Market cap</div><div className="v">{usd(mo?.marketCapUsd)}</div></div>
        <div><div className="k">24h volume</div><div className="v">{usd(mo?.volume24hUsd)}</div></div>
        <div><div className="k">Holders</div><div className="v">{mo?.holders != null ? compact(mo.holders, 0) : '—'}</div></div>
      </div>
      <p className="dim small" style={{ margin: '6px 0 16px' }}>Market numbers as reported by Montra's API{mo ? '' : ' (not answering right now)'}. Trading happens in Montra's pool; this page does not trade.</p>

      <div className="lp-two">
        <div className="panel">
          <div className="panel-h">Launch signature</div>
          <Verify row={row} info={info} />
        </div>
        <div className="panel">
          <div className="panel-h">What was signed</div>
          <div className="panel-b col" style={{ gap: 0 }}>
            {!info ? <Spin /> : (
              <>
                <div className="lkv"><span>Launch transaction</span><span><TxLink h={info.tx} /></span></div>
                <div className="lkv"><span>Sent by</span><span><AddrLink a={info.creator} /></span></div>
                <div className="lkv"><span>Montra fee tier</span><span className="num">#{String(info.params.configId)}{mo?.totalFeePips ? ` · ${mo.totalFeePips / 10_000}%` : ''}</span></div>
                <div className="lkv"><span>Dev buy</span><span className="num">{Number(formatEther(info.devBuy)).toFixed(4)} {NATIVE} → {compact(Number(formatUnits(info.devTokens, 18)), 2)} coins</span></div>
                <div className="lkv"><span>Dev bag went to</span><span>{toVault ? <>a {B.account} <span className="mono dim2">{short(info.params.devVault, 6)}</span></> : <AddrLink a={info.params.devTo} />}</span></div>
                <div className="lkv"><span>Creator fees named</span><span><AddrLink a={info.params.feeTo} /></span></div>
                <div className="lkv"><span>{B.name} share of creator fees</span><span className="num">{info.platformShareBps / 100}%</span></div>
                <div className="lkv"><span>Metadata file</span><span>{safeUrl(info.params.metadataURI) ? <Ext href={info.params.metadataURI} className="mono dim2">{info.params.metadataURI.slice(0, 38)}{info.params.metadataURI.length > 38 ? '…' : ''}</Ext> : '—'}</span></div>
              </>
            )}
            <p className="dim small" style={{ paddingTop: 10 }}>
              These are the values at launch. The fee wallet can redirect its share on Montra afterwards with an
              ordinary signature; that is outside the launchpad.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Re-runs the launch signature check in the browser, from the launch logs alone. */
function Verify({ row, info }: { row: CoinRow; info: LaunchInfo | null }) {
  const [res, setRes] = useState<null | { digestOk: boolean; rootOk: boolean; idOk: boolean; burned: boolean; digits: number[]; leafHash: string; path: xmss.Trace['path']; digest: Hex }>(null);
  const [shown, setShown] = useState(0);
  const [err, setErr] = useState('');
  useEffect(() => { setRes(null); }, [row.token]);
  const run = async () => {
    setErr('');
    setRes(null);
    setShown(0);
    try {
      if (!info || !LAUNCHPAD) throw new Error('Launch logs not loaded yet.');
      const digest = launchDigest({ chainId: CHAIN_ID, launchpad: LAUNCHPAD, identity: info.identity, leaf: info.leaf, creator: info.creator, p: info.params });
      const trace: xmss.Trace = {};
      const root = xmss.rootFromSignature(hexToBytes(info.seed), info.leaf, hexToBytes(digest), info.wots, info.auth, trace);
      const id = xmss.toHex(xmss.identityId(hexToBytes(info.seed), hexToBytes(info.root)));
      const burned = (await client.readContract({ address: LAUNCHPAD, abi: launchpadAbi, functionName: 'isLeafUsed', args: [row.identity, info.leaf] })) as boolean;
      setRes({
        digestOk: digest === info.digest,
        rootOk: xmss.toHex(root) === info.root.toLowerCase(),
        idOk: id === row.identity.toLowerCase(),
        burned,
        digits: trace.digits!,
        leafHash: trace.leafHash!,
        path: trace.path!,
        digest,
      });
      let n = 0;
      const t = setInterval(() => {
        n += 1;
        setShown(n);
        if (n > 67 + 10) clearInterval(t);
      }, 18);
    } catch (e) {
      setErr(errText(e));
    }
  };
  const all = res && res.digestOk && res.rootOk && res.idOk && res.burned;
  return (
    <div className="panel-b col" style={{ gap: 12 }}>
      <p className="dim2 small">
        The launch transaction already checked this signature, or the launchpad would not list the coin. This re-runs
        the same math here, with nothing but keccak256 and the launch logs: no server, no ECDSA.
      </p>
      <div className="row">
        <button className="btn primary" onClick={run} disabled={!info}>Verify in my browser</button>
        {res && <span className={all ? 'lchip ok' : 'lchip bad'}>{all ? '✓ valid post-quantum signature' : '✗ mismatch'}</span>}
      </div>
      {err && <p className="err">{err}</p>}
      {res && (
        <>
          <div className="lkv"><span>1 · message rebuilt from the logged fields</span><span className={res.digestOk ? 'green' : 'red'}>{res.digestOk ? '✓ ' : '✗ '}{short(res.digest, 8)}</span></div>
          <div className="digits">
            {res.digits.map((d, i) => (
              <span key={i} className={`${i >= 64 ? 'ck' : ''} ${i < shown ? 'hot' : ''}`}>{i < shown ? d.toString(16) : '·'}</span>
            ))}
          </div>
          <div className="lkv"><span>2 · 67 hash chains finished → leaf #{info!.leaf}</span><span className="mono dim2">{short(res.leafHash, 8)}</span></div>
          <div className="climb">
            {res.path!.map((p, i) => (
              <div key={i} className={shown > 67 + i ? 'done' : ''}>
                <span>level {p.height}</span>
                <span>{shown > 67 + i ? short(p.node, 10) : '…'}</span>
              </div>
            ))}
          </div>
          <div className="lkv"><span>3 · root matches the creator’s key</span><span className={res.rootOk ? 'green' : 'red'}>{res.rootOk ? '✓' : '✗'} {short(info!.root, 8)}</span></div>
          <div className="lkv"><span>4 · key belongs to creator {shortId(row.identity)}</span><span className={res.idOk ? 'green' : 'red'}>{res.idOk ? '✓' : '✗'}</span></div>
          <div className="lkv"><span>5 · one-time key #{info!.leaf} burned on-chain</span><span className={res.burned ? 'green' : 'red'}>{res.burned ? '✓' : '✗'}</span></div>
        </>
      )}
    </div>
  );
}
