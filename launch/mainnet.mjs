// CERBERUS ON ELYSIUM: keys, preflight, deployment. The runbook is docs/MAINNET.md.
//
//   node launch/mainnet.mjs keys                         make the wallets (once); prints public addresses only
//   node launch/mainnet.mjs addresses                    print the public addresses again
//   node launch/mainnet.mjs preflight [--platform 0x..] [--bounty 0] [--fund-deployer 0.05]
//   node launch/mainnet.mjs deploy    [--go]             without --go: prints the plan and stops
//   node launch/mainnet.mjs status
//   node launch/mainnet.mjs env                          the site's .env.production lines for what is deployed
//
// Secrets live in ~/.config/cerberus (CERBERUS_HOME overrides), mode 0700, files 0600, never printed, never in the
// repository:  owner.txt (deployer)  keeper.key  relayer.key  relay-secret  creator.entropy
//
// preflight sends NOTHING and loads NO private key. It (1) reads the live chain: dependencies, nonces, balances, the
// addresses the contracts will get, gas; (2) starts a throwaway local fork of the live chain's latest block, gives
// the deployer address the planned funding THERE, and runs every deployment step from that address through the
// fork's impersonation, with all post-deploy checks. (The public RPC does not serve state overrides, so steps that
// depend on an earlier step cannot be simulated on it directly; the fork is the same state.) It writes
// preflight.json, which `deploy --go` insists on: same deployer nonce, same addresses, less than two hours old.
//
// deploy sends four transactions from the deployer and checks each one before the next. It refuses without --go.
// It is safe to run again after an interruption: finished steps are read from deployment.json and skipped.
//
// --rpc URL points any command at another endpoint; a local one (a fork) is a REHEARSAL: records go to *-fork.json
// and `deploy --impersonate` sends from the real addresses without loading a key.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  concat, createPublicClient, createWalletClient, encodeDeployData, formatEther, formatGwei, getAddress, getContractAddress, http, keccak256,
  parseAbi, parseEther, toBytes, toHex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount, publicKeyToAddress } from 'viem/accounts';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ADDR, CHAIN_NAME, ELYSIUM_ID, ELYSIUM_RPC, NATIVE, elysium } from '../site/src/lib/elysium.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.CERBERUS_HOME ?? path.join(os.homedir(), '.config', 'cerberus');
const SIM_PORT = 8796;

/** What gets deployed. Changing a number here changes the deployment. */
export const PLAN = Object.freeze({
  swapFeeBps: 50n, // 0.5% of the HYPE side of every swap inside the vault, fixed forever in CerberusSwap
  platformShareBps: 5000, // 50% of creator fees of coins launched through the launchpad, fixed forever in it
  gasLimitMargin: 120n, // percent of the estimate
  feeCapMultiple: 2n, // maxFeePerGas = base fee x this
});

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
const say = (...a) => console.log(...a);
const isLocal = url => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url);
const readJson = (file, fallbackValue) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallbackValue; } };
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n', { mode: 0o600 });
const art = (dir, n) => {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'out', `${n}.sol`, `${n}.json`), 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object };
};
const h = wei => `${formatEther(wei)} ${NATIVE}`;

// ------------------------------------------------------------------ keys

const SECRETS = { deployer: 'owner.txt', keeper: 'keeper.key', relayer: 'relayer.key' };

function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(HOME);
  if (!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o077) !== 0 || st.uid !== process.getuid())
    throw new Error(`${HOME} must be a real directory owned by you with mode 0700`);
}

function keys() {
  ensureHome();
  const made = [];
  const create = (file, content) => {
    const p = path.join(HOME, file);
    if (fs.existsSync(p)) return;
    fs.writeFileSync(p, content + '\n', { mode: 0o600, flag: 'wx' });
    made.push(file);
  };
  for (const file of Object.values(SECRETS)) create(file, generatePrivateKey());
  create('relay-secret', randomBytes(32).toString('hex'));
  create('creator.entropy', toHex(randomBytes(32)));
  for (const f of fs.readdirSync(HOME)) if ((fs.statSync(path.join(HOME, f)).mode & 0o077) !== 0 && !f.endsWith('.json')) throw new Error(`${path.join(HOME, f)} is readable by others`);
  const out = {};
  for (const [name, file] of Object.entries(SECRETS)) out[name] = privateKeyToAccount(fs.readFileSync(path.join(HOME, file), 'utf8').trim()).address;
  writeJson(path.join(HOME, 'addresses.json'), out);
  say(made.length ? `created in ${HOME}: ${made.join(', ')}` : `nothing created: ${HOME} already has every file`);
  say('BACK UP that folder offline. creator.entropy is the only key to the coin\'s creator identity and to its dev bag.');
  printAddresses(out);
}

