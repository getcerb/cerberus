# Cerberus identity

The owner selected **Triad (01)** on 2026-12-03. The angular three-hound mark and exact outlined banner lettering are applied across the site. The interface uses Chakra Petch for headings and IBM Plex Sans for readable body text, with IBM Plex Mono for hashes and numeric data.

Palette: deep navy `#061b20`, mint `#a5f5df`, light text `#e4fff7`, secondary text `#b1d0c8`, muted text `#92b5ac`, fields `#09262d`, borders `#23434a` / `#385b61`.

## Files in public/

| File | Purpose |
| --- | --- |
| mark.svg | Transparent vector Triad emblem, traced from approved option 01 |
| wordmark.svg | Exact angular lettering traced from the approved Triad banner; no font dependency |
| hero-cerberus.svg | Same emblem for the compact desktop scan introduction |
| cerberus-art.png | Approved Triad square artwork, retained as source |
| favicon.svg | Triad emblem on navy |
| favicon-32.png, favicon-48.png, favicon.ico | Browser icons |
| apple-touch-icon.png | 180 × 180 icon |
| cerb-coin.png | 1024 × 1024 Montra coin image |
| og.png | 1200 × 630 share banner |
| cerb-metadata.json | Coin metadata targeting https://getcerb.xyz; hosting awaits deployment |
| banner.png | Approved 2172 × 724 Triad wide banner, original PNG |
| MARCELLUS-LICENSE.txt | Retained license for the superseded first concept |
| tokens/whype.svg | HYPE artwork served by Montra, used for WHYPE in scanner results |
| chains/elysium.svg | Embedded 128px Elysium avatar, replacing the invented E-in-circle placeholder |

## Third-party art provenance

HYPE/WHYPE artwork: https://montra.exchange/HYPE.svg (downloaded 2026-12-03). WHYPE uses the HYPE mark, not an invented separate wrapped-token logo.

Elysium avatar: https://raw.githubusercontent.com/gloamtrade/gloam/main/app/public/brand/chains/elysium.png. The mirror identifies it as Elysium's official avatar in https://github.com/gloamtrade/gloam/blob/main/DEPLOY-ELYSIUM.md. The official Elysium site returned HTTP 429 during this session, so the asset's current match to the official site was not independently confirmed. This is a mirrored raster in an SVG wrapper, not a newly drawn Elysium logo.

## Regeneration and domain handoff

From the repository root:

```sh
node site/scripts/render-brand.mjs
```

On this VPS, Chromium uses the existing user-local browser libraries:

```sh
export LD_LIBRARY_PATH=/home/codex-dev/.local/solblox-render-libs/usr/lib/x86_64-linux-gnu
node site/scripts/render-brand.mjs
```

The owner purchased `getcerb.xyz`. `B.site` and the local production build environment use `https://getcerb.xyz`; the render script creates absolute image and website URLs. These files are prepared but not hosted by this branding task. Confirm both public URLs respond before submitting them to Montra.

Publish the built assets at the final domain before launching the coin. Montra needs the public HTTPS `/cerb-coin.png` image and `/cerb-metadata.json`. Add approved X and GitHub URLs in brand.js when supplied. No social account or token address was invented. Five logo/banner pairs remain in `brand-explorations/`. Triad (01) is selected and applied; the others are archived alternatives.

## Art generation

The approved Triad logo and banner were created with the built-in imagegen tool. Their exact prompts are recorded under `01-triad` in `brand-explorations/PROMPTS.md`. The logo and wordmark were faithfully vector-traced on the VPS. PNG favicons, the 1024px coin image and 1200×630 OG image are rendered from those vectors by the render script. The wide banner preserves the approved original image.
