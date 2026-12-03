import { B } from '../brand';
import { NATIVE, CHAIN_NAME, ADDR } from '../lib/elysium';
import { useEffect, useMemo, useState } from 'react';
import { formatEther, parseAbi, parseEther, toBytes, zeroAddress, zeroHash, type Hex } from 'viem';
import launchpadAbi from './abi/CerberusLaunchpad';
import { CHAIN_ID, LAUNCHPAD } from './config';
import { useKeys, shortId } from './keys';
import { useWallet } from '../wallet';
import { useMarket } from './data';
import { launchDigest, type LaunchParams } from './pq/digest';
import { client, tiers as loadTiers, type Tier } from './market';
import { errText } from './format';
import { Avatar, Fingerprint, TxLink, go } from './ui';
import KeyGate from './KeyGate';

type Dest = 'wallet' | 'vault';
const STEPS = ['Pick an unused one-time key', 'Sign every field with it (in this browser)', 'Check the signature against the contract', 'Approve in your wallet', 'Montra creates the coin, its pool and your dev buy'];
const factoryAbi = parseAbi(['function launchFee() view returns (uint256)']);

const cleanUrl = (s: string) => {
  const v = s.trim();
  if (!v) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return u.protocol === 'https:' ? u.href.slice(0, 300) : '';
  } catch {
    return '';
  }
};