function addresses() {
  const a = readJson(path.join(HOME, 'addresses.json'), null);
  if (!a) throw new Error(`no ${path.join(HOME, 'addresses.json')}: run "keys" first`);
  return { deployer: getAddress(a.deployer), keeper: getAddress(a.keeper), relayer: getAddress(a.relayer) };
}
const printAddresses = a => { say(`  deployer ${a.deployer}`); say(`  keeper   ${a.keeper}`); say(`  relayer  ${a.relayer}`); };

// ------------------------------------------------------------------ chain

function connect(rpc = opt('rpc', ELYSIUM_RPC)) {
  const local = isLocal(rpc);
  const pub = createPublicClient({ chain: elysium, transport: http(rpc, { timeout: 30_000 }), pollingInterval: local ? 100 : 1500 });
  return { rpc, local, pub };
}
async function onElysium(pub) {
  const id = await pub.getChainId();
  if (id !== ELYSIUM_ID) throw new Error(`the RPC is chain ${id}, expected ${CHAIN_NAME} (${ELYSIUM_ID})`);
}
const rec = (local, name) => path.join(HOME, local ? `${name}-fork.json` : `${name}.json`);

/** The tripwire's canary, computed here independently of the contract: first on-curve keccak(seed ‖ counter), even y. */
export function canaryOf(seed = 'CERBERUS/TRIPWIRE/CANARY/v1') {
  const P = secp256k1.CURVE.Fp.ORDER;
  for (let counter = 0n; ; counter++) {
    const x = BigInt(keccak256(concat([toBytes(seed), toBytes(counter, { size: 32 })])));
    if (x >= P) continue;
    try {
      const point = secp256k1.ProjectivePoint.fromHex('02' + x.toString(16).padStart(64, '0'));
      return { address: publicKeyToAddress(toHex(point.toRawBytes(false))), counter };
    } catch { /* not on the curve */ }
  }
}

const DEP_ABI = parseAbi([
  'function poolManager() view returns (address)',
  'function V4_POSITION_MANAGER() view returns (address)',
  'function launchEnabled() view returns (bool)',
  'function launchFee() view returns (uint256)',
  'function getModuleSet(uint256) view returns (address hook, address tokenMaster, address splitterMaster, bool exists)',
]);

/** Read-only look at everything the deployment leans on. Throws on anything that is not as verified on 2026-11-29. */
async function checkDependencies(pub) {
  await onElysium(pub);
  const out = {};
  for (const [name, a] of Object.entries(ADDR)) {
    const code = await pub.getCode({ address: a });
    if (!code || code === '0x') throw new Error(`no contract at ${name} ${a}`);
    out[name] = { address: a, codeHash: keccak256(code) };
  }
  const read = (address, functionName, a = []) => pub.readContract({ address, abi: DEP_ABI, functionName, args: a });
  const same = (x, y) => x.toLowerCase() === y.toLowerCase();
  if (!same(await read(ADDR.universalRouter, 'poolManager'), ADDR.poolManager)) throw new Error('the Universal Router is not on this PoolManager');
  if (!same(await read(ADDR.universalRouter, 'V4_POSITION_MANAGER'), ADDR.positionManager)) throw new Error('the Universal Router names another PositionManager');
  if (!same(await read(ADDR.v4Quoter, 'poolManager'), ADDR.poolManager)) throw new Error('the quoter is not on this PoolManager');
  if (!same(await read(ADDR.montraFactory, 'poolManager'), ADDR.poolManager)) throw new Error('Montra\'s factory is not on this PoolManager');
  const mods = await read(ADDR.montraFactory, 'getModuleSet', [0n]);
  if (!same(mods[0], ADDR.montraHook)) throw new Error(`Montra's hook changed: ${mods[0]}`);
  out.montra = { launchEnabled: await read(ADDR.montraFactory, 'launchEnabled'), launchFee: (await read(ADDR.montraFactory, 'launchFee')).toString() };
  if (!out.montra.launchEnabled) throw new Error('Montra launches are paused');
  return out;
}

