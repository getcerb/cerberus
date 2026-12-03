// The whole product on a LOCAL FORK of Elysium (chain 99901), with the site's own signer and route builder (no
// browser) and the real scripts in launch/. Nothing here can reach the real chain: every transaction goes to the
// fork process on 127.0.0.1, signed by throwaway keys made for this run.
//   node launch/test/elysium-e2e.mjs            (FORK_UPSTREAM / FORK_BLOCK override the RPC and the pinned block)
//
// Real, already-on-chain pieces it runs against: the chain's Universal Router and v4 quoter, Montra's hook, and
// Montra-launched coins paired with native HYPE (stand-ins for the product coin, which is not launched yet).
// Deployed by this run, on the fork only: CerberusVault, CerberusSwap, CerberusTripwire, CerberusLaunchpad.
//
// Covers: deploy (the three scripts) -> vault deposit (HYPE and a Montra coin) -> buy and sell inside the vault
// through the coin's Montra pool, submitted by a wallet and by the gasless relayer -> withdrawals -> everything the
// relayer must refuse -> expired orders -> tripwire arm, trip (canary given code on the fork), keeper escape -> exit
// with one hash signature -> launchpad: hash-signed launch through Montra, dev bag into the vault, traded in the vault.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, parseEther, formatEther, formatUnits, getAddress, zeroAddress, toHex, parseAbi, maxUint256 } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import * as wots from '../../site/src/lib/wots.js';
import * as bs from '../../site/src/lib/cerberusswap.js';
import { ADDR, ELYSIUM_ID, ELYSIUM_RPC, MONTRA_POOL, elysium } from '../../site/src/lib/elysium.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const UPSTREAM = process.env.FORK_UPSTREAM ?? ELYSIUM_RPC;
const PORT = 8791, RELAY_PORT = 8792, FORK = `http://127.0.0.1:${PORT}`, RELAY = `http://127.0.0.1:${RELAY_PORT}`;
// Real Montra launches, native-HYPE quote (addresses and pool key checked on-chain 2026-11-29).
const COIN = '0x32193Afd14c53f12c45A4c04ECA9F7Ba98e3ec71'; // EACCAT, 1% tier: stands in for the product coin
const OTHER = '0xd12609Ddb1CD18280C7C14fB2CB5091CFEa37f2D'; // LiquidV, 2% tier: a second coin on the relayer's list
const UNLISTED = '0xdf8efa24c502e539290d4B621963382f377930d4'; // ICEBERG: a real Montra coin the relayer does not list
const FEE_BPS = 50n;
const HYPE = zeroAddress;
const CHAIN = ELYSIUM_ID;

const V = parseAbi([
  'struct Transfer { address token; address to; uint256 amount; }',
  'function accounts(bytes32 id) view returns (bytes32 key, uint64 nonce)',
  'function balanceOf(bytes32 id, address token) view returns (uint256)',
  'function digest(bytes32 id, Transfer[] transfers, address relayer, uint256 fee, bytes32 nextKey) view returns (bytes32)',
  'function depositETH(bytes32 id) payable',
  'function deposit(bytes32 id, address token, uint256 amount)',
  'function execute(bytes32 id, Transfer[] transfers, address relayer, uint256 fee, bytes32 nextKey, bytes32[67] sig)',
]);
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const UR = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);
const TW = JSON.parse(readFileSync(join(ROOT, 'contracts', 'out', 'CerberusTripwire.sol', 'CerberusTripwire.json'), 'utf8')).abi;

