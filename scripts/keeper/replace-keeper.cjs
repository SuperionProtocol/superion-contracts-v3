#!/usr/bin/env node
// SUPERION V3 - "REPLACE KEEPER" (petit robot de relance automatique), 2026-11-29.
// LOCAL PROTOTYPE. Not run against any public network. Not audited.
//
// What it does, every KEEPER_POLL_SECONDS:
//   1. looks at the most recent jobs (KEEPER_LOOKBACK_JOBS) that are in a dispute vote (status Disputed, phase Voting);
//   2. if a replacement VRF answer is ready -> calls seatReplacement(jobId);
//   3. else, for every seated juror who has not committed (memberVote == 1) and whose response window is over
//      -> calls replaceAbsent(jobId, seat). An expired replacement request (VRF answer never came) is retried the same way.
//   Every transaction is first SIMULATED (eth_call). The contract is the only judge: if the simulation reverts
//   (too early, too late, limit reached, pool exhausted, paused...), nothing is sent.
//
// Configuration (environment variables ONLY; nothing is read from files, nothing secret is ever printed):
//   KEEPER_RPC_URL            RPC endpoint (required). Only its host is logged.
//   KEEPER_MARKET             market address (required).
//   KEEPER_PRIVATE_KEY        hot key paying the gas (required unless dry-run). Never logged. Holds only a little ETH.
//   KEEPER_DRY_RUN=1          or --dry-run: simulate and log what would be sent; send nothing. Also forced when no key.
//   KEEPER_ALLOWED_CHAIN_IDS  comma list of chain ids the bot may run on. Default "31337" (local Hardhat only).
//   KEEPER_POLL_SECONDS       default 60.   --once: one pass then exit (cron style).
//   KEEPER_LOOKBACK_JOBS      default 500 (how many recent job ids are scanned).
//   KEEPER_MAX_GAS_GWEI       optional: do not send while the network gas price is above this.
'use strict';
const { ethers } = require('ethers');

// Exact ABI fragments, extracted from the compiled artifacts (scripts/keeper/keeper-abi.json), custom errors included.
const ABI = require('./keeper-abi.json');
const MARKET_ABI = ABI.market, ENGINE_ABI = ABI.engine;
const STATUS_DISPUTED = 4n, PHASE_VOTING = 2n, VOTE_SEATED = 1n, DRAW_READY = 2n;

function log(event, data = {}) {
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), event, ...data }, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) + '\n');
}
function hostOnly(url) { try { return new URL(url).host; } catch { return '(invalid url)'; } }
function short(e) { return (e && (e.shortMessage || e.reason || e.code || e.message || String(e))).toString().slice(0, 160); }

function config(argv = process.argv.slice(2), env = process.env) {
  const c = {
    rpc: env.KEEPER_RPC_URL,
    market: env.KEEPER_MARKET,
    key: env.KEEPER_PRIVATE_KEY || '',
    dryRun: argv.includes('--dry-run') || env.KEEPER_DRY_RUN === '1',
    once: argv.includes('--once'),
    allowed: (env.KEEPER_ALLOWED_CHAIN_IDS || '31337').split(',').map((s) => BigInt(s.trim())),
    poll: Number(env.KEEPER_POLL_SECONDS || 60),
    lookback: BigInt(env.KEEPER_LOOKBACK_JOBS || 500),
    maxGasGwei: env.KEEPER_MAX_GAS_GWEI ? Number(env.KEEPER_MAX_GAS_GWEI) : null,
  };
  if (!c.rpc) throw Error('KEEPER_RPC_URL missing');
  if (!c.market || !ethers.isAddress(c.market)) throw Error('KEEPER_MARKET missing or not an address');
  if (!c.key) c.dryRun = true;
  return c;
}

