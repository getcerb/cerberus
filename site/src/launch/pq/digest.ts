// Mirrors CerberusLaunchpad.launchDigest. The launch flow also asks the contract (eth_call) and refuses to sign if
// the two disagree.
import { encodeAbiParameters, keccak256, toBytes, type Hex } from 'viem';

export const LAUNCH_TAG = keccak256(toBytes('CerberusLaunchpad.montra.launch.v1'));

export interface LaunchParams {
  name: string;
  symbol: string;
  metadataURI: string;
  profile: { logo: string; description: string; socials: { telegram: string; twitter: string; discord: string; website: string; extra: string } };
  /** Montra tier (fee level) */
  configId: bigint;
  /** native coin spent on the dev buy */
  devBuy: bigint;
  minOut: bigint;
  devTo: Hex;
  devVault: Hex;
  feeTo: Hex;
}

const S = { type: 'string' } as const;
export const PARAMS_ABI = {
  type: 'tuple',
  components: [
    { name: 'name', ...S },
    { name: 'symbol', ...S },
    { name: 'metadataURI', ...S },
    {
      name: 'profile',
      type: 'tuple',
      components: [
        { name: 'logo', ...S },
        { name: 'description', ...S },
        {
          name: 'socials',
          type: 'tuple',
          components: [{ name: 'telegram', ...S }, { name: 'twitter', ...S }, { name: 'discord', ...S }, { name: 'website', ...S }, { name: 'extra', ...S }],
        },
      ],
    },
    { name: 'configId', type: 'uint256' },
    { name: 'devBuy', type: 'uint256' },
    { name: 'minOut', type: 'uint256' },
    { name: 'devTo', type: 'address' },
    { name: 'devVault', type: 'bytes32' },
    { name: 'feeTo', type: 'address' },
  ],
} as const;

export function launchDigest(a: { chainId: number; launchpad: Hex; identity: Hex; leaf: number; creator: Hex; p: LaunchParams }): Hex {
  const paramsHash = keccak256(encodeAbiParameters([PARAMS_ABI], [a.p]));
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint32' }, { type: 'address' }, { type: 'bytes32' }],
      [LAUNCH_TAG, BigInt(a.chainId), a.launchpad, a.identity, a.leaf, a.creator, paramsHash],
    ),
  );
}
