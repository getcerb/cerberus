// FORK REHEARSAL OF docs/MAINNET.md, with the REAL wallet addresses.
//   node launch/test/mainnet-rehearsal.mjs       (after: node launch/mainnet.mjs keys && node launch/mainnet.mjs preflight)
//
// Starts a local fork of Elysium's latest block and walks the runbook on it: fund the three real addresses with
// exactly the amounts the runbook asks for (on the fork only), deploy with launch/mainnet.mjs, start the relayer and
// the keeper the way the systemd units do, serve a customer end to end, trip the wire, launch a coin through the
// launchpad, build the site with the production env.
//
// No private key from ~/.config/cerberus is loaded: every transaction from the deployer, the relayer and the
// keeper goes through the fork's impersonation (--impersonate), so the rehearsal creates no signature that would
// be valid on the real chain. The launch is signed by a THROWAWAY creator identity, never creator.entropy: a
// one-time key must not sign a rehearsal and then the real launch.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, parseEther, formatEther, getAddress, zeroAddress, toHex, parseAbi, maxUint256 } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import * as wots from '../../site/src/lib/wots.js';
import * as bs from '../../site/src/lib/cerberusswap.js';
import { ADDR, ELYSIUM_ID, ELYSIUM_RPC, MONTRA_POOL, elysium } from '../../site/src/lib/elysium.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOME = process.env.CERBERUS_HOME ?? join(os.homedir(), '.config', 'cerberus');
const PORT = 8797, RELAY_PORT = 8798, FORK = `http://127.0.0.1:${PORT}`, RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const COIN = '0x32193Afd14c53f12c45A4c04ECA9F7Ba98e3ec71'; // a real Montra coin, standing in until the product coin exists
const HYPE = zeroAddress;
// what docs/MAINNET.md tells the owner to send to each wallet
const FUND = { relayer: '0.1', keeper: '0.05' };

const V = parseAbi([
  'struct Transfer { address token; address to; uint256 amount; }',
  'function accounts(bytes32 id) view returns (bytes32 key, uint64 nonce)',
  'function balanceOf(bytes32 id, address token) view returns (uint256)',
  'function depositETH(bytes32 id) payable',
]);
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const UR = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);
const TW = JSON.parse(readFileSync(join(ROOT, 'contracts', 'out', 'CerberusTripwire.sol', 'CerberusTripwire.json'), 'utf8')).abi;

const results = [];
const check = (ok, what, detail = '') => { results.push(ok); console.log(`[${ok ? ' OK ' : 'FAIL'}] ${what}${detail ? '  ' + detail : ''}`); if (!ok) throw Error(what); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const procs = [];
const startProc = (cmd, args, opts) => { const p = spawn(cmd, args, { stdio: 'ignore', ...opts }); procs.push(p); return p; };
const node = (...a) => spawnSync(process.execPath, a, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, CERBERUS_HOME: HOME } });
const tmp = mkdtempSync(join(os.tmpdir(), 'cerberus-rehearsal-'));
const forkRecords = ['deployment', 'vault', 'swap', 'tripwire', 'launchpad'].map(n => join(HOME, `${n}-fork.json`));