// ------------------------------------------------------------------ the four steps (shared by the simulation and the real run)

function steps({ platform, bounty }) {
  const vaultArt = art('contracts', 'CerberusVault'), swapArt = art('contracts', 'CerberusSwap'), twArt = art('contracts', 'CerberusTripwire'), lpArt = art('launchpad/contracts', 'CerberusLaunchpad');
  const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  return [
    {
      name: 'vault', contract: 'CerberusVault', art: vaultArt, args: () => [], value: 0n,
      async check(pub, at) {
        const r = fn => pub.readContract({ address: at, abi: vaultArt.abi, functionName: fn });
        if ((await r('TAG')) !== keccak256(toBytes('CerberusVault.execute.v1')) || (await r('CHAINS')) !== 67n) throw new Error('vault: wrong domain tag or chain count');
      },
    },
    {
      name: 'swap', contract: 'CerberusSwap', art: swapArt, args: d => [d.vault, ADDR.universalRouter, platform, PLAN.swapFeeBps], value: 0n,
      async check(pub, at, d) {
        const r = fn => pub.readContract({ address: at, abi: swapArt.abi, functionName: fn });
        if (!eq(await r('VAULT'), d.vault) || !eq(await r('ROUTER'), ADDR.universalRouter) || (await r('FEE_BPS')) !== PLAN.swapFeeBps || !eq(await r('platform'), platform)) throw new Error('swap: wrong wiring');
        const box = await pub.getCode({ address: await r('BOX') });
        if (!box || box === '0x') throw new Error('swap: no box code');
      },
    },
    {
      name: 'tripwire', contract: 'CerberusTripwire', art: twArt, args: d => [d.vault], value: bounty,
      async check(pub, at, d) {
        const r = fn => pub.readContract({ address: at, abi: twArt.abi, functionName: fn });
        const canary = canaryOf();
        if (!eq(await r('vault'), d.vault) || !eq(await r('canary'), canary.address) || (await r('canaryCounter')) !== canary.counter) throw new Error('tripwire: wrong vault or canary');
        if (await r('isTripped')) throw new Error('tripwire: already tripped');
        if ((await pub.getBalance({ address: at })) !== bounty) throw new Error('tripwire: bounty is not what was sent');
      },
    },
    {
      name: 'launchpad', contract: 'CerberusLaunchpad', art: lpArt, args: d => [ADDR.montraFactory, d.vault, platform, PLAN.platformShareBps], value: 0n,
      async check(pub, at, d) {
        const r = (fn, a = []) => pub.readContract({ address: at, abi: lpArt.abi, functionName: fn, args: a });
        if (!eq(await r('factory'), ADDR.montraFactory) || !eq(await r('vault'), d.vault) || !eq(await r('platform'), platform) || Number(await r('platformShareBps')) !== PLAN.platformShareBps) throw new Error('launchpad: wrong wiring');
        if (!(await r('nativeQuote', [0n]))) throw new Error('launchpad: Montra tier 0 is not read as a native-HYPE tier');
      },
    },
  ];
}

/** Runs every step not yet in `done` from `wal`. `expect` (name -> address), when given, must be hit exactly. */
async function runSteps({ pub, wal, deployer, plan, done, expect, onStep }) {
  for (const s of steps(plan)) {
    if (done[s.name]) { say(`  = ${s.contract} ${done[s.name].address} (already deployed)`); continue; }
    const nonce = await pub.getTransactionCount({ address: deployer });
    const predicted = getContractAddress({ from: deployer, nonce: BigInt(nonce) });
    if (expect && expect[s.name].toLowerCase() !== predicted.toLowerCase()) throw new Error(`${s.contract} would land at ${predicted}, the preflight said ${expect[s.name]}: the deployer's nonce moved. Run preflight again.`);
    const before = await pub.getCode({ address: predicted });
    if (before && before !== '0x') throw new Error(`${predicted} already has code`);
    const addrs = Object.fromEntries(Object.entries(done).map(([k, v]) => [k, v.address]));
    const req = { abi: s.art.abi, bytecode: s.art.bytecode, args: s.args(addrs), value: s.value };
    const block = await pub.getBlock();
    const base = block.baseFeePerGas ?? 0n;
    const gas = await pub.estimateGas({ account: deployer, data: encodeDeployData(req), value: s.value });
    const hash = await wal.deployContract({ ...req, gas: (gas * PLAN.gasLimitMargin) / 100n, maxFeePerGas: base * PLAN.feeCapMultiple, maxPriorityFeePerGas: 0n, nonce });
    say(`  -> ${s.contract}: ${hash}`);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== 'success' || !r.contractAddress) throw new Error(`${s.contract} deployment reverted: ${hash}`);
    const address = getAddress(r.contractAddress);
    if (address !== predicted) throw new Error(`${s.contract} landed at ${address}, expected ${predicted}`);
    done[s.name] = { address, block: Number(r.blockNumber), tx: hash, gasUsed: r.gasUsed.toString(), paid: (r.gasUsed * r.effectiveGasPrice).toString() };
    await s.check(pub, address, addrs);
    say(`     ok · ${address} · block ${r.blockNumber} · ${r.gasUsed} gas · ${h(r.gasUsed * r.effectiveGasPrice)} · checks passed`);
    onStep?.(done);
  }
  return done;
}

