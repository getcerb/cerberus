# How Cerberus works

Cerberus is a toolkit for Elysium, where HYPE is the native gas asset. It combines a hash-signature vault, Montra trading, an XMSS launchpad and an ECDSA tripwire.

## The token and the toolkit

$CERB is a standard Montra token paired with HYPE. Its address is `0xC028810632Bb7756F7F8ebe74C58f33dCc5A2310`. The token itself does not use WOTS or XMSS to authorize transfers. The signature protection described here belongs to the vault and launchpad. Holding CERB does not automatically protect assets in an ordinary wallet.

## One-time authorization

The vault uses Winternitz one-time signatures (WOTS), with parameter w = 16 and keccak256. Authorization is checked through hash computations rather than an ECDSA signature. A withdrawal consumes the current key and commits to the next one. Key reuse breaks the intended security model: every authorization needs a fresh key.

The vault has no owner, upgrade mechanism or recovery administrator. Keeping the recovery phrase safe is essential; losing it means losing access. Hash-based authorization does not remove smart-contract, browser or operational risks.

Source: [CerberusVault.sol](../contracts/src/CerberusVault.sol).

## Trading from a vault account

CerberusSwap routes HYPE/token trades through the coin's Montra market and returns the output to the vault account in the same transaction. Funds interact with the external market during execution; the result is credited back to the vault. A CREATE2 box address binds the order to the hash-signature authorization. The swap charges 0.5% on the HYPE side, separate from the market's trading fee.

Montra's token contracts, hook, factory and underlying pool remain external dependencies. Vault authorization does not make these dependencies hash-signature protected.

Source: [CerberusSwap.sol](../contracts/src/CerberusSwap.sol).

## Signed coin creation

CerberusLaunchpad verifies an XMSS signature covering the launch fields, consumes the one-time key and calls Montra's factory. Montra supplies the token and market infrastructure. XMSS authenticates the launch instruction; it does not replace the token's ordinary transfer rules or protect creator-fee wallets. CERB's own launch must not be described as proof of an XMSS-authorized launch.

Sources: [CerberusLaunchpad.sol](../launchpad/contracts/src/CerberusLaunchpad.sol), [XMSS.sol](../launchpad/contracts/src/XMSS.sol).

## The tripwire

The tripwire watches a canary address derived from a hash, whose private key is not known. A valid signature from that address can trigger the alarm. For wallets that have armed the mechanism and approved tokens, anyone can then initiate the configured sweep into their vault accounts. This relies on approvals and execution; it is not automatic protection for every asset. An attacker can ignore the canary.

Source: [CerberusTripwire.sol](../contracts/src/CerberusTripwire.sol).

## Limits and current availability

The contracts are deployed; [addresses are listed here](../site/DEPLOYED-CONTRACTS.json). The relayer and keeper are not running. There is no external security audit. Hash signatures address a particular authorization risk, not every risk to funds. Review the [security review](REVIEW.md) and the source before relying on the system.
