# Cerberus branding handoff — 2026-12-03

Worktree: `/home/codex-dev/workspaces/cerberus-site-20261203`, branch `brand`.

## Delivered

- Original vector hound mark and outlined wordmark; coin image, favicon set and 1200×630 share image.
- Five NEW logo/banner pairs in `brand-explorations/`, with a local comparison page and exact generation prompts. The owner selected Triad (01). Its mint/navy palette, exact outlined wordmark, vector emblem and angular heading style are now applied throughout the site.
- Compact UI across the site, after the owner's visual audit request: no giant slogan, mobile hero artwork, price ticker or promotional stats strip; quiet interface typography, short tool descriptions and modest spacing.
- Documentation rewritten for Elysium/HYPE/Montra: fund flow, lockboxes, WOTS key rotation, XMSS launches, CREATE2 order binding, fees, relay restrictions and Tripwire limitations.
- Legacy October 7 / researcher story, old post links and bunker-mode copy removed from public-facing content. The ETH wallet leaderboard and sample-address shortcuts were removed from the home page. Underlying multi-network scan/transfer functionality remains unchanged; network labels in functional results remain truthful.
- Domain configured as `https://getcerb.xyz` in `src/brand.js`. Local `.env.production` has `VITE_SITE_URL=https://getcerb.xyz` (ignored by git); set this public variable in the deployment environment as well.
- Montra metadata points to `https://getcerb.xyz/cerb-coin.png` and the website. Assets are NOT yet publicly hosted by this work.
- HYPE mark from Montra used for the Elysium WHYPE scanner row. Elysium avatar sourced from a documented mirror; primary-site verification was blocked by HTTP 429. See BRAND-ASSETS.md.

## Verification

- Final `npm run build`: PASS; existing >500kB chunk warning remains.
- Final `npm test`: 15/15 PASS.
- Browser fork flow: 32/32 PASS, covering swaps, expired-order returns, key handling, walletless send/buy, launch, dev bag delivery and coin signature verification. No uncaught page errors; 390px swap UI has no horizontal overflow.
- The original fork harness used relay port 8795, already occupied by BUNKER. Its run was stopped without changing BUNKER. A temporary verification-only copy used 18794/18795/15195 and the same test logic; it passed and was removed. No tracked launch script was modified.
- The contracts were compiled with `forge build --skip test` to supply local-fork artifacts; the checkout lacks forge-std, so this is not a fresh Solidity unit-suite run. No Solidity source was changed.
- Desktop 1440px and phone 390px screenshots captured for ten routes, all with 0px document horizontal overflow. Docs and homepage visually reviewed after the final copy changes; connected swap and coin UI also inspected from the local fork.
- Latest screenshots: `/home/codex-dev/workspaces/cerberus-brand-tools/triad-screenshots`; fork screenshots and exact test log alongside them.
- `npm ci` reported pre-existing dependency vulnerabilities (site: 6; repository root: 34). Dependency upgrades were not bundled into branding work.

## Remaining

Triad is selected and applied. Its production vector mark/wordmark, favicon set, coin image, original wide banner and 1200×630 OG composition are ready. Other concepts remain archived; no further identity selection is pending.

Deployment owner merges `brand`, supplies final contract config/social links, sets VITE_SITE_URL and hosts assets. No production deployments, DNS changes, keys, signatures or mainnet transactions were performed here. No edits outside `site/` are included.

Private preview: Vite on VPS loopback 5197; Mac SSH tunnel http://127.0.0.1:5198. This is not a public launch.

Triad follow-up verification: production build and 15/15 site tests passed. Ten routes captured at desktop 1440px and phone 390px, all with zero horizontal overflow. The prior 32/32 fork results cover unchanged trading logic; the Triad follow-up changes only artwork, type, palette and header branding.
