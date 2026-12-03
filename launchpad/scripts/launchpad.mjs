// CerberusLaunchpad (Montra edition) on Elysium (chain 99901): deploy, status, signed launch.
//
//   node launchpad/scripts/launchpad.mjs deploy --rpc URL --keys DIR --vault 0x.. [--platform 0x..] [--platform-share-bps 5000] [--live]
//   node launchpad/scripts/launchpad.mjs status --rpc URL [--keys DIR | --launchpad 0x..]
//   node launchpad/scripts/launchpad.mjs launch --rpc URL --keys DIR --entropy-file FILE --leaf N --name .. --symbol ..
//                                               --metadata-uri URL [--logo URL] [--description ..] [--website URL] [--tier 0]
//                                               [--dev-buy 0.5] [--min-out 0] [--dev-to 0x.. | --dev-vault auto|0x<id>] [--fee-to 0x..]
//                                               [--launchpad 0x..] [--dry] [--live]
//
// deploy: CerberusLaunchpad(Montra factory, vault, platform, platform share) from DIR/owner.txt. A plain deployment: the
//         contract is no longer a Uniswap hook, so there is no salt to mine. Writes DIR/launchpad.json
//         (launchpad-fork.json on a local RPC).
// status: the coins launched through it.
// launch: signs the launch with the creator's XMSS key (leaf N of the identity grown from the 32 secret bytes in
//         --entropy-file, a 0600 file; --entropy 0x.. on the command line is for throwaway test identities only)
//         and sends it from DIR/owner.txt. --dev-vault auto sends the dev bag to the vault account of the same
//         secret, so whoever holds that file (and nobody else) can move it. The coin itself is created by Montra's factory; --dry only checks and prints.
// --rpc must be an Elysium endpoint or a local fork of it. Nothing is sent to the real chain without --live.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, fallback, formatEther, getAddress, http, parseEther, zeroAddress, zeroHash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ADDR, CHAIN_NAME, ELYSIUM_ID, NATIVE, elysium } from '../../site/src/lib/elysium.js';
import { loadIdentity, signDigest } from './pq-cli.mjs';
import * as wots from '../../site/src/lib/wots.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'contracts', 'out');
export const MONTRA_FACTORY = ADDR.montraFactory;

