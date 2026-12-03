// THE ONE PLACE THE PRODUCT'S NAME LIVES.
//
// "Cerberus" / "$CERB" is the approved name (owner, 2026-12-03). To change names, edit this file (and the art listed in
// site/BRAND-ASSETS.md). The site's copy and the node scripts read every name from here.
//
// Not covered by this file, on purpose:
//   - Solidity contract names and domain tags (CerberusVault, CerberusSwap, "CerberusVault.execute.v1", ...). They are
//     code identifiers baked into bytecode and signatures; rename them before the first deployment if wanted.
//   - "bunker mode": the name of the practice from the public post the docs link to, not a product name.
export const B = Object.freeze({
  /** Product name. */
  name: 'Cerberus',
  upper: 'CERBERUS',
  /** The coin (launched on Montra, fixed 1,000,000,000 supply). */
  ticker: 'CERB',
  coin: '$CERB',
  /** What one hash-signature account inside the vault contract is called in the copy. */
  account: 'lockbox',
  accounts: 'lockboxes',
  Account: 'Lockbox',
  /** Public links. null = not set up under this name yet; the site hides the link. */
  site: 'https://getcerb.xyz',
  xUrl: 'https://x.com/getcerber',
  xHandle: '@getcerber',
  github: 'https://github.com/getcerb',
});
