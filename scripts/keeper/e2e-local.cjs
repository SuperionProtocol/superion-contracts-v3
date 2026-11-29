// END-TO-END TEST OF THE REPLACE KEEPER on a LOCAL Hardhat node (chain 31337) ONLY.
// Run:  npx hardhat node   (other terminal)   then   npx hardhat run --network localhost scripts/keeper/e2e-local.cjs
// dispute -> absent juror -> keeper (separate node process) replaces -> VRF answer (local mock playing Chainlink)
// -> keeper seats the newcomer -> votes -> dispute resolves. Also: dry-run sends nothing, expired VRF retried,
// refusal on a non-allowed chain, no secret in the keeper output. Nothing here can reach a public network.
const { ethers, network } = require('hardhat');
const { execFileSync, spawnSync } = require('child_process');
const path = require('path'), fs = require('fs');
const { MARKETPLACE_V3_PARAMS_TESTNET: P0 } = require('../v3/config.cjs');
const S = ethers.parseEther, abi = ethers.AbiCoder.defaultAbiCoder();
const BOT = path.join(__dirname, 'replace-keeper.cjs');
const RPC = 'http://127.0.0.1:8545';
const out = { warning: 'LOCAL Hardhat node 31337 only; VRF = local mock playing Chainlink; nothing deployed on any public network', steps: [] };
const step = (name, data = {}) => { out.steps.push({ name, ...data }); console.log('-', name, JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v))); };
const check = (cond, msg) => { if (!cond) throw Error('CHECK FAILED: ' + msg); };
const inc = async (s) => { await network.provider.send('evm_increaseTime', [Number(s)]); await network.provider.send('evm_mine'); };
const now = async () => BigInt((await ethers.provider.getBlock('latest')).timestamp);