try {
  const A = JSON.parse(readFileSync(join(HOME, 'addresses.json'), 'utf8'));
  const pf = JSON.parse(readFileSync(join(HOME, 'preflight.json'), 'utf8'));
  for (const f of forkRecords) if (existsSync(f)) unlinkSync(f);

  startProc('anvil', ['--fork-url', process.env.FORK_UPSTREAM ?? ELYSIUM_RPC, '--port', String(PORT), '--chain-id', String(ELYSIUM_ID), '--silent']);
  const pub = createPublicClient({ chain: elysium, transport: http(FORK), pollingInterval: 100 });
  for (let i = 0; i < 150; i++) { try { await pub.getChainId(); break; } catch { await sleep(200); } }
  const rpc = (method, params) => pub.request({ method, params });
  const nonce0 = await pub.getTransactionCount({ address: A.deployer });
  check((await pub.getChainId()) === ELYSIUM_ID && nonce0 === pf.deployerNonce, 'fork of Elysium\'s latest block; the deployer\'s nonce is what the preflight saw', `block ${await pub.getBlockNumber()}`);

  // ---- 1. funding, exactly as the runbook says (on the fork only)
  for (const [who, amount] of [['deployer', formatEther(BigInt(pf.fundDeployer))], ['relayer', FUND.relayer], ['keeper', FUND.keeper]]) {
    await rpc('anvil_setBalance', [A[who], toHex(parseEther(amount))]);
    await rpc('anvil_impersonateAccount', [A[who]]);
    console.log(`       funded on the fork: ${who} ${A[who]} ${amount} HYPE`);
  }

  // ---- 2. deploy
  const plan = node('launch/mainnet.mjs', 'deploy', '--rpc', FORK);
  check(plan.status === 2 && /add --go/.test(plan.stdout), 'mainnet.mjs deploy without --go only prints the plan');
  const dep = node('launch/mainnet.mjs', 'deploy', '--rpc', FORK, '--go', '--impersonate');
  const D = JSON.parse(readFileSync(join(HOME, 'deployment-fork.json'), 'utf8'));
  check(dep.status === 0 && ['vault', 'swap', 'tripwire', 'launchpad'].every(k => D[k]?.address?.toLowerCase() === pf.predicted[k].toLowerCase()),
    'mainnet.mjs deploy --go: four contracts, each at the address the preflight predicted, every post-deploy check passed', dep.stderr.trim());
  const paid = Object.values(D).reduce((s, v) => s + BigInt(v.paid), 0n);
  const left = await pub.getBalance({ address: A.deployer });
  check(left > 0n, 'the runbook\'s deployer funding covered the deployment', `paid ${formatEther(paid)} HYPE, ${formatEther(left)} left`);
  const again = node('launch/mainnet.mjs', 'deploy', '--rpc', FORK, '--go', '--impersonate');
  check(again.status === 0 && (again.stdout.match(/already deployed/g) ?? []).length === 4, 'running deploy again sends nothing: all four steps are recorded as done');
  const st = node('launch/mainnet.mjs', 'status', '--rpc', FORK);
  check(st.status === 0 && (st.stdout.match(/code present/g) ?? []).length === 4, 'mainnet.mjs status: code present at all four');
  const VAULT = getAddress(D.vault.address), SWAP = getAddress(D.swap.address), TRIP = getAddress(D.tripwire.address), LP = getAddress(D.launchpad.address);

  // ---- 3. services, started the way ops/*.service start them
  startProc(process.execPath, ['launch/swap.mjs', 'relayer', '--rpc', FORK, '--keys', HOME, '--key', join(HOME, 'relayer.key'), '--impersonate', A.relayer,
    '--token', COIN, '--launchpad', LP, '--port', String(RELAY_PORT), '--state', join(tmp, 'relayer-state.json')], { cwd: ROOT });
  let info;
  for (let i = 0; i < 60; i++) { try { info = await (await fetch(`${RELAY}/info`)).json(); break; } catch { await sleep(200); } }
  check(info?.ok && getAddress(info.relayer) === getAddress(A.relayer) && getAddress(info.swap) === SWAP && getAddress(info.vault) === VAULT && info.paused === null,
    'relayer up with its default (tuned) settings, as the real relayer address, not paused', `asks ${Number(info.gasPrice) / 1e9} gwei per gas + ${formatEther(BigInt(info.flat))} HYPE flat`);
  const keeperOnce = () => execFileSync(process.execPath, [join(ROOT, 'launch', 'tripwire.mjs'), 'keeper', '--rpc', FORK, '--keys', HOME, '--key', join(HOME, 'keeper.key'), '--impersonate', A.keeper, '--once'], { encoding: 'utf8' });
  check(!/escap|tripp/i.test(keeperOnce().split('\n').slice(1).join('\n')), 'keeper pass as the real keeper address: armed, nothing to do');

  // ---- 4. a customer, end to end (a throwaway wallet; it could be anybody)
  const user = privateKeyToAccount(generatePrivateKey());
  await rpc('anvil_setBalance', [user.address, toHex(parseEther('5'))]);
  const wal = createWalletClient({ account: user, chain: elysium, transport: http(FORK) });
  const send = async req => { const r = await pub.waitForTransactionReceipt({ hash: await wal.writeContract(req), timeout: 30_000 }); if (r.status !== 'success') throw Error(`${req.functionName} reverted`); return r; };
  const master = wots.masterOf(wots.newPhrase());
  const id = wots.accountId(master);
  await send({ address: VAULT, abi: V, functionName: 'depositETH', args: [id], value: parseEther('2') });
  const bal = (token, acct = id) => pub.readContract({ address: VAULT, abi: V, functionName: 'balanceOf', args: [acct, token] });
  const nonceOf = async (acct = id) => Number((await pub.readContract({ address: VAULT, abi: V, functionName: 'accounts', args: [acct] }))[1]);
  const BOX = await pub.readContract({ address: SWAP, abi: bs.swapAbi, functionName: 'BOX' });
  const feeFor = gasUnits => BigInt(gasUnits) * BigInt(info.gasPrice) + BigInt(info.flat);
  const post = async body => { const r = await fetch(`${RELAY}/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const landed = async n => { for (let t = 0; t < 20000; t += 150) { if ((await nonceOf()) > n) return true; await sleep(150); } return false; };
  async function gaslessSwap(tokenIn, tokenOut, amountIn, tip) {
    const nonce = await nonceOf();
    const quoteIn = tokenIn === HYPE ? bs.buySplit(amountIn, tip, 50n).spend : amountIn;
    const [quote] = await bs.quoteAll(pub, { tokenIn, tokenOut, amountIn: quoteIn });
    const route = bs.routeOf(quote);
    const minOut = tokenIn === HYPE ? bs.withSlippage(quote.amountOut, 100) : bs.sellSplit(bs.withSlippage(quote.amountOut, 100), tip, 50n).net;
    const order = { id, nonce, tokenIn, tokenOut, amountIn, minOut, tip, submitter: getAddress(A.relayer), deadline: Number((await pub.getBlock()).timestamp) + 600, route: bs.routeHash(route) };
    const nextKey = wots.keyHash(master, nonce + 1);
    const transfers = [{ token: tokenIn, to: bs.boxOf(SWAP, BOX, order), amount: amountIn }];
    const sig = wots.sign(master, nonce, wots.digestOf({ chainId: ELYSIUM_ID, vault: VAULT, id, nonce, transfers, relayer: SWAP, fee: 0n, nextKey }));
    const res = await post({ kind: 'swap', order: Object.fromEntries(Object.entries(order).map(([k, v]) => [k, typeof v === 'bigint' || typeof v === 'number' ? String(v) : v])), nextKey, sig, commands: route.commands, inputs: route.inputs });
    if (res.status !== 200) throw Error(`relayer refused: ${res.error}`);
    if (!(await landed(nonce))) throw Error('swap did not land');
  }
  const platformBefore = await pub.getBalance({ address: pf.platform });
  let relayBefore = await pub.getBalance({ address: A.relayer });
  await gaslessSwap(HYPE, COIN, parseEther('1'), feeFor(info.gas.buy));
  const got = await bal(COIN);
  check(got > 0n && (await bal(HYPE)) === parseEther('1'), 'customer: gasless BUY inside the vault through the real relayer address', `${Number(formatEther(got)).toFixed(0)} coin`);
  await gaslessSwap(COIN, HYPE, got, feeFor(info.gas.sell));
  check((await bal(COIN)) === 0n && (await bal(HYPE)) > parseEther('1.9'), 'customer: gasless SELL back', `${formatEther(await bal(HYPE))} HYPE in the account`);
  {
    const nonce = await nonceOf(), fee = feeFor(info.gas.withdraw + info.gas.perEth), out = privateKeyToAccount(generatePrivateKey()).address;
    const transfers = [{ token: HYPE, to: out, amount: parseEther('1') }];
    const nextKey = wots.keyHash(master, nonce + 1);
    const sig = wots.sign(master, nonce, wots.digestOf({ chainId: ELYSIUM_ID, vault: VAULT, id, nonce, transfers, relayer: zeroAddress, fee, nextKey }));
    const res = await post({ kind: 'withdraw', id, nonce: String(nonce), fee: String(fee), nextKey, sig, transfers: transfers.map(t => ({ ...t, amount: String(t.amount) })) });
    check(res.status === 200 && (await landed(nonce)) && (await pub.getBalance({ address: out })) === parseEther('1'), 'customer: gasless WITHDRAWAL of 1 HYPE to a fresh address');
  }
  const profit = (await pub.getBalance({ address: A.relayer })) - relayBefore;
  check(profit > 0n, 'the relayer ended three jobs richer than it started: its default pricing covers its gas', `+${formatEther(profit)} HYPE`);

  check((await pub.getBalance({ address: pf.platform })) > platformBefore, 'the 0.5% swap fees reached the platform wallet', `+${formatEther((await pub.getBalance({ address: pf.platform })) - platformBefore)} HYPE`);

  // ---- 5. the tripwire: arm, trip (fork only), keeper escape
  {
    const route = bs.routeOf({ kind: 'v4', ...MONTRA_POOL, tokenIn: HYPE, tokenOut: COIN });
    await send({ address: ADDR.universalRouter, abi: UR, functionName: 'execute', args: [route.commands, route.inputs, BigInt(Number((await pub.getBlock()).timestamp) + 600)], value: parseEther('0.5') });
    const held = await pub.readContract({ address: COIN, abi: ERC20, functionName: 'balanceOf', args: [user.address] });
    await send({ address: COIN, abi: ERC20, functionName: 'approve', args: [TRIP, maxUint256] });
    await send({ address: TRIP, abi: TW, functionName: 'register', args: [id, [COIN]] });
    const canary = await pub.readContract({ address: TRIP, abi: TW, functionName: 'canary' });
    check(getAddress(canary) === getAddress(pf.canary), 'tripwire armed by a wallet; the canary is the address the preflight computed', canary);
    await rpc('anvil_setCode', [canary, '0xef0100' + VAULT.slice(2).toLowerCase()]);
    const out = keeperOnce();
    check((await pub.readContract({ address: TRIP, abi: TW, functionName: 'trippedAt' })) > 0n && (await bal(COIN)) === held,
      'fork only: canary given code -> the keeper (real address) tripped the wire and moved the wallet\'s coin into its vault account', out.split('\n').find(l => /escapeMany/.test(l))?.trim().slice(20) ?? '');
    check((await pub.getBalance({ address: A.keeper })) > parseEther('0.04'), 'the keeper\'s funding was far more than one trip and sweep needs', `${formatEther(await pub.getBalance({ address: A.keeper }))} HYPE left of ${FUND.keeper}`);
  }

  // ---- 6. a coin through the launchpad, sent from the deployer, signed by a THROWAWAY creator identity
  const entropyFile = join(tmp, 'rehearsal.entropy');
  writeFileSync(entropyFile, generatePrivateKey() + '\n', { mode: 0o600 });
  const l = node('launchpad/scripts/launchpad.mjs', 'launch', '--rpc', FORK, '--keys', HOME, '--impersonate', A.deployer, '--entropy-file', entropyFile, '--leaf', '0',
    '--name', 'Rehearsal', '--symbol', 'RHRSL', '--metadata-uri', 'https://example.invalid/coin.json', '--logo', 'https://example.invalid/coin.png', '--description', 'fork rehearsal',
    '--dev-buy', '0.01', '--dev-vault', 'auto');
  const coin = l.stdout.match(/launched (0x[0-9a-fA-F]{40})/)?.[1];
  check(l.status === 0 && !!coin, 'launchpad.mjs launch: a coin launched through Montra from the deployer with what was left of its funding', `${coin}  ${l.stdout.match(/\d+ gas/)?.[0] ?? ''}  ${l.stderr.trim()}`);
  const devAccount = wots.accountId(wots.masterFromEntropy(Buffer.from(readFileSync(entropyFile, 'utf8').trim().slice(2), 'hex')));
  check((await bal(coin, devAccount)) > 0n, 'the dev bag is in the vault account of the creator secret (--dev-vault auto)');
  check((await pub.getBalance({ address: A.deployer })) > 0n, 'the deployer still holds HYPE after deployment + launch', `${formatEther(await pub.getBalance({ address: A.deployer }))} HYPE`);

  // ---- 7. the site, built with the production env the deploy printed
  const env = Object.fromEntries(node('launch/mainnet.mjs', 'env', '--rpc', FORK).stdout.trim().split('\n').map(x => x.split('=')));
  env.VITE_TOKEN_ADDRESS = coin;
  const build = spawnSync('npm', ['run', 'build'], { cwd: join(ROOT, 'site'), encoding: 'utf8', env: { ...process.env, ...env } });
  const js = build.status === 0 ? execFileSync('grep', ['-rlF', VAULT, join(ROOT, 'site', 'dist', 'assets')], { encoding: 'utf8' }).trim() : '';
  check(build.status === 0 && js.length > 0, 'site built with the production env: the deployed addresses are in the bundle');

  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e.shortMessage ?? e.message);
  process.exitCode = 1;
} finally {
  for (const p of procs) { try { p.kill(); } catch {} }
  for (const f of forkRecords) { try { unlinkSync(f); } catch {} }
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}
