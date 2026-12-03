# Self-review of the Solidity (2026-11-29)

This is the authors' own review, done the way an auditor would read the code. It is **not** an external audit and
does not replace one.

Scope: `launchpad/contracts/src/CerberusLaunchpad.sol` (rewritten for this port) and the diff of `CerberusVault`,
`CerberusSwap`, `CerberusTripwire` against the upstream contracts they were renamed from.

## Vault, Swap, Tripwire

The diff against upstream is names only: contract and interface names, the four domain strings
(`CerberusVault.execute.v1`, `CerberusSwap.order.v1`, `CerberusTripwire.claim.v1`, `CERBERUS/TRIPWIRE/CANARY/v1`),
`bunkerOf` -> `accountOf`, `BunkerNotOpen` -> `AccountNotOpen`, and comments. No logic changed. Consequences checked:

- New domain strings mean signatures made for the upstream deployment are not valid here, and the canary is a new
  address (`0x98D6fCcC31558a1d8B68aE097d56284fe1F50E66`, counter 2), recomputed off-chain in `launch/mainnet.mjs` and
  compared with the contract at deploy. It has no code and nonce 0 on Elysium.
- Elysium specifics that matter to unchanged code: (a) `gasleft()`-based send budgets behave normally;
  a Montra coin transfer measured 63k-88k gas against the vault's fixed 250k token budget (test
  `test_montraTransferFitsTheVaultSendBudget`); (b) `block.number` is the parent chain's block here, but these three
  contracts never read it; (c) the tripwire's "code at the canary" path needs EIP-7702, see below.

## Findings in CerberusLaunchpad

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | Medium | **Dev buy was not a signed number.** The signature covered `msg.value`, and the dev buy was computed as `msg.value - launchFee()`. If Montra changed its launch fee between signing and inclusion, the dev buy silently changed size. | **Fixed.** `devBuy` is a signed field; `msg.value` must equal `devBuy + launchFee()` or the call reverts with the key unburned. Test `test_launchFeeChange_revertsInsteadOfResizingTheDevBuy`. |
| 2 | Low | **The attestation could not be re-checked from logs alone**, although the contract comment said it could: the tier, the minimum and the profile were not logged. | **Fixed.** `Params(token, params)` logs every signed field. Test `test_digestCanBeRebuiltFromTheLogs`; the site's coin page verifies from these logs. |
| 3 | Low | **Native coin sent to the contract by mistake was stuck forever** (the contract must accept refunds from Montra, so it cannot reject transfers). | **Fixed.** `rescueStray()` (anyone may call) sends it to `platform`. A launch cannot pick it up: test `test_strayNativeCoin_goesToPlatform_notToALauncher`. |
| 4 | Low | **`launchBlock` used `block.number`**, which on Elysium is the parent chain's block, useless for finding the launch logs. | **Fixed earlier in the port**: reads ArbSys with a gas cap, falls back to `block.number` where ArbSys is absent. The real-chain branch is not exercised by a local fork. |
| 4b | Low | **A launch reverted when the creator's fee wallet was the platform wallet**: Montra's fee splitter rejects the same recipient twice (`InvalidRecipients()`). Found by the mainnet rehearsal, where both default to the deployer. | **Fixed.** That case names the wallet once, with no splitter. Test `test_feeWalletEqualToPlatform_isOneRecipient`. |
| 5 | Info | **Trust in Montra.** The factory is an upgradeable proxy with an owner; the token, hook, pool and fee splitter are Montra's. A malicious or broken upgrade can make launches fail or behave differently. The launchpad holds no funds between launches and guards re-entry, so the exposure is one launch's `msg.value`. | Accepted, documented in the contract and the site. |
| 6 | Info | **`nativeQuote` reads Montra's `getConfig` by ABI position.** If Montra changes that struct, the check fails closed (launches revert). | Accepted. |
| 7 | Info | **Montra records the launchpad as the coin's creator.** Any creator-only function on Montra's token or factory is unreachable (the launchpad has no function to call it). We did not review Montra's token for such functions. | Accepted, documented. |
| 8 | Info | **Fees are ECDSA-controlled.** The fee wallet can redirect its share on Montra's splitter with an ordinary signature. Nothing about fees is post-quantum. | By design after the move to Montra; stated in the contract, the docs and the launch form. |
| 9 | Info | **A wrong `devVault` id locks the dev bag** (the vault opens any id on first deposit). Same as depositing to a mistyped account. | Accepted; the site and `--dev-vault auto` derive it from the phrase. |

Not found: a way to launch without a valid signature, to reuse a one-time key, to replay a signature on another
launchpad or chain, to redirect a dev bag, or for one launcher to take another's funds.

## Test counts after the fixes

- contracts (unit, no fork): 47
- CerberusSwap on an Elysium fork: 35
- launchpad: 20 (15 on an Elysium fork + 5 XMSS)
- `launch/test/elysium-e2e.mjs`: 81 checks; `wots-e2e.mjs`: 24; `site-elysium-e2e.mjs` (headless browser): 32
