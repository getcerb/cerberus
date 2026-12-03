import { B } from '../brand';
import { exAddr } from '../lib/elysium';
import { useEffect, useState } from 'react';
import { GITHUB_URL, LAUNCHPAD_ADDRESS, SWAP_ADDRESS, TOKEN_ADDRESS, TRIPWIRE_ADDRESS, VAULT_ADDRESS } from '../config';

const SECTIONS = [
  ['overview', 'Cerberus on Elysium'], ['hype', 'HYPE & the money flow'], ['vault', 'Your lockbox'], ['keys', 'One-time keys'],
  ['swap', 'Swap & withdraw'], ['launchpad', 'Launch a coin'], ['tripwire', 'Tripwire'],
  ['token', B.coin], ['contracts', 'Network & contracts'], ['limits', 'Limits & recovery'],
] as const;

export function Docs() {
  const [active, setActive] = useState<string>('overview');
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      const first = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (first) setActive(first.target.id.slice(2));
    }, { rootMargin: '-110px 0px -55% 0px' });
    SECTIONS.forEach(([id]) => { const el = document.getElementById(`d-${id}`); if (el) observer.observe(el); });
    return () => observer.disconnect();
  }, []);
  const go = (id: string) => {
    setActive(id);
    document.getElementById(`d-${id}`)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  };
  const contracts = [
    ['Vault', VAULT_ADDRESS], ['Swap', SWAP_ADDRESS], ['Tripwire', TRIPWIRE_ADDRESS],
    ['Launchpad', LAUNCHPAD_ADDRESS], [B.coin, TOKEN_ADDRESS],
  ];
  return (
    <div className="docs">
      <nav className="docs-nav" aria-label="Documentation">
        {SECTIONS.map(([id, label]) => <button key={id} className={`docs-link${active === id ? ' on' : ''}`} aria-current={active === id ? 'location' : undefined} onClick={() => go(id)}>{label}</button>)}
        {GITHUB_URL && <a className="docs-link" href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>}
      </nav>
      <article className="docs-body">
        <h1 className="display sec-h">Cerberus documentation</h1>
        <p className="sec-p">Hash-signature accounts for HYPE and Montra coins on Elysium.</p>

        <section id="d-overview">
          <h2>Cerberus on Elysium</h2>
          <p>Cerberus uses hash-based signatures to control funds and authorize token launches on Elysium. A lockbox holds HYPE and tokens; its 24-word phrase creates the one-time keys that authorize withdrawals and swaps.</p>
          <p>The toolkit has four parts: the lockbox, in-lockbox swaps through Montra, a signed launchpad and Tripwire. The chain uses HYPE for gas. The token, {B.coin}, is a separate standard Montra launch.</p>
          <p>A normal wallet signature reveals its public key to whoever receives it. Cerberus lockboxes use Winternitz hash signatures instead of ECDSA for authorization. This does not make every part of the chain or Montra post-quantum.</p>
          <a className="linkbtn" href="#vault">Open the lockbox page</a>
        </section>

        <section id="d-hype">
          <h2>HYPE and the money flow</h2>
          <p>Cerberus operates on Elysium in the Hyperliquid ecosystem. HYPE is the native asset for gas and the quote asset for these Montra markets. HYPE on HyperEVM must first be bridged to Elysium; a HyperEVM balance is not automatically an Elysium balance.</p>
          <ol>
            <li><b>Fund on Elysium.</b> Start with HYPE or supported tokens in a wallet on chain 99901.</li>
            <li><b>Deposit into a lockbox.</b> Funds are credited to your Cerberus lockbox ID. The phrase controls the one-time keys.</li>
            <li><b>Buy through Montra.</b> A signed order spends HYPE from the lockbox in the coin’s Montra market and credits the purchased tokens back to that lockbox.</li>
            <li><b>Sell or withdraw.</b> Selling returns HYPE to the lockbox. Withdrawing sends the chosen assets to your specified address on Elysium.</li>
          </ol>
          <p>The swap fee, Montra pool fee and any signed relayer tip are separate. A withdrawal does not bridge funds back to HyperEVM. Bridging is a separate operation with its own costs and confirmation time.</p>
        </section>

        <section id="d-vault">
          <h2>Your lockbox</h2>
          <ol>
            <li><b>Create a phrase.</b> The lockbox page generates 24 words in your browser. This is a Cerberus phrase, not your wallet seed. Keep a private offline copy.</li>
            <li><b>Deposit on Elysium.</b> Send HYPE or supported tokens from a connected wallet into the lockbox. The depositing wallet does not become its owner.</li>
            <li><b>Open it with your phrase.</b> Select the asset, amount and destination, then review the message before signing.</li>
            <li><b>Confirm the result.</b> A completed withdrawal spends the current one-time key and advances to the next key committed to by the signature.</li>
          </ol>
          <p>The vault has no owner, upgrade mechanism or vault fee. Network gas and relayer tips are separate. There is no password reset or administrator who can recover a lost phrase.</p>
        </section>

        <section id="d-keys">
          <h2>One-time keys</h2>
          <p>A lockbox uses Winternitz one-time signatures over keccak256, with w = 16. A message uses 64 hash chains plus 3 checksum chains: 67 in total. The signature commits to the next key, and a successful withdrawal burns the key it used.</p>
          <p><b>One key must sign only one message.</b> If an operation is pending, retry the same signed message through the page. Do not open another device and sign different instructions with the same key. Reusing a one-time key for different messages can compromise it.</p>
          <p>Your phrase is the secret. The lockbox ID and public key state can be public. Never enter a wallet seed into the lockbox phrase field.</p>
        </section>

        <section id="d-swap">
          <h2>Swap and withdraw</h2>
          <p>Buy and sell supported Montra coins against HYPE from inside your lockbox. The output returns to the lockbox rather than to the depositing wallet.</p>
          <p>Each order has a CREATE2 box address derived from the whole order hash. The amount, assets, minimum output, deadline, route and tip are bound to that order. Changing a term changes its address, so the original signature no longer matches.</p>
          <p>An order fills in full or reverts. After its deadline, the signed order can be submitted to return the funds to the lockbox. Expiry is not an automatic refund transaction; someone must submit it.</p>
          <table className="tbl docs-tbl"><tbody>
            <tr><td>Vault fee</td><td>None.</td></tr>
            <tr><td>Swap fee</td><td>0.5% of the HYPE side, fixed.</td></tr>
            <tr><td>Montra pool fee</td><td>Separate from the Cerberus fee; determined by the coin’s pool tier.</td></tr>
            <tr><td>Relayer tip</td><td>Included in the signed message and shown before signing.</td></tr>
          </tbody></table>
          <h3>Using a relayer</h3>
          <p>A relayer pays network gas and receives the tip specified in your signed message. It cannot change the amount, recipient or route. “Gasless” means you do not submit the network transaction yourself; it does not mean the operation is free.</p>
          <p>Messages can be submitted by another party subject to their signed submitter restrictions. If a swap is bound to an unavailable relayer, anyone can submit its return after the deadline.</p>
        </section>

        <section id="d-launchpad">
          <h2>Launch a coin</h2>
          <p>The launchpad verifies a post-quantum signature over every launch field before calling Montra’s factory. Creator keys use XMSS: 1,024 one-time keys under one Merkle root.</p>
          <ol>
            <li>Create or open your launch keys.</li>
            <li>Enter the coin’s name, ticker, description, public image and metadata URLs, and any social links.</li>
            <li>Choose the fee tier and any dev buy. The dev bag can go directly into your lockbox.</li>
            <li>Review every field, sign and submit the launch on Elysium.</li>
          </ol>
          <p>Supply is 1,000,000,000. Creator fees are split 50% to the creator and 50% to the platform. Creator fee payouts use the address selected for them; they are separate from the lockbox’s one-time-key control.</p>
          <p>The signature authenticates the launch fields. The resulting token, market and pool behavior belong to Montra. Its factory is upgradeable by its owner; a signed launch does not remove that dependency.</p>
          <a className="linkbtn" href="#launch">View the launchpad</a>
        </section>

        <section id="d-tripwire">
          <h2>Tripwire</h2>
          <p>Tripwire is an ECDSA alarm and bounty. Its canary public key is derived from a hash, so nobody holds the private key. A valid signature from that canary demonstrates a break of the signature assumption.</p>
          <p>To arm a wallet, register its destination lockbox and approve the tokens you want covered. Once the canary trips, anyone can submit a sweep of approved tokens into that registered lockbox.</p>
          <p>A running keeper can automate monitoring and sweep submissions. A sweep still needs a transaction, sufficient gas, valid approvals and transferable balances. Native HYPE cannot be pulled through a token approval; WHYPE can.</p>
          <p>Tripwire is not a guarantee. An attacker could ignore the canary, and a sweep may not complete before another transaction. Arming a previously unsigned wallet also requires signatures that reveal its public key.</p>
          <a className="linkbtn" href="#tripwire">View Tripwire</a>
        </section>

        <section id="d-token">
          <h2>{B.coin}</h2>
          <p>{B.coin} is a standard Montra launch on Elysium, paired with HYPE, with a supply of 1,000,000,000 and a 1% fee tier. The coin itself does not add an LP lock or make Montra’s contracts post-quantum.</p>
          <p>{TOKEN_ADDRESS ? 'The configured token address is listed below. Verify it before trading.' : 'The token has not launched in this site configuration. Its address will be published after launch.'}</p>
        </section>

        <section id="d-contracts">
          <h2>Network and contracts</h2>
          <table className="tbl docs-tbl"><tbody>
            <tr><td>Network</td><td>Elysium</td></tr><tr><td>Chain ID</td><td>99901</td></tr>
            <tr><td>Native gas asset</td><td>HYPE, bridged from HyperEVM</td></tr>
            <tr><td>RPC</td><td><code>https://rpc.montramarkets.xyz</code></td></tr>
          </tbody></table>
          <p>Addresses below come from this site’s configuration. A missing address means the feature is not configured here. Planned deployment addresses are not shown as live contracts.</p>
          <table className="tbl docs-tbl mono-cells"><tbody>{contracts.map(([name, address]) => <tr key={name}><td>{name}</td><td>{address ? (exAddr(address) ? <a href={exAddr(address)} target="_blank" rel="noreferrer">{address}</a> : <code>{address}</code>) : 'Not configured'}</td></tr>)}</tbody></table>
        </section>

        <section id="d-limits">
          <h2>Limits and recovery</h2>
          <ul>
            <li><b>No external audit.</b> Testing is not an independent security audit.</li>
            <li><b>Lost phrase.</b> Cerberus cannot recover or reset it. Losing the phrase can permanently lock the funds.</li>
            <li><b>One-time-key reuse.</b> Never sign different messages with the same key. Resolve pending operations before creating new ones.</li>
            <li><b>Third-party contracts.</b> Montra’s factory and markets have their own behavior and administrative controls.</li>
            <li><b>Token behavior.</b> Rebasing tokens and unusual transfer behavior can be incompatible. Do not assume every token is supported.</li>
            <li><b>Network availability.</b> RPC, relayer and keeper availability affect submission and display. A quote or pending message is not a completed transaction.</li>
            <li><b>Scope of protection.</b> Hash signatures do not prevent phrase theft, a compromised browser, malicious approvals or loss from trading.</li>
          </ul>
        </section>
      </article>
    </div>
  );
}