async function connect(c) {
  const provider = new ethers.JsonRpcProvider(c.rpc);
  const { chainId } = await provider.getNetwork();
  if (!c.allowed.includes(chainId)) throw Error(`chain ${chainId} not in KEEPER_ALLOWED_CHAIN_IDS (default: 31337 local only)`);
  let wallet = null;
  if (c.key) { wallet = new ethers.Wallet(c.key, provider); }
  c.key = undefined; // keep the secret out of every later object / log
  const runner = wallet || provider;
  const market = new ethers.Contract(c.market, MARKET_ABI, runner);
  if ((await provider.getCode(c.market)) === '0x') throw Error('no contract at KEEPER_MARKET');
  const engine = new ethers.Contract(await market.drawEngine(), ENGINE_ABI, provider);
  log('start', { chainId, rpcHost: hostOnly(c.rpc), market: c.market, keeper: wallet ? wallet.address : null, dryRun: c.dryRun, lookback: c.lookback, pollSeconds: c.poll });
  return { provider, wallet, market, engine, chainId };
}

// Simulate, then send (or only log in dry-run). Returns a short record.
async function act(k, c, label, jobId, fn, args) {
  try {
    const gas = await k.market[fn].estimateGas(...args, k.wallet ? { from: k.wallet.address } : {}); // eth_call + gas estimate: reverts if the contract says no
    if (c.dryRun) { log('would-send', { action: label, jobId, args, gasEstimate: gas }); return { action: label, jobId, sent: false, gas }; }
    if (c.maxGasGwei !== null) {
      const fee = await k.provider.getFeeData();
      const gp = fee.maxFeePerGas ?? fee.gasPrice;
      if (gp !== null && gp > ethers.parseUnits(String(c.maxGasGwei), 'gwei')) { log('skip-gas-price', { action: label, jobId, gasPriceGwei: ethers.formatUnits(gp, 'gwei') }); return null; }
    }
    const tx = await k.market[fn](...args, { gasLimit: (gas * 12n) / 10n });
    const rc = await tx.wait();
    log('sent', { action: label, jobId, args, tx: rc.hash, status: rc.status, gasUsed: rc.gasUsed });
    return { action: label, jobId, sent: true, tx: rc.hash, gasUsed: rc.gasUsed, status: rc.status };
  } catch (e) {
    log('not-now', { action: label, jobId, args, why: short(e) }); // normal: too early / too late / nothing to do
    return null;
  }
}

async function tick(k, c) {
  const done = [];
  if (await k.market.paused()) { log('paused'); return done; }
  const now = BigInt((await k.provider.getBlock('latest')).timestamp); // pre-filter only; the contract uses its active clock
  const next = await k.market.nextJobId();
  const from = next > c.lookback ? next - c.lookback : 1n;
  for (let id = next - 1n; id >= from && id >= 1n; id--) {
    const j = await k.market.jobs(id);
    if (j.status !== STATUS_DISPUTED) continue;
    const d = await k.market.disputes(id);
    if (d.phase !== PHASE_VOTING) continue;
    const p = await k.market.replacements(id);
    if (p.fillBy !== 0n) {
      const s = await k.engine.status(id, p.key);
      if (s.state === DRAW_READY) { const r = await act(k, c, 'seatReplacement', id, 'seatReplacement', [id]); if (r) done.push(r); continue; }
      if (now <= p.fillBy) continue; // VRF answer still on its way: wait
      // expired request: fall through, replaceAbsent retries it (the contract closes the old draw)
    }
    const committee = await k.market.committeeOf(id);
    for (let seat = 0; seat < committee.length; seat++) {
      const v = committee[seat];
      if ((await k.market.memberVote(id, v)) !== VOTE_SEATED) continue;
      if (now < (await k.market.seatDeadline(id, v))) continue;
      const r = await act(k, c, 'replaceAbsent', id, 'replaceAbsent', [id, BigInt(seat)]);
      if (r) { done.push(r); break; } // one pending replacement per dispute
    }
  }
  return done;
}

async function main() {
  const c = config();
  const k = await connect(c);
  for (;;) {
    try { const r = await tick(k, c); log('tick', { actions: r.length }); } catch (e) { log('tick-error', { why: short(e) }); }
    if (c.once) break;
    await new Promise((res) => setTimeout(res, c.poll * 1000));
  }
}

if (require.main === module) main().catch((e) => { log('fatal', { why: short(e) }); process.exit(1); });
module.exports = { config, connect, tick, MARKET_ABI };
