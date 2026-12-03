# Cerberus

A hash-signature vault for Elysium (chain 99901, native HYPE), with a swap that never leaves the vault, an ECDSA
tripwire, and a launchpad for coins signed with a post-quantum key. The coin is **$CERB**, a Montra launch.

**Website:** [getcerb.xyz](https://getcerb.xyz), live with HTTPS and the approved Triad identity.

Vault, Swap, Tripwire and Launchpad are deployed on Elysium, and the live website uses their verified addresses. See [`site/DEPLOYED-CONTRACTS.json`](site/DEPLOYED-CONTRACTS.json) for contract addresses. $CERB is live at `0xC028810632Bb7756F7F8ebe74C58f33dCc5A2310`. The relayer and keeper services are not running yet. There is no external security audit. See [`docs/REVIEW.md`](docs/REVIEW.md) for the existing self-review.

Built for Elysium (chain 99901), with native HYPE and Montra launches. The frontend lives in `site/` and uses Vite, React and TypeScript.

### Run the website

```sh
cd site
npm ci
npm run dev
```

Build with `npm run build` and run the frontend tests with `npm test` from `site/`.

The project derives from the MIT-licensed [BunkerERC/bunker](https://github.com/BunkerERC/bunker). Original licensing is preserved in `LICENSE`.

## Learn the technology

Start with [How Cerberus works](docs/TECHNOLOGY.md): one-time signatures, the vault, Montra swaps, signed launches and the limits of protection. $CERB is a standard Montra token; holding it does not turn a wallet into a hash-signature vault.

## What is here

| Piece | What it does | Where |
|---|---|---|
| **CerberusVault** | Holds HYPE and ERC-20s for accounts controlled by Winternitz one-time signatures (WOTS, w = 16, keccak256). Every withdrawal burns its key and rotates to the next. No owner, no admin, no upgrade, no fee. | `contracts/src/CerberusVault.sol` |
| **CerberusSwap** | Buys and sells a Montra coin against HYPE for a vault account: vault -> the coin's Uniswap v4 pool behind Montra's hook -> the same account, in one transaction. The order is tied to the hash signature through a CREATE2 box address. 0.5% of the HYPE side. | `contracts/src/CerberusSwap.sol` |
| **CerberusTripwire** | A bounty for a signature from a key nobody holds (derived from a hash). When that canary signs, armed wallets' approved tokens can be swept into their vault accounts by anyone. | `contracts/src/CerberusTripwire.sol` |
| **CerberusLaunchpad** | Checks an XMSS signature over every field of a coin, burns that one-time key, then launches the coin through Montra's factory. The coin, pool, liquidity and fees are Montra's. | `launchpad/contracts/src/CerberusLaunchpad.sol` |
| **Site** | Key-exposure scan, move to a fresh address, vault, swap, tripwire, launch pages. Vite + React. | `site/` |
| **Scripts** | Deploy / status / gasless relayer (`launch/swap.mjs`), tripwire keeper (`launch/tripwire.mjs`), launchpad (`launchpad/scripts/launchpad.mjs`), the mainnet package (`launch/mainnet.mjs`), systemd units (`ops/`). | |

Chain addresses the code depends on are in one file, `site/src/lib/elysium.js`, each read back from the chain. The
product name is in one file, `site/src/brand.js`.

## What it does not protect against

- Montra's contracts (token, hook, upgradeable factory, fee splitter) are third-party and unaudited by us. Swaps and
  launches depend on them.
- Creator fees of launched coins are controlled by an ordinary wallet, not by a post-quantum key.
- Losing the 24-word phrase loses the funds. There is no recovery and no admin.
- The tripwire is an alarm and a bounty, not a guarantee: an attacker can ignore the canary.
- No public break of ECDSA exists. This is a precaution.

## Tests

Needs Foundry, Node 24, and for the browser test Playwright's Chromium.

```sh
npm install && (cd site && npm install)
npm run test:contracts      # 47 unit tests
npm run test:swap-fork      # 35 tests against real Montra pools on a fork of Elysium
npm run test:launchpad      # 20 tests (15 on a fork, 5 XMSS)
npm run test:e2e            # 81 checks: the real scripts end to end on a fork
npm run test:wots           # 24 checks: the site's signer against the vault
npm run test:browser        # 32 checks: the real site in headless Chromium on a fork
npm run rehearse            # the mainnet runbook on a fork with the real wallet addresses
```

Every fork is a local process; nothing in the tests can send to the real chain.

## License

MIT, see [LICENSE](LICENSE).
