import { B } from '../brand';
import { montraTokenUrl } from '../lib/elysium';
import { useEffect, useState } from 'react';
import { keccak256, toBytes, type Hex } from 'viem';
import { GITHUB_URL, TOKEN_ADDRESS, X_URL } from '../config';
import { parseAddressList } from '../lib/exposure';
import { short } from '../lib/format';
import * as wots from '../lib/wots.js';
import { useWallet } from '../wallet';
import { MAX_ADDR, ScanResults } from './Scan';
import { CopyBtn } from './ui';

export function Home({ list, onScan }: { list: string[]; onScan: (l: string[]) => void }) {
  return (
    <>
      <section className={`hx${list.length ? ' hx-results' : ''}`} id="scan">
        <div className="hx-img" aria-hidden="true" />
        <div className="wrap hx-in">
          <div className="hx-kicker">Wallet tools on Elysium</div>
          <h1 className="hx-h">Check a wallet.</h1>
          <p className="hx-p">
            See whether an address has exposed its public key. Scanning is read-only and needs no wallet connection.{' '}
            <a href="#docs">About key exposure</a>
          </p>
          <ScanBar onScan={onScan} current={list} />
        </div>
      </section>
      {list.length > 0 && (
        <div className="wrap hx-res">
          <ScanResults list={list} />
        </div>
      )}
      <Tools />
      <Coin />
      <Faq />
    </>
  );
}

// ------------------------------------------------------------------ scan bar
function ScanBar({ onScan, current }: { onScan: (l: string[]) => void; current: string[] }) {
  const w = useWallet();
  const [text, setText] = useState(current.join(', '));
  useEffect(() => setText(current.join(', ')), [current.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (t = text) => {
    const l = parseAddressList(t).slice(0, MAX_ADDR);
    if (l.length) onScan(l);
  };
  return (
    <div className="scanbar">
      <form className="scanbar-row" onSubmit={e => { e.preventDefault(); go(); }}>
        <input
          className="scan-input"
          value={text}
          onChange={e => setText(e.target.value)}
          placeholder="Paste a wallet address: 0x…"
          spellCheck={false}
          autoComplete="off"
          aria-label="Addresses to scan"
        />
        <button className="btn primary scan-go" type="submit">Scan</button>
      </form>
      <div className="scan-try">
        {w.address && (
          <button className="linkish" onClick={() => { setText(w.address!); go(w.address!); }}>my wallet</button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ tools
function Tools() {
  return (
    <section className="wrap blk tools2" aria-label="Tools">
      <div className="blk-head"><h2 className="h2">Use Cerberus</h2><p className="lede">Hash-signature accounts and trading on Elysium.</p></div>
      <a className="tl" href="#vault"><span className="tl-w">{B.Account}</span><span className="tl-d">Hold HYPE and tokens behind one-time keys. Buy, sell and withdraw from the same account.</span><span className="tl-action">Open {B.account}</span></a>
      <a className="tl" href="#launch"><span className="tl-w">Launchpad</span><span className="tl-d">Launch a Montra coin with a hash-based signature over every launch field.</span><span className="tl-action">View launchpad</span></a>
      <a className="tl" href="#tripwire"><span className="tl-w">Tripwire</span><span className="tl-d">Arm approved tokens for a sweep into your {B.account} if the ECDSA canary trips.</span><span className="tl-action">View tripwire</span></a>
      <a className="tl" href="#move"><span className="tl-w">Move funds</span><span className="tl-d">Transfer assets to a fresh address that has never signed.</span><span className="tl-action">Open transfers</span></a>
    </section>
  );
}

export function WotsBars() {
  const [d, setD] = useState<Hex>(() => keccak256(toBytes('Cerberus on Elysium')));
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => {
      if (!document.hidden) setD(keccak256(globalThis.crypto.getRandomValues(new Uint8Array(32))));
    }, 2800);
    return () => clearInterval(t);
  }, []);
  const digits = wots.digitsOf(d);
  return (
    <div className="tool-demo wots" aria-label="A Winternitz signature, one bar per hash chain">
      <div className="demo-head"><span className="dim">one withdrawal signature</span><span className="mono">67 hash chains</span></div>
      <div className="wots-bars">
        {digits.map((v, i) => (
          <span key={i} className={i >= 64 ? 'ck' : ''} style={{ transform: `scaleY(${(v + 1) / 16})` }} />
        ))}
      </div>
      <div className="demo-foot">
        Each bar is how far one chain is hashed for this message. The 3 highlighted checksum chains stop anyone from
        hashing further to forge another one. <span className="mono dim">digest {short(d, 6)}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ coin
function Coin() {
  const t = TOKEN_ADDRESS;
  return (
    <section className="coin2" id="coin">
      <div className="wrap coin2-in">
        <img className="coin2-art" src="/mark.svg" alt="" width="88" height="88" />
        <div className="coin2-top">
          <h2 className="coin2-h">{B.coin}</h2>
          <div className="coin2-tags">
            <span>Montra launch</span><span>paired with HYPE</span><span>1B supply</span>
          </div>
        </div>
        {t ? (
          <>
            <div className="ca">
              <span className="ca-k">CA</span>
              <code className="ca-v">{t}</code>
              <CopyBtn text={t} />
            </div>
            <div className="row-gap">
              <a className="btn primary" href={montraTokenUrl(t)} target="_blank" rel="noreferrer">Trade on Montra</a>
              <a className="btn" href="#vault">Buy inside the vault</a>
              {X_URL && <a className="btn" href={X_URL} target="_blank" rel="noreferrer">X</a>}
              {GITHUB_URL && <a className="btn" href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>}
            </div>
          </>
        ) : (
          <p className="lede">Not launched yet. It launches on Montra (Elysium), paired with HYPE. The contract address appears here at launch.</p>
        )}
        <p className="fine">
          The coin is a standard Montra launch: the token contract, its Uniswap v4 pool, the liquidity and the trading-fee
          rules are Montra's, not ours, and we have not audited them. What is ours is the vault, the swap and the
          tripwire around it. The fee tier is 1%. Montra’s factory is owner-upgradeable; the coin itself does not add an LP lock.
        </p>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ questions
const QA: [string, string][] = [
  ['Why does a transaction expose my key?', 'The network checks who signed by rebuilding the public key from the signature. Once you have signed anything, anyone can do the same.'],
  ['What does exposed mean?', 'A signature lets someone recover the public key. That matters if ECDSA is broken; exposure alone does not mean funds have been stolen.'],
  ['Can I keep my seed phrase?', 'Yes. A new account index from the same seed is a new key pair. What matters is that the new address never signs.'],
  ['Do logins and permits count?', `Yes. Sign-in messages, permits, gasless swaps and NFT listings are signatures too. A ${B.account} uses hash-based signatures instead.`],
];

function Faq() {
  return (
    <section className="wrap blk faq2">
      <div className="blk-head"><h2 className="h2">Key exposure, explained</h2></div>
      <div className="qa2">
        {QA.map(([q, a]) => (
          <div key={q} className="qa2-i">
            <h4>{q}</h4>
            <p>{a}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