const results = [];
const gasLog = {};
const check = (ok, what, detail = '') => { results.push(ok); console.log(`[${ok ? ' OK ' : 'FAIL'}] ${what}${detail ? '  ' + detail : ''}`); if (!ok) throw Error(what); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const reverts = async fn => { try { await fn(); return false; } catch { return true; } };
const procs = [];
const startProc = (cmd, args, opts) => { const p = spawn(cmd, args, { stdio: 'ignore', ...opts }); procs.push(p); return p; };
const stop = () => { for (const p of procs) { try { p.kill(); } catch {} } };
const keysDir = mkdtempSync(join(tmpdir(), 'elysium-e2e-'));
const h = x => Number(formatEther(x)).toFixed(6);

try {
  const forkArgs = ['--fork-url', UPSTREAM, '--port', String(PORT), '--chain-id', String(CHAIN), '--silent'];
  if (process.env.FORK_BLOCK) forkArgs.push('--fork-block-number', process.env.FORK_BLOCK);
  startProc('anvil', forkArgs);
  const pub = createPublicClient({ chain: elysium, transport: http(FORK), pollingInterval: 100 });
  for (let i = 0; i < 150; i++) { try { await pub.getChainId(); break; } catch { await sleep(200); } }
  const rpc = (method, params) => pub.request({ method, params });
  check((await pub.getChainId()) === CHAIN, `local fork of Elysium is up (chain ${CHAIN})`, `forked at block ${await pub.getBlockNumber()}`);
  for (const [name, a] of Object.entries({ universalRouter: ADDR.universalRouter, v4Quoter: ADDR.v4Quoter, montraHook: ADDR.montraHook, montraFactory: ADDR.montraFactory, multicall3: ADDR.multicall3 }))
    check(((await pub.getCode({ address: a })) ?? '0x').length > 2, `on-chain dependency present: ${name}`, a);

  // throwaway keys made for this run; they only ever exist on the fork
  const user = privateKeyToAccount(generatePrivateKey());
  const relayKey = generatePrivateKey();
  const relayer = privateKeyToAccount(relayKey);
  const platform = privateKeyToAccount(generatePrivateKey()).address;
  const ownerKey = generatePrivateKey();
  const deployer = privateKeyToAccount(ownerKey);
  const stranger = privateKeyToAccount(generatePrivateKey());
  writeFileSync(join(keysDir, 'owner.txt'), ownerKey + '\n');
  writeFileSync(join(keysDir, 'relayer.key'), relayKey + '\n');
  for (const [a, v] of [[deployer.address, '5'], [user.address, '30'], [relayer.address, '0.05'], [stranger.address, '1']]) await rpc('anvil_setBalance', [a, toHex(parseEther(v))]);
  const walletOf = acct => createWalletClient({ account: acct, chain: elysium, transport: http(FORK) });
  const sendAs = async (acct, req) => {
    const hash = await walletOf(acct).writeContract(req);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 30_000 });
    if (r.status !== 'success') throw Error(`${req.functionName} reverted`);
    return r;
  };
  const send = req => sendAs(user, req);

  // ---- deploy with the real scripts
  const node = (...a) => spawnSync(process.execPath, a, { cwd: ROOT, encoding: 'utf8' });
  const gasOf = out => Number(out.match(/(\d+) gas/)?.[1] ?? out.match(/gas (\d+)/)?.[1] ?? 0);
  let dep = node('launch/swap.mjs', 'deploy-vault', '--rpc', FORK, '--keys', keysDir);
  const VAULT = getAddress(JSON.parse(readFileSync(join(keysDir, 'vault-fork.json'), 'utf8')).vault);
  gasLog.deployVault = gasOf(dep.stdout);
  check(dep.status === 0 && !!VAULT, 'swap.mjs deploy-vault: CerberusVault on the fork', `${VAULT}  ${gasLog.deployVault} gas`);
  dep = node('launch/swap.mjs', 'deploy', '--rpc', FORK, '--keys', keysDir, '--platform', platform, '--fee-bps', String(FEE_BPS));
  const rec = JSON.parse(readFileSync(join(keysDir, 'swap-fork.json'), 'utf8'));
  const SWAP = getAddress(rec.swap);
  gasLog.deploySwap = gasOf(dep.stdout);
  check(dep.status === 0 && !!SWAP && getAddress(rec.router) === ADDR.universalRouter, 'swap.mjs deploy: CerberusSwap on the fork, wired to the chain\'s Universal Router', `${SWAP}  ${gasLog.deploySwap} gas`);
  const again = node('launch/swap.mjs', 'deploy', '--rpc', FORK, '--keys', keysDir);
  check(again.status !== 0 && /already deployed/.test(again.stderr), 'swap.mjs deploy: refuses to deploy twice by accident');
  const wrong = node('launch/swap.mjs', 'status', '--rpc', 'http://127.0.0.1:1', '--keys', keysDir);
  check(wrong.status !== 0, 'swap.mjs: fails cleanly when the RPC is not reachable');
  const noLive = node('launch/swap.mjs', 'deploy-vault', '--rpc', ELYSIUM_RPC, '--keys', keysDir);
  check(noLive.status !== 0 && /--live/.test(noLive.stderr), 'swap.mjs: refuses to send to the real chain without --live (nothing was sent)');
  const st = node('launch/swap.mjs', 'status', '--rpc', FORK, '--keys', keysDir);
  check(st.status === 0 && st.stdout.includes('fee 0.5%') && st.stdout.toLowerCase().includes(platform.toLowerCase()), 'swap.mjs status: fee 0.5% to the platform wallet');
  dep = node('launch/tripwire.mjs', 'deploy', '--rpc', FORK, '--keys', keysDir, '--vault', VAULT, '--seed', '0.5');
  const TRIP = getAddress(JSON.parse(readFileSync(join(keysDir, 'tripwire-fork.json'), 'utf8')).tripwire);
  gasLog.deployTripwire = gasOf(dep.stdout);
  check(dep.status === 0 && /ARMED/.test(dep.stdout) && (await pub.getBalance({ address: TRIP })) === parseEther('0.5'), 'tripwire.mjs deploy: CerberusTripwire on the fork, armed, 0.5 HYPE bounty', `${TRIP}  ${gasLog.deployTripwire} gas`);
  const BOX = await pub.readContract({ address: SWAP, abi: bs.swapAbi, functionName: 'BOX' });

  // ---- a vault account with 5 HYPE
  const master = wots.masterOf(wots.newPhrase());
  const id = wots.accountId(master);
  let r = await send({ address: VAULT, abi: V, functionName: 'depositETH', args: [id], value: parseEther('5') });
  gasLog.depositNative = Number(r.gasUsed);
  const main = { master, id };
  const bal = (token, acct = id) => pub.readContract({ address: VAULT, abi: V, functionName: 'balanceOf', args: [acct, token] });
  const erc = (token, who) => pub.readContract({ address: token, abi: ERC20, functionName: 'balanceOf', args: [who] });
  const nonceOf = async (acct = id) => Number((await pub.readContract({ address: VAULT, abi: V, functionName: 'accounts', args: [acct] }))[1]);
  const now = async () => Number((await pub.getBlock()).timestamp);
  check((await bal(HYPE)) === parseEther('5'), 'vault deposit: 5 HYPE credited to a new hash-signature account', `${r.gasUsed} gas`);

  /** Builds and signs a swap order exactly the way the site does. */
  async function makeOrder({ tokenIn, tokenOut, amountIn, tip = 0n, slippageBps = 100, minOut, route, deadlineIn = 600, submitter = zeroAddress, acct }) {
    const { master, id } = acct ?? main;
    const nonce = await nonceOf(id);
    let quote = null;
    if (!route) {
      const quoteIn = tokenIn === HYPE ? bs.buySplit(amountIn, tip, FEE_BPS).spend : amountIn;
      const quotes = await bs.quoteAll(pub, { tokenIn, tokenOut, amountIn: quoteIn });
      if (!quotes.length) throw Error('no pool');
      quote = quotes[0];
      route = bs.routeOf(quote);
      if (minOut === undefined)
        minOut = tokenIn === HYPE ? bs.withSlippage(quote.amountOut, slippageBps) : bs.sellSplit(bs.withSlippage(quote.amountOut, slippageBps), tip, FEE_BPS).net;
    }
    const order = { id, nonce, tokenIn, tokenOut, amountIn, minOut, tip, submitter, deadline: (await now()) + deadlineIn, route: bs.routeHash(route) };
    const box = bs.boxOf(SWAP, BOX, order);
    const nextKey = wots.keyHash(master, nonce + 1);
    const transfers = [{ token: tokenIn, to: box, amount: amountIn }];
    const digest = wots.digestOf({ chainId: CHAIN, vault: VAULT, id, nonce, transfers, relayer: SWAP, fee: 0n, nextKey });
    const sig = wots.sign(master, nonce, digest);
    return { order, route, box, nextKey, sig, digest, transfers, quote };
  }
  const montra = (tokenIn, tokenOut) => bs.routeOf({ kind: 'v4', ...MONTRA_POOL, tokenIn, tokenOut });
  const runArgs = o => [bs.orderArgs(o.order), o.nextKey, o.sig, o.route.commands, o.route.inputs];
  const relayBody = o => ({ kind: 'swap', order: Object.fromEntries(Object.entries(o.order).map(([k, v]) => [k, typeof v === 'bigint' || typeof v === 'number' ? String(v) : v])),
    nextKey: o.nextKey, sig: o.sig, commands: o.route.commands, inputs: o.route.inputs });
  const post = async body => { const r = await fetch(`${RELAY}/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const landed = async (n, ms = 15000) => { for (let t = 0; t < ms; t += 150) { if ((await nonceOf()) > n) return true; await sleep(150); } return false; };

  // ---- JS == contract
  const probe = await makeOrder({ tokenIn: HYPE, tokenOut: COIN, amountIn: parseEther('1') });
  check((await pub.readContract({ address: SWAP, abi: bs.swapAbi, functionName: 'orderHash', args: [runArgs(probe)[0]] })) === bs.orderHash(probe.order), 'JS orderHash = contract orderHash');
  check((await pub.readContract({ address: SWAP, abi: bs.swapAbi, functionName: 'boxOf', args: [runArgs(probe)[0]] })) === probe.box, 'JS box address = contract boxOf', probe.box);
  check((await pub.readContract({ address: VAULT, abi: V, functionName: 'digest', args: [id, probe.transfers, SWAP, 0n, probe.nextKey] })) === probe.digest, `JS digest = vault digest() for a swap order (chain id ${CHAIN})`);
  check(probe.quote.kind === 'v4' && probe.quote.hooks === ADDR.montraHook && probe.quote.fee === 0x800000, 'quote: the coin is found in its Montra pool (v4, native HYPE pair, Montra hook)', `1 HYPE -> ${Number(formatEther(probe.quote.amountOut)).toFixed(0)} coin`);

  // ---- BUY inside the vault, submitted by a normal wallet (it only pays gas)
  r = await send({ address: SWAP, abi: bs.swapAbi, functionName: 'run', args: runArgs(probe) });
  gasLog.buy = Number(r.gasUsed);
  const gotCoin = await bal(COIN);
  check(gotCoin >= probe.order.minOut && (await bal(HYPE)) === parseEther('4'), 'BUY inside the vault: 1 HYPE left the account, the Montra coin landed in it', `${Number(formatEther(gotCoin)).toFixed(0)} coin, ${r.gasUsed} gas`);
  check((await pub.getBalance({ address: platform })) === parseEther('0.005'), 'fee: 0.5% of the HYPE side paid straight to the platform wallet');
  check((await erc(COIN, user.address)) === 0n && (await erc(COIN, SWAP)) === 0n && (await nonceOf()) === 1, 'the submitting wallet and CerberusSwap hold none of the coin; key rotated to #1');
  check((await erc(COIN, VAULT)) === gotCoin, 'the coin sits in the vault contract, booked to the account');

  // ---- SELL inside the vault, submitted by a normal wallet
  {
    const quarter = gotCoin / 4n;
    const sellW = await makeOrder({ tokenIn: COIN, tokenOut: HYPE, amountIn: quarter });
    const e0 = await bal(HYPE), p0 = await pub.getBalance({ address: platform });
    r = await send({ address: SWAP, abi: bs.swapAbi, functionName: 'run', args: runArgs(sellW) });
    gasLog.sell = Number(r.gasUsed);
    const net = (await bal(HYPE)) - e0, fee = (await pub.getBalance({ address: platform })) - p0;
    check(net >= sellW.order.minOut && net > 0n && (await bal(COIN)) === gotCoin - quarter, 'SELL inside the vault: a quarter of the coin sold, HYPE credited to the same account', `+${h(net)} HYPE, ${r.gasUsed} gas`);
    check(fee === ((net + fee) * FEE_BPS) / 10000n && fee > 0n, 'fee: 0.5% of the gross HYPE out', `${h(fee)} HYPE`);
    check((await nonceOf()) === 2 && (await pub.getBalance({ address: SWAP })) === 0n, 'key rotated to #2; CerberusSwap holds nothing');
  }
  const coinNow = await bal(COIN);

  // ---- relayer
  startProc(process.execPath, ['launch/swap.mjs', 'relayer', '--rpc', FORK, '--key', join(keysDir, 'relayer.key'), '--swap', SWAP, '--vault', VAULT,
    '--token', COIN, '--allow', OTHER, '--port', String(RELAY_PORT), '--state', join(keysDir, 'relayer-state.json'), '--min-balance', '0.001', '--rate-ip', '40', '--rate-id', '40', '--free-cap', '0.002'], { cwd: ROOT });
  let info;
  for (let i = 0; i < 60; i++) { try { info = await (await fetch(`${RELAY}/info`)).json(); break; } catch { await sleep(200); } }
  check(info?.ok && getAddress(info.relayer) === relayer.address && getAddress(info.swap) === SWAP && info.chainId === CHAIN && info.paused === null, 'relayer /info: up, right contracts, right chain, not paused', `asks ${formatUnits(BigInt(info.gasPrice), 9)} gwei per gas + ${formatEther(BigInt(info.flat))} HYPE`);
  const feeFor = gasUnits => BigInt(gasUnits) * BigInt(info.gasPrice) + BigInt(info.flat);

  // gasless sell: nobody but the relayer sends a transaction
  let relayBefore = await pub.getBalance({ address: relayer.address });
  const tipSell = feeFor(info.gas.sell);
  const sell = await makeOrder({ tokenIn: COIN, tokenOut: HYPE, amountIn: coinNow / 2n, tip: tipSell, submitter: relayer.address });
  const hypeBefore = await bal(HYPE);
  const sniped = await pub.simulateContract({ address: SWAP, abi: bs.swapAbi, functionName: 'run', args: runArgs(sell), account: user.address })
    .then(() => 'went through', e => e.walk?.(x => x.data?.errorName)?.data?.errorName ?? e.shortMessage);
  check(sniped === 'NotSubmitter', 'a bot that copies the relayer\'s transaction can not take the tip: the order names its submitter', sniped);
  let res = await post(relayBody(sell));
  check(res.status === 200 && /^0x[0-9a-f]{64}$/.test(res.hash), 'gasless sell: relayer accepted and broadcast it', res.hash ?? res.error);
  check(await landed(2), 'gasless sell: landed');
  const netHype = (await bal(HYPE)) - hypeBefore;
  check(netHype >= sell.order.minOut && (await bal(COIN)) === coinNow - coinNow / 2n, 'gasless sell: account credited at least the signed minimum', `+${h(netHype)} HYPE (min ${h(sell.order.minOut)})`);
  let profit = (await pub.getBalance({ address: relayer.address })) - relayBefore;
  check(profit > 0n, 'gasless sell: the tip more than paid the relayer\'s gas', `relayer +${h(profit)} HYPE`);
  res = await post(relayBody(sell));
  check(res.status === 200 && res.done === true, 'relayer: the same message again is answered "already landed"');

  // gasless buy of a second listed coin
  const tipBuy = feeFor(info.gas.buy);
  relayBefore = await pub.getBalance({ address: relayer.address });
  const buyOther = await makeOrder({ tokenIn: HYPE, tokenOut: OTHER, amountIn: parseEther('1'), tip: tipBuy, submitter: relayer.address });
  res = await post(relayBody(buyOther));
  check(res.status === 200 && (await landed(3)), 'gasless buy: 1 HYPE -> a second Montra coin (2% tier)', buyOther.quote.label);
  const other = await bal(OTHER);
  check(other >= buyOther.order.minOut && other > 0n, 'gasless buy: the coin is credited to the account', `${Number(formatEther(other)).toFixed(0)} coin`);
  check((await pub.getBalance({ address: relayer.address })) > relayBefore, 'gasless buy: the tip more than paid the relayer\'s gas');

  // ---- gasless plain withdrawal (the vault's own fee slot)
  const fresh = privateKeyToAccount(generatePrivateKey()).address;
  {
    const nonce = await nonceOf();
    const fee = feeFor(info.gas.withdraw + info.gas.perEth + info.gas.perToken);
    const transfers = [{ token: HYPE, to: fresh, amount: parseEther('0.5') }, { token: OTHER, to: fresh, amount: other }];
    const nextKey = wots.keyHash(master, nonce + 1);
    const digest = wots.digestOf({ chainId: CHAIN, vault: VAULT, id, nonce, transfers, relayer: zeroAddress, fee, nextKey });
    const sig = wots.sign(master, nonce, digest);
    const body = { kind: 'withdraw', id, nonce: String(nonce), fee: String(fee), nextKey, sig, transfers: transfers.map(t => ({ ...t, amount: String(t.amount) })) };
    relayBefore = await pub.getBalance({ address: relayer.address });
    const before = await bal(HYPE);

    const bad = await post({ ...body, sig: [...sig.slice(0, 66), sig[0]] });
    check(bad.status === 422 && bad.reason === 'BadSignature', 'relayer refuses a tampered signature', bad.error);
    const moved = await post({ ...body, transfers: [{ ...body.transfers[0], to: user.address }, body.transfers[1]] });
    check(moved.status === 422 && moved.reason === 'BadSignature', 'relayer can not redirect a withdrawal: changing the recipient breaks the signature');

    res = await post(body);
    check(res.status === 200 && (await landed(nonce)), 'gasless WITHDRAWAL: relayer sent it', res.error ?? res.hash);
    check((await pub.getBalance({ address: fresh })) === parseEther('0.5') && (await erc(OTHER, fresh)) === other,
      'gasless withdrawal: 0.5 HYPE + all of the second coin arrived at a fresh address that never held gas');
    check(before - (await bal(HYPE)) === parseEther('0.5') + fee, 'gasless withdrawal: the account paid exactly the signed fee', `${h(fee)} HYPE`);
    profit = (await pub.getBalance({ address: relayer.address })) - relayBefore;
    check(profit > 0n, 'gasless withdrawal: the fee more than paid the gas', `relayer +${h(profit)} HYPE`);
  }

  // ---- what the relayer must refuse
  {
    const cheap = await makeOrder({ tokenIn: HYPE, tokenOut: COIN, amountIn: parseEther('0.2'), tip: 1n });
    res = await post(relayBody(cheap));
    check(res.status === 402 && BigInt(res.need) > 1n, 'relayer refuses a tip that does not cover the gas', res.error);
    await send({ address: SWAP, abi: bs.swapAbi, functionName: 'run', args: runArgs(cheap) });
    check(true, '...and the same signed order still works from a wallet (nobody depends on the relayer)');

    // a coin the relayer does not list, from a second account (its signed order is never sent anywhere)
    const sideMaster = wots.masterOf(wots.newPhrase());
    const side = { master: sideMaster, id: wots.accountId(sideMaster) };
    await send({ address: VAULT, abi: V, functionName: 'depositETH', args: [side.id], value: parseEther('0.3') });
    const unlisted = await makeOrder({ tokenIn: HYPE, tokenOut: UNLISTED, amountIn: parseEther('0.2'), tip: tipBuy, minOut: 1n, acct: side,
      submitter: relayer.address, route: montra(HYPE, UNLISTED) });
    res = await post(relayBody(unlisted));
    check(res.status === 403, 'relayer only swaps listed coins (any other coin goes through a wallet)', res.error);

    const far = await makeOrder({ tokenIn: HYPE, tokenOut: COIN, amountIn: parseEther('0.2'), tip: tipBuy, acct: side, submitter: relayer.address, deadlineIn: 7200,
      route: montra(HYPE, COIN), minOut: 1n });
    res = await post(relayBody(far));
    check(res.status === 400 && /deadline/.test(res.error), 'relayer refuses a deadline more than an hour away', res.error);

    const evil = await makeOrder({ tokenIn: HYPE, tokenOut: COIN, amountIn: parseEther('0.2'), tip: tipBuy, submitter: relayer.address });
    const otherRoute = montra(HYPE, OTHER);
    res = await post({ ...relayBody(evil), commands: otherRoute.commands, inputs: otherRoute.inputs });
    check(res.status === 422 && res.reason === 'BadRoute', 'relayer can not swap along another route', res.error);
    res = await post({ ...relayBody(evil), order: { ...relayBody(evil).order, minOut: '1' } });
    check(res.status === 422 && res.reason === 'BadSignature', 'relayer can not lower the minimum: the box address changes and the signature fails');
    res = await post({ ...relayBody(evil), order: { ...relayBody(evil).order, nonce: String(evil.order.nonce + 5) } });
    check(res.status === 400, 'relayer refuses a message for a key that is not current');
    res = await post(relayBody(evil));
    check(res.status === 200 && (await landed(evil.order.nonce)), '...the untouched order goes through');
  }

  // ---- an order the market walks away from
  {
    const n = await nonceOf();
    const before = await bal(HYPE);
    const o = await makeOrder({ tokenIn: HYPE, tokenOut: COIN, amountIn: parseEther('0.5'), tip: tipBuy, submitter: relayer.address, minOut: 10n ** 30n, route: montra(HYPE, COIN), deadlineIn: 120 });
    res = await post(relayBody(o));
    check(res.status === 422 && res.reason === 'TooLittle', 'price moved: relayer does not send, nothing is spent, the key is not burned', res.error);
    check((await nonceOf()) === n && (await bal(HYPE)) === before, '...account untouched');
    await rpc('evm_increaseTime', [200]);
    await rpc('evm_mine', []);
    relayBefore = await pub.getBalance({ address: relayer.address });
    res = await post(relayBody(o));
    check(res.status === 200 && (await landed(n)), 'after the deadline the SAME signature hands the funds back and frees the key');
    check((await bal(HYPE)) === before - tipBuy, '...all the HYPE is back in the account, less only the tip', `${h(before - tipBuy)} HYPE`);
    check((await pub.getBalance({ address: relayer.address })) > relayBefore, '...and the relayer was paid for the trip');
    const next = await makeOrder({ tokenIn: HYPE, tokenOut: COIN, amountIn: parseEther('0.1'), tip: tipBuy, submitter: relayer.address });
    res = await post(relayBody(next));
    check(res.status === 200 && (await landed(n + 1)), 'the account swaps again with its next key');
  }

  // ---- a coin order that expires: the relayer hands it back for free (a tip can only come out of HYPE)
  {
    const n = await nonceOf();
    const held = await bal(COIN);
    const o = await makeOrder({ tokenIn: COIN, tokenOut: HYPE, amountIn: held, tip: tipSell, submitter: relayer.address, minOut: 10n ** 30n, route: montra(COIN, HYPE), deadlineIn: 120 });
    await rpc('evm_increaseTime', [200]);
    await rpc('evm_mine', []);
    res = await post(relayBody(o));
    check(res.status === 200 && (await landed(n)) && (await bal(COIN)) === held, 'expired coin order: relayer hands the coin back at its own cost');
  }

  // ---- limits + bookkeeping
  {
    let limited = false;
    for (let i = 0; i < 60 && !limited; i++) limited = (await post({ kind: 'nope' })).status === 429;
    check(limited, 'relayer rate-limits a noisy caller');
    const stFinal = node('launch/swap.mjs', 'status', '--rpc', FORK, '--keys', keysDir);
    check(/swaps \d+/.test(stFinal.stdout), 'swap.mjs status: counts swaps and fees', stFinal.stdout.split('\n').find(l => l.includes('swaps'))?.trim());
    const col = node('launch/swap.mjs', 'collect', '--rpc', FORK, '--keys', keysDir);
    check(col.status === 0 && /nothing to collect/.test(col.stdout), 'swap.mjs collect: nothing owed, fees were paid as they came');
  }

  // ---- a wallet holding Montra coins: direct ERC-20 deposit, then the tripwire
  const armAmount = {};
  {
    for (const t of [COIN, OTHER]) {
      const route = montra(HYPE, t);
      await send({ address: ADDR.universalRouter, abi: UR, functionName: 'execute', args: [route.commands, route.inputs, BigInt((await now()) + 600)], value: parseEther('1') });
    }
    const have = await erc(COIN, user.address);
    check(have > 0n && (await erc(OTHER, user.address)) > 0n, 'a plain wallet bought two Montra coins through the same pools (outside the vault)');
    const part = have / 4n;
    const before = await bal(COIN);
    await send({ address: COIN, abi: ERC20, functionName: 'approve', args: [VAULT, part] });
    r = await send({ address: VAULT, abi: V, functionName: 'deposit', args: [id, COIN, part] });
    gasLog.depositToken = Number(r.gasUsed);
    check((await bal(COIN)) - before === part, 'vault deposit: a Montra coin deposited straight from a wallet is credited in full', `${r.gasUsed} gas`);
    armAmount[COIN] = await erc(COIN, user.address);
    armAmount[OTHER] = await erc(OTHER, user.address);
  }

  const tw = (functionName, args = []) => pub.readContract({ address: TRIP, abi: TW, functionName, args });
  const armedMaster = wots.masterOf(wots.newPhrase());
  const armedId = wots.accountId(armedMaster);
  {
    check(await reverts(() => pub.simulateContract({ address: TRIP, abi: TW, functionName: 'register', account: user, args: [armedId, [COIN]] })),
      'tripwire: register refuses an account that is not open yet');
    await send({ address: VAULT, abi: V, functionName: 'depositETH', args: [armedId], value: parseEther('0.001') });
    for (const t of [COIN, OTHER]) await send({ address: t, abi: ERC20, functionName: 'approve', args: [TRIP, maxUint256] });
    r = await send({ address: TRIP, abi: TW, functionName: 'register', args: [armedId, [COIN, OTHER]] });
    gasLog.tripwireArm = Number(r.gasUsed);
    check((await tw('accountOf', [user.address])) === armedId && (await tw('tokensOf', [user.address])).length === 2 && (await tw('memberCount')) === 1n,
      'TRIPWIRE ARM: the wallet named its account and approved two Montra coins', `${r.gasUsed} gas`);
    check((await tw('isTripped')) === false && await reverts(() => pub.simulateContract({ address: TRIP, abi: TW, functionName: 'escape', account: stranger, args: [user.address] })),
      'while armed nothing can move: escape reverts');
    const keeperOnce = () => execFileSync(process.execPath, [join(ROOT, 'launch', 'tripwire.mjs'), 'keeper', '--rpc', FORK, '--key', join(keysDir, 'relayer.key'), '--tripwire', TRIP, '--once'], { encoding: 'utf8' });
    let out = keeperOnce();
    check(!/escap|trip/i.test(out.split('\n').slice(1).join('\n')) && (await tw('trippedAt')) === 0n && (await erc(COIN, user.address)) === armAmount[COIN], 'keeper while armed: no trip, no escape');

    // FORK ONLY: give the canary address code, which on a real chain needs a signature from the canary key
    const canary = await tw('canary');
    check(((await pub.getCode({ address: canary })) ?? '0x') === '0x' && (await pub.getTransactionCount({ address: canary })) === 0, 'canary on Elysium today: no code, never sent a transaction', canary);
    await rpc('anvil_setCode', [canary, '0xef0100' + VAULT.slice(2).toLowerCase()]);
    check((await tw('isTripped')) === true, 'fork only: the canary is given code (what a delegation by a cracked key would leave)');
    out = keeperOnce();
    check((await tw('trippedAt')) > 0n, 'keeper tripped the wire');
    for (const t of [COIN, OTHER])
      check((await bal(t, armedId)) === armAmount[t] && (await erc(t, user.address)) === 0n, `escape: all of the wallet's ${t === COIN ? 'first' : 'second'} coin is now in its vault account`, `${Number(formatEther(armAmount[t])).toFixed(0)} coin`);
    check(!/escaping/.test(keeperOnce()), 'second keeper pass: nothing left to move');
  }

  // ---- only the phrase gets it out: one hash signature, submitted by an unrelated wallet
  {
    const out = privateKeyToAccount(generatePrivateKey()).address;
    const transfers = [{ token: COIN, to: out, amount: armAmount[COIN] }, { token: OTHER, to: out, amount: armAmount[OTHER] }, { token: HYPE, to: out, amount: parseEther('0.001') }];
    const nonce = await nonceOf(armedId);
    const nextKey = wots.keyHash(armedMaster, nonce + 1);
    const d = wots.digestOf({ chainId: CHAIN, vault: VAULT, id: armedId, nonce, transfers, relayer: zeroAddress, fee: 0n, nextKey });
    check(d === (await pub.readContract({ address: VAULT, abi: V, functionName: 'digest', args: [armedId, transfers, zeroAddress, 0n, nextKey] })), 'withdrawal digest: JS = vault');
    const sig = wots.sign(armedMaster, nonce, d);
    const wrongSig = wots.sign(master, 0, d); // another account's key
    check(await reverts(() => pub.simulateContract({ address: VAULT, abi: V, functionName: 'execute', account: stranger, args: [armedId, transfers, zeroAddress, 0n, nextKey, wrongSig] })),
      'withdrawal with another account\'s key reverts');
    r = await sendAs(stranger, { address: VAULT, abi: V, functionName: 'execute', args: [armedId, transfers, zeroAddress, 0n, nextKey, sig] });
    gasLog.withdraw3 = Number(r.gasUsed);
    check((await erc(COIN, out)) === armAmount[COIN] && (await erc(OTHER, out)) === armAmount[OTHER] && (await pub.getBalance({ address: out })) === parseEther('0.001'),
      'WITHDRAW: two coins + HYPE left the vault to a fresh address on one hash signature, sent by an unrelated wallet', `${r.gasUsed} gas`);
    check(await reverts(() => pub.simulateContract({ address: VAULT, abi: V, functionName: 'execute', account: stranger, args: [armedId, transfers, zeroAddress, 0n, nextKey, sig] })),
      'the same signature can not be used twice');
  }

  // ---- the launchpad: a hash-signed launch that goes through Montra's factory, dev bag straight into the vault
  {
    const lp = (...a) => node('launchpad/scripts/launchpad.mjs', ...a);
    const lpDep = lp('deploy', '--rpc', FORK, '--keys', keysDir, '--vault', VAULT, '--platform', platform);
    const LP = getAddress(JSON.parse(readFileSync(join(keysDir, 'launchpad-fork.json'), 'utf8')).launchpad);
    gasLog.deployLaunchpad = gasOf(lpDep.stdout);
    check(lpDep.status === 0 && !!LP, 'launchpad.mjs deploy: CerberusLaunchpad on the fork, pointed at Montra\'s factory', `${LP}  ${gasLog.deployLaunchpad} gas`);
    const entropy = generatePrivateKey(); // a throwaway creator identity
    const launchArgs = ['launch', '--rpc', FORK, '--keys', keysDir, '--entropy', entropy, '--leaf', '0', '--name', 'Fork Coin', '--symbol', 'FORK',
      '--metadata-uri', 'https://example.invalid/coin.json', '--dev-buy', '0.5', '--dev-vault', id];
    const l = lp(...launchArgs);
    const newCoin = l.stdout.match(/launched (0x[0-9a-fA-F]{40})/)?.[1];
    gasLog.launch = gasOf(l.stdout);
    check(l.status === 0 && !!newCoin, 'launchpad.mjs launch: XMSS-signed launch executed through Montra\'s factory', `${newCoin}  ${gasLog.launch} gas  ${l.stderr.trim()}`);
    const bag = await bal(newCoin);
    check(bag > 0n && (await erc(newCoin, LP)) === 0n, 'the 0.5 HYPE dev buy landed in the creator\'s vault account, nothing stayed in the launchpad', `${Number(formatEther(bag)).toFixed(0)} coin`);
    const twice = lp(...launchArgs);
    check(twice.status !== 0 && /already used/.test(twice.stderr), 'the same one-time key can not launch twice');
    const o = await makeOrder({ tokenIn: HYPE, tokenOut: newCoin, amountIn: parseEther('0.2') });
    await send({ address: SWAP, abi: bs.swapAbi, functionName: 'run', args: runArgs(o) });
    check((await bal(newCoin)) > bag, 'the freshly launched coin is bought inside the vault through its Montra pool');
    const lst = lp('status', '--rpc', FORK, '--keys', keysDir);
    check(lst.status === 0 && lst.stdout.includes(newCoin) && /coins 1/.test(lst.stdout), 'launchpad.mjs status lists the coin');
  }

  console.log(`\ngas on the fork: ${JSON.stringify(gasLog)}`);
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e.shortMessage ?? e.message);
  process.exitCode = 1;
} finally {
  stop();
  try { rmSync(keysDir, { recursive: true, force: true }); } catch {}
}