export const artifact = name => {
  const j = JSON.parse(fs.readFileSync(path.join(OUT, `${name}.sol`, `${name}.json`), 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object };
};

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, fallbackValue) => {
  const i = args.indexOf('--' + name);
  if (i < 0) return fallbackValue;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`);
  return v;
};
const flag = name => args.includes('--' + name);
const isLocal = url => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url);
const say = (...a) => console.log(...a);
const readJson = (file, fallbackValue) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallbackValue; } };

function loadKey(file) {
  const key = fs.readFileSync(file, 'utf8').match(/0x[0-9a-fA-F]{64}/)?.[0];
  if (!key) throw new Error(`${file} holds no private key`);
  return key;
}

async function setup({ sends }) {
  const rpc = opt('rpc');
  if (!rpc) throw new Error('--rpc is required');
  const urls = rpc.split(',').map(u => u.trim()).filter(Boolean);
  const localCount = urls.filter(isLocal).length;
  if (localCount && localCount !== urls.length) throw new Error('--rpc mixes local and remote endpoints; use one kind');
  const local = localCount === urls.length;
  if (sends && !local && !flag('live') && !flag('dry')) throw new Error(`This is the real ${CHAIN_NAME} chain. Add --live to send real transactions.`);
  const transport = urls.length > 1 ? fallback(urls.map(u => http(u))) : http(urls[0]);
  const pub = createPublicClient({ chain: elysium, transport, pollingInterval: local ? 100 : 2000 });
  const id = await pub.getChainId();
  if (id !== ELYSIUM_ID) throw new Error(`the RPC is chain ${id}, expected ${CHAIN_NAME} (${ELYSIUM_ID})`);
  const keys = opt('keys');
  const recFile = keys && path.join(keys, local ? 'launchpad-fork.json' : 'launchpad.json');
  const rec = recFile ? readJson(recFile, {}) : {};
  const launchpad = opt('launchpad') ?? rec.launchpad;
  // FORK REHEARSALS ONLY: --impersonate 0x.. sends from that address through the local node, no key loaded.
  const impersonate = opt('impersonate');
  if (impersonate && !local) throw new Error('--impersonate only works against a local fork');
  const wallet = () => {
    if (!keys) throw new Error('--keys DIR is required');
    return createWalletClient({ account: impersonate ? getAddress(impersonate) : privateKeyToAccount(loadKey(path.join(keys, 'owner.txt'))), chain: elysium, transport });
  };
  return { local, pub, keys, recFile, rec, launchpad: launchpad && getAddress(launchpad), wallet };
}

async function deploy() {
  const { pub, recFile, wallet, local } = await setup({ sends: true });
  const wal = wallet();
  const vaultOpt = opt('vault');
  if (!vaultOpt) throw new Error('--vault 0x.. is required');
  const vault = getAddress(vaultOpt);
  const platform = getAddress(opt('platform', (wal.account.address ?? wal.account)));
  const share = Number(opt('platform-share-bps', '5000'));
  if (!Number.isInteger(share) || share < 0 || share >= 10_000) throw new Error('--platform-share-bps must be 0..9999');
  for (const [name, a] of [['vault', vault], ['Montra factory', MONTRA_FACTORY]])
    if (!(await pub.getCode({ address: a }))) throw new Error(`no contract at the ${name} address ${a}`);
  const prior = readJson(recFile, null);
  if (prior?.launchpad && (await pub.getCode({ address: prior.launchpad })) && !flag('again'))
    throw new Error(`already deployed at ${prior.launchpad} (${recFile}). Add --again to deploy another one.`);
  const a = artifact('CerberusLaunchpad');
  say(`deploying CerberusLaunchpad from ${(wal.account.address ?? wal.account)}  factory ${MONTRA_FACTORY}  vault ${vault}  platform ${platform}  platform share ${share} bps`);
  if (flag('dry')) return say('dry run: nothing sent');
  const hash = await wal.deployContract({ abi: a.abi, bytecode: a.bytecode, args: [MONTRA_FACTORY, vault, platform, share] });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success' || !r.contractAddress) throw new Error(`deploy reverted: ${hash}`);
  const launchpad = getAddress(r.contractAddress);
  fs.writeFileSync(recFile, JSON.stringify({ launchpad, factory: MONTRA_FACTORY, vault, platform, platformShareBps: share, block: Number(r.blockNumber), tx: hash, chain: local ? 'fork' : CHAIN_NAME }, null, 2));
  say(`CerberusLaunchpad ${launchpad}  (block ${r.blockNumber}, ${r.gasUsed} gas)`);
  say(`saved ${recFile}`);
}

async function status() {
  const { pub, launchpad } = await setup({ sends: false });
  if (!launchpad) throw new Error('no launchpad address: pass --launchpad or --keys');
  const { abi } = artifact('CerberusLaunchpad');
  const read = (functionName, a = []) => pub.readContract({ address: launchpad, abi, functionName, args: a });
  const [factory, vault, platform, share, count] = await Promise.all([read('factory'), read('vault'), read('platform'), read('platformShareBps'), read('coinsCount')]);
  say(`CerberusLaunchpad ${launchpad}`);
  say(`  Montra factory ${factory}  vault ${vault}`);
  say(`  platform ${platform}  share of creator fees ${Number(share) / 100}%`);
  say(`  coins ${count}`);
  const coins = await read('coinsSlice', [0n, 200n]);
  for (const token of coins) {
    const c = await read('coins', [token]);
    say(`  ${token}  identity ${c[0].slice(0, 10)}…  leaf ${c[2]}  creator ${c[1]}  pool ${c[5].slice(0, 10)}…`);
  }
}

async function launch() {
  const { pub, launchpad, wallet } = await setup({ sends: true });
  if (!launchpad) throw new Error('no launchpad address: pass --launchpad or --keys');
  const wal = wallet();
  const { abi } = artifact('CerberusLaunchpad');
  const read = (functionName, a = []) => pub.readContract({ address: launchpad, abi, functionName, args: a });
  const entropyFile = opt('entropy-file');
  if (entropyFile && (fs.statSync(entropyFile).mode & 0o077) !== 0) throw new Error(`${entropyFile} must not be readable by others (chmod 600)`);
  const entropy = entropyFile ? fs.readFileSync(entropyFile, 'utf8').match(/0x[0-9a-fA-F]{64}/)?.[0] : opt('entropy');
  if (!/^0x[0-9a-fA-F]{64}$/.test(entropy ?? '')) throw new Error('--entropy-file FILE is required (32 secret bytes as 0x hex: the creator identity)');
  const leaf = Number(opt('leaf'));
  if (!Number.isInteger(leaf) || leaf < 0 || leaf > 1023) throw new Error('--leaf must be 0..1023');
  for (const n of ['name', 'symbol', 'metadata-uri']) if (!opt(n)) throw new Error(`--${n} is required`);
  const devVault = opt('dev-vault') === 'auto' ? wots.accountId(wots.masterFromEntropy(Buffer.from(entropy.slice(2), 'hex'))) : opt('dev-vault', zeroHash);
  const p = {
    name: opt('name'), symbol: opt('symbol'), metadataURI: opt('metadata-uri'),
    profile: { logo: opt('logo', ''), description: opt('description', ''), socials: { telegram: '', twitter: '', discord: '', website: opt('website', ''), extra: '' } },
    configId: BigInt(opt('tier', '0')), devBuy: parseEther(opt('dev-buy', '0')), minOut: parseEther(opt('min-out', '0')),
    devTo: getAddress(opt('dev-to', devVault === zeroHash ? (wal.account.address ?? wal.account) : zeroAddress)), devVault,
    feeTo: getAddress(opt('fee-to', (wal.account.address ?? wal.account))),
  };
  const value = p.devBuy + (await pub.readContract({ address: MONTRA_FACTORY, abi: [{ type: 'function', name: 'launchFee', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }], functionName: 'launchFee' }));
  if (!(await read('nativeQuote', [p.configId]))) throw new Error(`Montra tier ${p.configId} does not exist or is not quoted in ${NATIVE}`);
  const idn = loadIdentity(entropy);
  const sig0 = signDigest(idn, leaf, zeroHash); // only to read seed / root
  const identity = await read('identityOf', [sig0.seed, sig0.root]);
  if (await read('isLeafUsed', [identity, leaf])) throw new Error(`leaf ${leaf} of this identity is already used`);
  const digest = await read('launchDigest', [identity, leaf, (wal.account.address ?? wal.account), p]);
  const sig = signDigest(idn, leaf, digest);
  const token = await read('tokenAddress', [identity, leaf, p.configId]);
  say(`launching ${p.name} (${p.symbol}) on Montra tier ${p.configId}  identity ${identity}  leaf ${leaf}`);
  say(`  coin will be ${token}  value ${formatEther(value)} ${NATIVE}  dev bag -> ${devVault === zeroHash ? p.devTo : 'vault account ' + devVault}  creator fees -> ${p.feeTo}`);
  const { request } = await pub.simulateContract({ account: wal.account, address: launchpad, abi, functionName: 'launch', args: [p, sig], value });
  if (flag('dry')) return say('dry run: simulated, nothing sent');
  const hash = await wal.writeContract(request);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`launch reverted: ${hash}`);
  say(`launched ${token}  (block ${r.blockNumber}, ${r.gasUsed} gas)  tx ${hash}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const run = { deploy, status, launch }[cmd];
  if (!run) {
    console.error('usage: node launchpad/scripts/launchpad.mjs deploy|status|launch --rpc URL ...   (see the top of this file)');
    process.exit(1);
  }
  run().catch(e => {
    console.error(`ERROR: ${e.shortMessage ?? e.message}`);
    process.exit(1);
  });
}