// ------------------------------------------------------------------ preflight

async function preflight() {
  const { pub, rpc, local } = connect();
  if (local) throw new Error('preflight reads the live chain: do not point it at a local RPC (it starts its own fork)');
  const a = addresses();
  const platform = getAddress(opt('platform', a.deployer));
  const bounty = parseEther(opt('bounty', '0'));
  const fundDeployer = parseEther(opt('fund-deployer', '0.05')) + bounty;
  say(`PREFLIGHT · ${CHAIN_NAME} ${rpc} · nothing is sent, no key is loaded`);

  const deps = await checkDependencies(pub);
  say(`  dependencies: ${Object.keys(ADDR).length} contracts present, cross-references agree, Montra launches enabled (launch fee ${h(BigInt(deps.montra.launchFee))})`);
  const head = await pub.getBlock();
  const base = head.baseFeePerGas ?? 0n;
  const nonce = await pub.getTransactionCount({ address: a.deployer });
  const predicted = {};
  for (const [i, s] of steps({ platform, bounty }).entries()) {
    predicted[s.name] = getContractAddress({ from: a.deployer, nonce: BigInt(nonce + i) });
    const code = await pub.getCode({ address: predicted[s.name] });
    if (code && code !== '0x') throw new Error(`${predicted[s.name]} (where ${s.contract} would go) already has code`);
  }
  const canary = canaryOf();
  const [canaryCode, canaryNonce] = await Promise.all([pub.getCode({ address: canary.address }), pub.getTransactionCount({ address: canary.address })]);
  if ((canaryCode && canaryCode !== '0x') || canaryNonce !== 0) throw new Error(`the canary ${canary.address} has already been used on this chain`);
  const balances = Object.fromEntries(await Promise.all(Object.entries(a).map(async ([k, v]) => [k, await pub.getBalance({ address: v })])));
  say(`  block ${head.number} · base fee ${formatGwei(base)} gwei · deployer nonce ${nonce}`);
  say(`  canary ${canary.address} (counter ${canary.counter}): no code, never sent a transaction`);
  say('  the contracts will be at:');
  for (const [k, v] of Object.entries(predicted)) say(`    ${k.padEnd(9)} ${v}`);

  // ---- every step, on a throwaway fork of this very state, from the real deployer address (impersonated)
  say(`  simulating on a local fork of block ${head.number} ...`);
  const fork = spawn('anvil', ['--fork-url', rpc, '--fork-block-number', String(head.number), '--port', String(SIM_PORT), '--chain-id', String(ELYSIUM_ID), '--silent'], { stdio: 'ignore' });
  let sim;
  try {
    const url = `http://127.0.0.1:${SIM_PORT}`;
    const fpub = createPublicClient({ chain: elysium, transport: http(url), pollingInterval: 100 });
    for (let i = 0; i < 150; i++) { try { await fpub.getChainId(); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
    await onElysium(fpub);
    await fpub.request({ method: 'anvil_setBalance', params: [a.deployer, toHex(fundDeployer)] });
    await fpub.request({ method: 'anvil_impersonateAccount', params: [a.deployer] });
    const wal = createWalletClient({ account: a.deployer, chain: elysium, transport: http(url) });
    sim = await runSteps({ pub: fpub, wal, deployer: a.deployer, plan: { platform, bounty }, done: {}, expect: predicted });
    sim.left = await fpub.getBalance({ address: a.deployer });
  } finally {
    fork.kill();
  }
  const gas = Object.fromEntries(Object.entries(sim).filter(([k]) => k !== 'left').map(([k, v]) => [k, v.gasUsed]));
  const totalGas = Object.values(gas).reduce((s, g) => s + BigInt(g), 0n);
  const worst = totalGas * base * PLAN.feeCapMultiple * PLAN.gasLimitMargin / 100n; // every step at its gas limit and fee cap
  const need = worst + bounty;
  if (fundDeployer < need) throw new Error(`--fund-deployer is too small: the worst case is ${h(need)}`);
  const report = {
    at: Math.floor(Date.now() / 1000), rpc, block: Number(head.number), baseFeeWei: base.toString(), deployer: a.deployer, deployerNonce: nonce,
    platform, bounty: bounty.toString(), predicted, canary: canary.address, gas, totalGas: totalGas.toString(),
    costAtBaseFee: (totalGas * base).toString(), worstCase: need.toString(), fundDeployer: fundDeployer.toString(), deps,
    balancesNow: Object.fromEntries(Object.entries(balances).map(([k, v]) => [k, v.toString()])),
  };
  writeJson(path.join(HOME, 'preflight.json'), report);
  say(`  simulation passed: 4 deployments, ${totalGas} gas, ${h(totalGas * base)} at today's base fee; worst case at the fee cap and gas limits ${h(need)}`);
  say(`  platform (fee wallet) ${platform}${platform === a.deployer ? '  <- the deployer itself; pass --platform 0x.. to use another wallet' : ''}`);
  say('\nFUNDING (on Elysium, native HYPE):');
  for (const [who, want] of [['deployer', fundDeployer], ['relayer', parseEther('0.1')], ['keeper', parseEther('0.05')]])
    say(`  ${who.padEnd(8)} ${a[who]}  needs ${formatEther(want).padEnd(6)} has ${formatEther(balances[who])}${balances[who] >= want ? '  ok' : '  NOT FUNDED'}`);
  say(`\nsaved ${path.join(HOME, 'preflight.json')}. Nothing was sent.`);
}

// ------------------------------------------------------------------ deploy

async function deploy() {
  const { pub, rpc, local } = connect();
  await onElysium(pub);
  const a = addresses();
  const pf = readJson(path.join(HOME, 'preflight.json'), null);
  if (!pf) throw new Error('no preflight.json: run "preflight" first');
  const plan = { platform: getAddress(pf.platform), bounty: BigInt(pf.bounty) };
  const file = rec(local, 'deployment');
  const done = readJson(file, {});
  say(`${local ? 'REHEARSAL on a local fork' : `LIVE ${CHAIN_NAME}`} · ${rpc}`);
  say(`  deployer ${a.deployer} · platform ${plan.platform} · swap fee ${Number(PLAN.swapFeeBps) / 100}% · launchpad platform share ${PLAN.platformShareBps / 100}% · bounty ${h(plan.bounty)}`);
  for (const [k, v] of Object.entries(pf.predicted)) say(`  ${k.padEnd(9)} -> ${done[k]?.address ?? v}${done[k] ? '  (done)' : ''}`);
  if (!flag('go')) {
    say('\nNothing sent. This is the plan; add --go to send the transactions.');
    process.exitCode = 2;
    return;
  }
  if (!local) {
    if (flag('impersonate')) throw new Error('--impersonate only works against a local fork');
    if (Math.floor(Date.now() / 1000) - pf.at > 7200) throw new Error('preflight.json is older than two hours: run preflight again');
    if (getAddress(pf.deployer) !== a.deployer) throw new Error('preflight.json was made for another deployer');
    const started = Object.keys(done).length;
    const nonce = await pub.getTransactionCount({ address: a.deployer });
    if (nonce !== pf.deployerNonce + started) throw new Error(`the deployer's nonce is ${nonce}, expected ${pf.deployerNonce + started}. Something else was sent from it; run preflight again.`);
    const bal = await pub.getBalance({ address: a.deployer });
    if (!started && bal < BigInt(pf.worstCase)) throw new Error(`the deployer holds ${h(bal)}; the worst case needs ${h(BigInt(pf.worstCase))}`);
    await checkDependencies(pub);
  }
  let wal;
  if (local && flag('impersonate')) {
    await pub.request({ method: 'anvil_impersonateAccount', params: [a.deployer] });
    wal = createWalletClient({ account: a.deployer, chain: elysium, transport: http(rpc) });
  } else {
    const key = fs.readFileSync(path.join(HOME, SECRETS.deployer), 'utf8').match(/0x[0-9a-fA-F]{64}/)?.[0];
    const account = privateKeyToAccount(key);
    if (account.address !== a.deployer) throw new Error('owner.txt does not match addresses.json');
    wal = createWalletClient({ account, chain: elysium, transport: http(rpc) });
  }
  const save = d => {
    writeJson(file, d);
    // the records the other scripts read (swap.mjs, tripwire.mjs, launchpad.mjs with --keys ~/.config/cerberus)
    const tag = local ? 'fork' : CHAIN_NAME;
    if (d.vault) writeJson(rec(local, 'vault'), { vault: d.vault.address, block: d.vault.block, tx: d.vault.tx, chain: tag });
    if (d.swap) writeJson(rec(local, 'swap'), { swap: d.swap.address, vault: d.vault.address, router: ADDR.universalRouter, platform: plan.platform, feeBps: Number(PLAN.swapFeeBps), block: d.swap.block, tx: d.swap.tx, chain: tag });
    if (d.tripwire) writeJson(rec(local, 'tripwire'), { tripwire: d.tripwire.address, vault: d.vault.address, block: String(d.tripwire.block), tx: d.tripwire.tx });
    if (d.launchpad) writeJson(rec(local, 'launchpad'), { launchpad: d.launchpad.address, factory: ADDR.montraFactory, vault: d.vault.address, platform: plan.platform, platformShareBps: PLAN.platformShareBps, block: d.launchpad.block, tx: d.launchpad.tx, chain: tag });
  };
  await runSteps({ pub, wal, deployer: a.deployer, plan, done, expect: local ? null : pf.predicted, onStep: save });
  save(done);
  const paid = Object.values(done).reduce((s, v) => s + BigInt(v.paid), 0n);
  say(`\nDEPLOYED. ${Object.keys(done).length} contracts, ${h(paid)} paid in gas. Record: ${file}`);
  say('\nsite/.env.production:');
  say(envLines(done));
}

const envLines = d => [
  `VITE_VAULT_ADDRESS=${d.vault?.address ?? ''}`, `VITE_VAULT_BLOCK=${d.vault?.block ?? ''}`,
  `VITE_SWAP_ADDRESS=${d.swap?.address ?? ''}`, `VITE_SWAP_BLOCK=${d.swap?.block ?? ''}`,
  `VITE_TRIPWIRE_ADDRESS=${d.tripwire?.address ?? ''}`,
  `VITE_LAUNCHPAD_ADDRESS=${d.launchpad?.address ?? ''}`, `VITE_LAUNCHPAD_BLOCK=${d.launchpad?.block ?? ''}`,
  'VITE_TOKEN_ADDRESS=', 'VITE_SITE_URL=',
].join('\n');

async function status() {
  const { pub, rpc, local } = connect();
  await onElysium(pub);
  const a = addresses();
  const done = readJson(rec(local, 'deployment'), {});
  say(`${local ? 'local fork' : CHAIN_NAME} · ${rpc} · block ${await pub.getBlockNumber()} · base fee ${formatGwei((await pub.getBlock()).baseFeePerGas ?? 0n)} gwei`);
  for (const [k, v] of Object.entries(a)) say(`  ${k.padEnd(9)} ${v}  ${h(await pub.getBalance({ address: v }))}  nonce ${await pub.getTransactionCount({ address: v })}`);
  if (!Object.keys(done).length) return say('  nothing deployed yet');
  for (const [k, v] of Object.entries(done)) {
    const code = await pub.getCode({ address: v.address });
    say(`  ${k.padEnd(9)} ${v.address}  block ${v.block}  ${code && code !== '0x' ? 'code present' : 'NO CODE'}`);
  }
}

const run = { keys: async () => keys(), addresses: async () => printAddresses(addresses()), preflight, deploy, status, env: async () => say(envLines(readJson(rec(isLocal(opt('rpc', ELYSIUM_RPC)), 'deployment'), {}))) }[cmd];
if (!run) {
  console.error('usage: node launch/mainnet.mjs keys|addresses|preflight|deploy|status|env   (see the top of this file and docs/MAINNET.md)');
  process.exit(1);
}
run().catch(e => {
  console.error(`ERROR: ${e.shortMessage ?? e.message}`);
  process.exit(1);
});