export default function LaunchForm({ ticker }: { ticker?: string }) {
  const k = useKeys();
  const w = useWallet();
  const m = useMarket();
  const [name, setName] = useState('');
  // the home page's signature bench hands over a ticker
  const [symbol, setSymbol] = useState(() => (ticker ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12));
  const [desc, setDesc] = useState('');
  const [logo, setLogo] = useState('');
  const [metaUri, setMetaUri] = useState('');
  const [site, setSite] = useState('');
  const [x, setX] = useState('');
  const [tg, setTg] = useState('');
  const [dev, setDev] = useState('');
  const [devDest, setDevDest] = useState<Dest>('vault');
  const [tierList, setTierList] = useState<Tier[] | null>(null);
  const [tier, setTier] = useState<bigint>(0n);
  const [step, setStep] = useState(-1);
  const [err, setErr] = useState('');
  const [hash, setHash] = useState<Hex | null>(null);
  const [bal, setBal] = useState<bigint | null>(null);

  useEffect(() => {
    loadTiers().then(t => { setTierList(t); if (t.length) setTier(t[0].id); }).catch(() => setTierList([]));
  }, []);
  useEffect(() => {
    if (!w.address) return setBal(null);
    client.getBalance({ address: w.address }).then(setBal).catch(() => setBal(null));
  }, [w.address, step]);

  let devWei = 0n;
  let devBad = false;
  try {
    devWei = dev.trim() ? parseEther(dev.trim()) : 0n;
  } catch {
    devBad = true;
  }

  const params = (creator: Hex): LaunchParams => ({
    name: name.trim(),
    symbol: symbol.trim(),
    metadataURI: cleanUrl(metaUri),
    profile: {
      logo: cleanUrl(logo),
      description: desc.trim().slice(0, 600),
      socials: { telegram: cleanUrl(tg), twitter: cleanUrl(x), discord: '', website: cleanUrl(site), extra: '' },
    },
    configId: tier,
    devBuy: devWei,
    // the dev buy is the first trade of a pool created in the same transaction: nobody can trade ahead of it
    minOut: 0n,
    devTo: devDest === 'wallet' ? creator : zeroAddress,
    devVault: devDest === 'vault' && k.vaultId ? k.vaultId : zeroHash,
    feeTo: creator,
  });

  // live preview of the digest (moves with every keystroke; the real one is rebuilt at launch)
  const preview = useMemo(
    () =>
      launchDigest({
        chainId: CHAIN_ID,
        launchpad: LAUNCHPAD ?? zeroAddress,
        identity: k.identity?.id ?? zeroHash,
        leaf: 0,
        creator: w.address ?? zeroAddress,
        p: params(w.address ?? zeroAddress),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, symbol, desc, logo, metaUri, site, x, tg, tier, devWei, devDest, k.identity, k.vaultId, w.address],
  );

  /** The file Montra reads at the metadata URL. The creator hosts it; this only builds it from the form. */
  const metaJson = useMemo(
    () => JSON.stringify({ name: name.trim(), symbol: symbol.trim(), description: desc.trim().slice(0, 600), image: cleanUrl(logo), website: cleanUrl(site), external_url: cleanUrl(site) }, null, 2),
    [name, symbol, desc, logo, site],
  );
  const saveMeta = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([metaJson], { type: 'application/json' }));
    a.download = `${symbol.trim().toLowerCase() || 'coin'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const formErr =
    !name.trim() ? 'Name your coin.' :
    toBytes(name.trim()).length > 32 ? 'Name is over 32 bytes.' :
    !/^[A-Za-z0-9$_.-]{1,12}$/.test(symbol.trim()) ? 'Ticker: 1–12 letters or digits.' :
    !cleanUrl(metaUri) ? 'Add the https address of the coin\'s metadata file.' :
    !cleanUrl(logo) ? 'Add the https address of the coin\'s picture.' :
    !desc.trim() ? 'Add a description.' :
    tierList !== null && tierList.length === 0 ? 'Could not read Montra\'s fee tiers. Try again.' :
    devBad ? 'Dev buy is not a number.' : '';

  const launch = async () => {
    setErr('');
    setHash(null);
    try {
      if (!LAUNCHPAD) throw new Error('The launchpad is not deployed yet.');
      if (formErr) throw new Error(formErr);
      if (!w.address || w.chainId !== CHAIN_ID) throw new Error(`Connect a wallet on ${CHAIN_NAME} first.`);
      if (!k.identity || !k.vaultId) throw new Error(`Unlock your ${B.account} phrase first.`);
      if (!w.walletClient) throw new Error('Wallet not ready, try again.');
      const creator = w.address;

      setStep(0);
      const leaf = await k.reserveLeaf();
      const p = params(creator);
      if (!(await client.readContract({ address: LAUNCHPAD, abi: launchpadAbi, functionName: 'nativeQuote', args: [p.configId] })))
        throw new Error(`That Montra fee tier is not paired with ${NATIVE}.`);
      const fee = await client.readContract({ address: ADDR.montraFactory, abi: factoryAbi, functionName: 'launchFee' });

      setStep(1);
      const digest = launchDigest({ chainId: CHAIN_ID, launchpad: LAUNCHPAD, identity: k.identity.id, leaf, creator, p });
      const onchain = await client.readContract({ address: LAUNCHPAD, abi: launchpadAbi, functionName: 'launchDigest', args: [k.identity.id, leaf, creator, p] as never });
      if (onchain !== digest) throw new Error('The contract computes a different message. Nothing was signed.');
      const sig = await k.signWith(leaf, digest);
      const s = { seed: k.identity.seedHex, root: k.identity.rootHex, leaf, wots: sig.wots, auth: sig.auth };

      setStep(2);
      const { request, result: token } = await client.simulateContract({
        account: creator,
        address: LAUNCHPAD,
        abi: launchpadAbi,
        functionName: 'launch',
        args: [p, s] as never,
        value: devWei + fee,
      });

      setStep(3);
      const gas = await client.estimateContractGas({ ...request, account: creator } as never);
      const h = await w.walletClient.writeContract({ ...(request as object), account: creator, gas: (gas * 12n) / 10n } as never);
      setHash(h);

      setStep(4);
      const r = await client.waitForTransactionReceipt({ hash: h });
      if (r.status !== 'success') throw new Error('The launch transaction reverted.');
      setStep(5);
      m.refresh();
      k.refreshLeaves().catch(() => {});
      go(`#coin/${token}`);
    } catch (e) {
      setErr(errText(e));
      setStep(-1);
    }
  };

  const busy = step >= 0 && step < 5;
  // a launch through the launchpad used about 1.63M gas on a fork of the chain
  const gasCost = m.gasGwei ? 1_700_000 * m.gasGwei * 1e-9 : null;

  return (
    <section className="sec lp lp-launch">
      <div>
        <a className="dim small mono" href="#launch">← all coins</a>
        <h1 className="display lp-h" style={{ marginTop: 10 }}>Launch a coin</h1>
        <p className="sec-p">
          One transaction: the launchpad checks your post-quantum signature over every field below, then Montra
          creates the coin, its {NATIVE} pool and your dev buy. The coin itself is a standard Montra coin.
        </p>
        <div className="form">
          <div className="two">
            <label>
              <span className="lbl">Name</span>
              <input className="field" value={name} maxLength={40} onChange={e => setName(e.target.value)} placeholder="Coin name" />
            </label>
            <label>
              <span className="lbl">Ticker</span>
              <input className="field mono" value={symbol} maxLength={12} onChange={e => setSymbol(e.target.value.replace(/\s/g, '').toUpperCase())} placeholder="TICKER" />
            </label>
          </div>
          <label>
            <span className="lbl">Description</span>
            <textarea className="field" rows={3} value={desc} maxLength={600} onChange={e => setDesc(e.target.value)} />
          </label>
          <label>
            <span className="lbl">Picture <em>https address of an image you host</em></span>
            <input className="field" value={logo} onChange={e => setLogo(e.target.value)} placeholder="https://…/logo.png" />
          </label>
          <div className="three">
            <label>
              <span className="lbl">Website <em>optional</em></span>
              <input className="field" value={site} onChange={e => setSite(e.target.value)} placeholder="https://" />
            </label>
            <label>
              <span className="lbl">X <em>optional</em></span>
              <input className="field" value={x} onChange={e => setX(e.target.value)} placeholder="https://x.com/…" />
            </label>
            <label>
              <span className="lbl">Telegram <em>optional</em></span>
              <input className="field" value={tg} onChange={e => setTg(e.target.value)} placeholder="https://t.me/…" />
            </label>
          </div>
          <div>
            <label>
              <span className="lbl">Metadata file <em>https address of a JSON file you host</em></span>
              <input className="field" value={metaUri} onChange={e => setMetaUri(e.target.value)} placeholder="https://…/coin.json" />
            </label>
            <p className="dim small" style={{ marginTop: 6 }}>
              Montra reads the coin's public details from this file. Nothing is stored on-chain for you and we host
              nothing: <button className="linkbtn" type="button" onClick={saveMeta}>save the file built from this form</button>, put it at
              that address, then launch.
            </p>
          </div>

          <div>
            <span className="lbl">Trading fee tier <em>set by Montra, charged by the coin's pool on every trade</em></span>
            <div className="seg" role="radiogroup" aria-label="Montra fee tier">
              {tierList === null ? <span className="dim small">reading Montra's tiers…</span> : tierList.map(t => (
                <button key={String(t.id)} type="button" role="radio" aria-checked={tier === t.id} className={tier === t.id ? 'on' : ''} onClick={() => setTier(t.id)}>
                  {t.feePips / 10_000}%
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="lbl">Dev buy <em>in the launch transaction, before anyone else can trade</em></span>
            <div className="trade-amt">
              <input className="field" inputMode="decimal" value={dev} onChange={e => setDev(e.target.value)} placeholder="0" />
              <span className="unit">{NATIVE}</span>
            </div>
            <div className="row small dim2" style={{ marginTop: 6, justifyContent: 'space-between' }}>
              <span>Optional</span>
              <span>wallet: {bal == null ? '—' : `${Number(formatEther(bal)).toFixed(4)} ${NATIVE}`}</span>
            </div>
          </div>

          <div>
            <span className="lbl">Dev bag goes to</span>
            <div className="opt">
              <button type="button" className={devDest === 'vault' ? 'on' : ''} onClick={() => setDevDest('vault')}>
                <b>My {B.account}</b>
                <span>Lands in your CerberusVault account. Only your 24 words can move it, no ECDSA key can.</span>
              </button>
              <button type="button" className={devDest === 'wallet' ? 'on' : ''} onClick={() => setDevDest('wallet')}>
                <b>My wallet</b>
                <span>Normal tokens in the connected wallet.</span>
              </button>
            </div>
          </div>
          <p className="dim small">
            Creator fees are paid by Montra's fee splitter to the connected wallet, with a share to {B.name} that the
            launchpad contract fixes. That wallet controls its share with an ordinary signature: fees are not behind
            your {B.account} phrase.
          </p>
        </div>
      </div>

      <div className="col sticky" style={{ gap: 14 }}>
        <div className="panel">
          <div className="panel-h">Preview</div>
          <div className="panel-b col" style={{ gap: 12 }}>
            <div className="coin-cell">
              <Avatar src={cleanUrl(logo) || undefined} digest={preview} size={52} />
              <div style={{ minWidth: 0 }}>
                <div className="nm" style={{ fontSize: 16 }}>{name.trim() || 'Your coin'}</div>
                <div className="tk">${symbol.trim() || 'TICKER'}</div>
              </div>
            </div>
            {desc.trim() && <p className="dim2 small">{desc.trim().slice(0, 180)}</p>}
            <div>
              <div className="row small dim" style={{ justifyContent: 'space-between' }}>
                <span>signature fingerprint</span>
                <span className="mono">{preview.slice(0, 12)}…</span>
              </div>
              <div style={{ marginTop: 6 }}>
                <Fingerprint digest={preview} height={44} width={3} gap={1} />
              </div>
            </div>
            <div className="signs">
              <div>name, ticker, description, picture, links, metadata address</div>
              <div>Montra fee tier</div>
              <div>dev buy amount and where the bag goes</div>
              <div>where the creator fees go</div>
              <div>the wallet sending the transaction</div>
              <div>this launchpad and this chain</div>
            </div>
            <div className="lkv">
              <span>Supply</span>
              <span className="num">1,000,000,000</span>
            </div>
            <div className="lkv">
              <span>Network cost (estimate)</span>
              <span className="num">{gasCost != null ? `~${gasCost < 0.001 ? gasCost.toFixed(5) : gasCost.toFixed(4)} ${NATIVE}` : '—'}</span>
            </div>
          </div>
        </div>

        {k.status !== 'ready' ? (
          <KeyGate why={`Your coin is signed with keys grown from your ${B.account} phrase. Unlock or create one to launch.`}>{null}</KeyGate>
        ) : (
          <div className="panel">
            <div className="panel-b col" style={{ gap: 10 }}>
              <div className="row small" style={{ justifyContent: 'space-between' }}>
                <span className="dim">signing as</span>
                <a href="#launch/keys" className="idc">{shortId(k.identity!.id)}</a>
              </div>
              <div className="row small" style={{ justifyContent: 'space-between' }}>
                <span className="dim">one-time keys left</span>
                <span className="num">{1024 - k.used.size}</span>
              </div>
              {!w.address ? (
                <button className="btn primary lg block" disabled={w.connecting} onClick={() => w.connect()}>
                  Connect wallet
                </button>
              ) : w.chainId !== CHAIN_ID ? (
                <button className="btn primary lg block" onClick={() => w.switchChain(CHAIN_ID).catch(e => setErr(errText(e)))}>
                  Switch to {CHAIN_NAME}
                </button>
              ) : (
                <button className="btn primary lg block" disabled={busy || !!formErr || !LAUNCHPAD} onClick={launch}>
                  {!LAUNCHPAD ? 'Launchpad not deployed yet' : busy ? 'Launching…' : 'Sign & launch'}
                </button>
              )}
              {formErr && name && <p className="dim small">{formErr}</p>}
              {step >= 0 && (
                <div className="steps">
                  {STEPS.map((s, i) => (
                    <div key={s} className={i < step ? 'done' : i === step ? 'on' : ''}>
                      <i>{i < step ? '✓' : i === step ? '›' : '·'}</i>
                      {s}
                    </div>
                  ))}
                </div>
              )}
              {hash && (
                <p className="small dim2">
                  tx <TxLink h={hash} />
                </p>
              )}
              {err && <p className="err">{err}</p>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