let KEY; // local Hardhat node dev key (public test mnemonic); passed to the keeper ONLY through its environment, never printed
function bot(args, extraEnv = {}) {
  const env = { PATH: process.env.PATH, KEEPER_RPC_URL: RPC, KEEPER_MARKET: out.market, KEEPER_PRIVATE_KEY: KEY, KEEPER_ALLOWED_CHAIN_IDS: '31337', ...extraEnv };
  const r = spawnSync('node', [BOT, '--once', ...args], { env, encoding: 'utf8' });
  const text = (r.stdout || '') + (r.stderr || '');
  check(!text.includes(KEY.slice(2)), 'keeper output must never contain the private key');
  const lines = (r.stdout || '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { code: r.status, lines, actions: lines.filter((l) => l.event === 'sent' || l.event === 'would-send') };
}

async function main() {
  check(network.name === 'localhost' && (await ethers.provider.getNetwork()).chainId === 31337n, 'LOCAL ONLY (localhost, chain 31337)');
  const all = await ethers.getSigners();
  const [admin, creator, provider, challenger, treasury, arbiter] = all, vs = all.slice(7, 17), keeper = all[18];
  KEY = ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/18").privateKey;
  check(new ethers.Wallet(KEY).address === keeper.address, 'keeper key matches the local dev account #18');

  // Production rule (Mensur 29 Nov 14:40): 2 h response window, commit window 4 h (= 2 x response window, recommended).
  const P = { ...P0, responseWindow: 7200, voteCommitWindow: 4 * 3600, voteRevealWindow: 3600 };
  const token = await (await ethers.getContractFactory('SuperionToken')).deploy(admin.address);
  const staking = await (await ethers.getContractFactory('SuperionStakingV2')).deploy(await token.getAddress(), admin.address, 60);
  const mock = await (await ethers.getContractFactory('LocalVrfCoordinatorMock')).deploy();
  const sub = await mock.nextSubscription(); await mock.createSubscription(); await mock.fundSubscription(sub, 10000);
  const vrf = { coordinator: await mock.getAddress(), subscriptionId: sub, keyHash: ethers.id('LOCAL_ONLY_NOT_A_NETWORK_KEYHASH'), confirmations: 3, callbackGasLimit: Number(require('../../helpers/vrf-config.cjs').BASE_SEPOLIA_PLANNED.callbackGasLimit), nativePayment: false };
  const seats = await (await ethers.getContractFactory('SuperionMarketV3Seats')).deploy();
  const n = await ethers.provider.getTransactionCount(admin.address);
  const fd = await (await ethers.getContractFactory('SuperionFeeDistributor')).deploy(ethers.getCreateAddress({ from: admin.address, nonce: n + 1 }), await token.getAddress(), await staking.getAddress());
  const market = await (await ethers.getContractFactory('SuperionJobMarketplaceV3')).deploy(await token.getAddress(), await staking.getAddress(), admin.address, admin.address, arbiter.address, treasury.address, P, vrf, await fd.getAddress(), await seats.getAddress());
  await mock.addConsumer(sub, await market.drawEngine());
  await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
  for (const a of [creator, provider, challenger, ...vs]) {
    await token.transfer(a.address, S('100000')); await token.connect(a).approve(await staking.getAddress(), ethers.MaxUint256); await token.connect(a).approve(await market.getAddress(), ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S('20000'));
  for (const a of vs) { await staking.connect(a).stake(S('10000')); await market.connect(a).registerVerifier(); }
  out.market = await market.getAddress();
  const engine = await ethers.getContractAt('FrozenVrfDraw', await market.drawEngine());
  step('deployed locally', { market: out.market, responseWindow: P.responseWindow, commitWindow: P.voteCommitWindow, keeper: keeper.address });

  const sign = (a) => ethers.getSigner(a);
  const hash = (v, who, id) => ethers.keccak256(abi.encode(['bool', 'bytes32', 'address', 'uint256'], [v, ethers.id('s-' + who), who, id]));
  const commit = async (id, who, v) => market.connect(await sign(who)).commitVote(id, hash(v, who, id)).then((t) => t.wait());
  const reveal = async (id, who, v) => market.connect(await sign(who)).revealVote(id, v, ethers.id('s-' + who)).then((t) => t.wait());
  const fulfillKey = async (id, key, word) => { const s = await engine.status(id, key); check(s.state === 1n, 'VRF request pending for key ' + key); await (await mock.fulfill(s.requestId, word)).wait(); };
  async function newDispute(label) {
    const id = await market.nextJobId();
    await market.connect(creator).createJob(S('1000'), 3600, label); await market.connect(provider).assignJob(id); await market.connect(provider).submitResult(id, 'result');
    await market.connect(challenger).challengeJob(id, ethers.id('c-' + id)); await network.provider.send('evm_mine');
    await fulfillKey(id, 0n, 42n); await (await market.drawCommittee(id)).wait();
    return { id, c: Array.from(await market.committeeOf(id)), t0: await now() };
  }

  // ---------------- Scenario A: full flow
  const A = await newDispute('e2e-A');
  await commit(A.id, A.c[0], true); await commit(A.id, A.c[1], true); // A.c[2] never answers
  const absentBond = (await market.verifiers(A.c[2])).bond;
  let r = bot([]); check(r.code === 0 && r.actions.length === 0, 'too early: keeper does nothing'); step('A1 keeper before 2 h: nothing to do', { actions: 0 });
  await inc(7201);
  r = bot(['--dry-run']); check(r.actions.length === 1 && r.actions[0].event === 'would-send' && r.actions[0].action === 'replaceAbsent', 'dry-run proposes replaceAbsent');
  check((await market.replacements(A.id)).fillBy === 0n, 'dry-run sent nothing'); step('A2 dry-run after 2 h: would replace seat 2, nothing sent', { gasEstimate: r.actions[0].gasEstimate });
  r = bot([]); check(r.actions.length === 1 && r.actions[0].event === 'sent' && r.actions[0].status === 1, 'replaceAbsent sent');
  const pA = await market.replacements(A.id); check(pA.fillBy !== 0n && pA.seat === 2n, 'replacement pending for seat 2');
  step('A3 keeper sends replaceAbsent', { tx: r.actions[0].tx, gasUsed: r.actions[0].gasUsed, drawKey: pA.key });
  r = bot([]); check(r.actions.length === 0, 'waits for the VRF answer'); step('A4 keeper waits while the VRF answer is on its way');
  await fulfillKey(A.id, pA.key, 7n); step('A5 local mock plays Chainlink: VRF answer delivered');
  r = bot([]); check(r.actions.length === 1 && r.actions[0].action === 'seatReplacement' && r.actions[0].status === 1, 'seatReplacement sent');
  const cA = Array.from(await market.committeeOf(A.id)), newcomer = cA[2];
  check(newcomer !== A.c[2] && !A.c.includes(newcomer), 'a new verifier sits in seat 2');
  step('A6 keeper sends seatReplacement', { tx: r.actions[0].tx, gasUsed: r.actions[0].gasUsed, absent: A.c[2], newcomer });
  await commit(A.id, newcomer, true);
  let rd = await market.rounds(A.id, 0); await inc(rd.commitDeadline - (await now()) + 1n);
  for (const a of [A.c[0], A.c[1], newcomer]) await reveal(A.id, a, true);
  await (await market.resolveDispute(A.id)).wait();
  await inc((await market.effectiveProtectedDeadline(A.id)) - (await now()) + 1n);
  const rcF = await (await market.finalizeDispute(A.id)).wait();
  const paid = rcF.logs.flatMap((l) => { try { const e = market.interface.parseLog(l); return e?.name === 'VerifierFeePaid' ? [e.args.verifier] : []; } catch { return []; } });
  const pen = rcF.logs.filter((l) => { try { return market.interface.parseLog(l)?.name === 'VerifierPenalized'; } catch { return false; } });
  check((await market.jobs(A.id)).status === 5n, 'job Finalized (provider paid)');
  check(paid.length === 3 && paid.includes(newcomer) && !paid.includes(A.c[2]), 'voters paid, absent not paid');
  check(pen.length === 0 && (await market.verifiers(A.c[2])).bond === absentBond, 'absent juror not penalized');
  step('A7 dispute resolved: provider paid, 3 voters paid (newcomer included), absent juror unpaid and not penalized', { status: 'Finalized', paid, absentBondUnchanged: absentBond });

  // ---------------- Scenario B: the VRF answer never comes -> keeper retries after expiry
  const B = await newDispute('e2e-B');
  await commit(B.id, B.c[0], false); await commit(B.id, B.c[1], false);
  await inc(7201);
  r = bot([]); check(r.actions.length === 1 && r.actions[0].action === 'replaceAbsent', 'B first request'); const k1 = (await market.replacements(B.id)).key;
  step('B1 keeper sends replaceAbsent; the VRF answer is lost', { drawKey: k1 });
  await inc(7201); // fillBy (2 h) passes without an answer
  r = bot([]); check(r.actions.length === 1 && r.actions[0].action === 'replaceAbsent' && r.actions[0].status === 1, 'B retry after expiry'); const k2 = (await market.replacements(B.id)).key;
  check(k2 !== k1, 'new draw key'); check((await engine.status(B.id, k1)).state === 5n, 'old draw closed (locks released)');
  step('B2 keeper retries after expiry: old draw closed, new draw requested', { oldKey: k1, newKey: k2 });
  await fulfillKey(B.id, k2, 11n);
  r = bot([]); check(r.actions.length === 1 && r.actions[0].action === 'seatReplacement', 'B seated');
  const nB = Array.from(await market.committeeOf(B.id))[2]; await commit(B.id, nB, false);
  rd = await market.rounds(B.id, 0); await inc(rd.commitDeadline - (await now()) + 1n);
  for (const a of [B.c[0], B.c[1], nB]) await reveal(B.id, a, false);
  await (await market.resolveDispute(B.id)).wait(); await inc((await market.effectiveProtectedDeadline(B.id)) - (await now()) + 1n);
  await (await market.finalizeDispute(B.id)).wait(); check((await market.jobs(B.id)).status === 6n, 'job B Refunded');
  step('B3 newcomer seated, votes; dispute resolved (creator refunded)', { newcomer: nB, status: 'Refunded' });

  // ---------------- Scenario C: safety checks
  r = bot([], { KEEPER_ALLOWED_CHAIN_IDS: '8453,84532' }); check(r.code === 1 && r.lines.some((l) => l.event === 'fatal' && /not in KEEPER_ALLOWED_CHAIN_IDS/.test(l.why)), 'refuses a non-allowed chain');
  step('C1 keeper refuses to run when the chain is not explicitly allowed (default: 31337 only)');
  r = bot([], { KEEPER_PRIVATE_KEY: '' }); check(r.lines.find((l) => l.event === 'start').dryRun === true, 'no key => dry-run');
  step('C2 no key => dry-run forced; the private key never appears in any keeper output (checked on every run)');
  await (await market.pause()).wait(); r = bot([]); check(r.lines.some((l) => l.event === 'paused') && r.actions.length === 0, 'paused => nothing'); await (await market.unpause()).wait();
  step('C3 market paused => keeper does nothing');

  out.result = 'ALL CHECKS PASSED';
  fs.mkdirSync('logs', { recursive: true });
  fs.writeFileSync('logs/keeper-e2e-2026-11-29.json', JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  console.log(out.result);
}
main().catch((e) => { console.error(e); process.exit(1); });
