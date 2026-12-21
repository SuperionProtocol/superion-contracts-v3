// FREEZE-2026-12-01 — LOCAL ONLY (Hardhat 31337). The four protections asked by Mensur on 1 Dec 2026 before freezing V3:
//   A. bounded pause (14-day episode max, permissionless unpauseIfExpired, 2-day grace before a new episode);
//   B. arbiter safety exit (emergencyRelease after 30 days of ACTIVE time in Phase.Arbitration);
//   C. pull fallback for payouts (USDC blacklisted by Circle cannot block a settlement, refund or fee split);
//   D. fee split aligned on the latest decision (26 Nov 2026: 10 % = 5 % company / 2.5 % verifiers / 2 % stakers / 0.5 % burn).
// VRF is the existing local mock (no proof). Nothing is deployed anywhere. NOT an audit.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const C = require("../scripts/v3/config.cjs");
const P0 = C.MARKETPLACE_V3_PARAMS_TESTNET, PF = C.MARKETPLACE_V3_PARAMS_FEES_2026_11_26, PM = C.MARKETPLACE_V3_PARAMS_MAINNET_PROPOSAL;

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const SPU = 10n ** 12n;
const DAY = 86400n;
const Status = { Open: 1n, Assigned: 2n, Completed: 3n, Disputed: 4n, Finalized: 5n, Refunded: 6n, Cancelled: 7n };
const Phase = { Draw: 1n, Voting: 2n, Decided: 3n, Done: 4n, Arbitration: 5n };

async function deploy(params, nVerifiers, verifierBond) {
  const all = await ethers.getSigners();
  const [admin, creator, provider, challenger, treasury, outsider] = all;
  const vs = all.slice(6, 6 + nVerifiers);
  const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
  const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
  // admin = DEFAULT_ADMIN + PAUSER + ARBITER in this local fixture (production: Timelock / Safe / Safe)
  const market = await (await legacyFactory()).deploy(await token.getAddress(), await staking.getAddress(), admin.address, admin.address, admin.address, treasury.address, params);
  await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
  const fd = await ethers.getContractAt("SuperionFeeDistributor", await market.feeDistributor());
  const terms = await ethers.getContractAt("MissionTerms", await market.terms());
  const seats = await ethers.getContractAt("SuperionMarketV3Seats", await market.seatModule());
  const usdc = await (await ethers.getContractFactory("MockUSDCBlacklist")).deploy();
  await market.setPaymentToken(await usdc.getAddress(), true, U(1000000), SPU);
  const mAddr = await market.getAddress(), stAddr = await staking.getAddress();
  for (const a of [creator, provider, challenger, outsider, ...vs]) {
    await token.transfer(a.address, S(200000));
    await token.connect(a).approve(stAddr, ethers.MaxUint256);
    await token.connect(a).approve(mAddr, ethers.MaxUint256);
    await usdc.mint(a.address, U(1000000));
    await usdc.connect(a).approve(mAddr, ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S(50000));
  for (const v of vs) { await staking.connect(v).stake(verifierBond); await market.connect(v).registerVerifierWithStake(verifierBond); }
  return { admin, creator, provider, challenger, treasury, outsider, vs, token, staking, market, fd, terms, seats, usdc };
}
const fx3 = () => deploy(P0, 3, S(1000));      // historical test fixture (5 % fee)
const fxFees = () => deploy(PF, 3, S(1000));   // 26 Nov split, short testnet windows
const fxMainnet = () => deploy(PM, 1, S(10000)); // mainnet proposal (aligned fees, windows in days)

async function job(f, tok, amount, submit = true) {
  const id = await f.market.nextJobId();
  if (tok) await f.market.connect(f.creator).createJobWithToken(await tok.getAddress(), amount, 3600, "ipfs://job-" + id);
  else await f.market.connect(f.creator).createJob(amount, 3600, "ipfs://job-" + id);
  await f.market.connect(f.provider).assignJob(id);
  if (submit) await f.market.connect(f.provider).submitResult(id, "ipfs://res-" + id);
  return id;
}
async function pastWindow(f, id) {
  const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
  if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
}
const commitOf = (v, sl, voter, id) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [v, sl, voter, id]));
/** answers[i]: true/false = commit+reveal, "c" = commit only (never reveals), null = does nothing */
async function vote(f, id, answers) {
  const c = Array.from(await f.market.committeeOf(id)), d = await f.market.disputes(id), r = await f.market.rounds(id, d.round);
  const sl = (i) => ethers.id("s" + id + "-" + d.round + "-" + i);
  for (let i = 0; i < c.length; i++) if (answers[i] !== null)
    await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(answers[i] === "c" ? true : answers[i], sl(i), c[i], id));
  await time.increaseTo(r.commitDeadline + 1n);
  for (let i = 0; i < c.length; i++) if (answers[i] === true || answers[i] === false)
    await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, answers[i], sl(i));
  if (answers.some((a) => a === null || a === "c")) await time.increaseTo(r.revealDeadline + 1n);
  return c;
}
async function challengeAndSeat(f, id, inToken = false) {
  if (inToken) await f.market.connect(f.challenger).challengeJobInPaymentToken(id, ethers.id("c" + id));
  else await f.market.connect(f.challenger).challengeJob(id, ethers.id("c" + id));
  await mine(1);
  await legacyDraw(f.market, id);
  return Array.from(await f.market.committeeOf(id));
}

describe("FREEZE-2026-12-01 A. Bounded pause (max 14 days, permissionless expiry, 2-day grace)", function () {
  it("constants are fixed on the module (14 d / 2 d / 30 d) and the module cannot be called directly", async function () {
    const f = await loadFixture(fx3);
    expect(await f.seats.MAX_PAUSE_DURATION()).to.equal(14n * DAY);
    expect(await f.seats.PAUSE_COOLDOWN()).to.equal(2n * DAY);
    expect(await f.seats.ARBITER_TIMEOUT()).to.equal(30n * DAY);
    for (const call of [() => f.seats.pause(), () => f.seats.unpause(), () => f.seats.unpauseIfExpired(),
      () => f.seats.withdraw(f.usdc.target), () => f.seats.emergencyRelease(1), () => f.seats.exitVerifier(),
      () => f.seats.setPaymentToken(f.usdc.target, true, 1, 1)])
      await expect(call()).to.be.revertedWithCustomError(f.seats, "NotAllowed");
  });

  it("only PAUSER_ROLE pauses/unpauses; anyone can unpause at exactly 14 days, not one second earlier", async function () {
    const f = await loadFixture(fx3);
    await expect(f.market.connect(f.outsider).unpauseIfExpired()).to.be.revertedWithCustomError(f.market, "ExpectedPause");
    await expect(f.market.connect(f.outsider).pause()).to.be.revertedWithCustomError(f.market, "AccessControlUnauthorizedAccount")
      .withArgs(f.outsider.address, ethers.id("PAUSER_ROLE"));
    await expect(f.market.pause()).to.emit(f.market, "Paused").withArgs(f.admin.address);
    const t0 = BigInt(await time.latest());
    expect(await f.market.paused()).to.equal(true);
    expect(await f.market.pauseEpisodeStart()).to.equal(t0);
    await expect(f.market.pause()).to.be.revertedWithCustomError(f.market, "EnforcedPause");
    await expect(f.market.connect(f.outsider).unpause()).to.be.revertedWithCustomError(f.market, "AccessControlUnauthorizedAccount");
    await time.setNextBlockTimestamp(t0 + 14n * DAY - 1n);
    await expect(f.market.connect(f.outsider).unpauseIfExpired()).to.be.revertedWithCustomError(f.market, "TooEarly");
    await time.setNextBlockTimestamp(t0 + 14n * DAY);
    await expect(f.market.connect(f.outsider).unpauseIfExpired())
      .to.emit(f.market, "PauseExpired").withArgs(f.outsider.address, t0)
      .and.to.emit(f.market, "Unpaused").withArgs(f.outsider.address);
    expect(await f.market.paused()).to.equal(false);
    expect(await f.market.lastUnpause()).to.equal(t0 + 14n * DAY);
  });

  it("COOLDOWN: after a full episode no new pause for 2 days (boundary exact); then a fresh 14-day episode starts", async function () {
    const f = await loadFixture(fx3);
    await f.market.pause();
    const t0 = BigInt(await time.latest());
    await time.setNextBlockTimestamp(t0 + 14n * DAY);
    await f.market.connect(f.outsider).unpauseIfExpired();
    const u = await f.market.lastUnpause();
    await expect(f.market.pause()).to.be.revertedWithCustomError(f.market, "PauseCooldown");
    await time.setNextBlockTimestamp(u + 2n * DAY - 1n);
    await expect(f.market.pause()).to.be.revertedWithCustomError(f.market, "PauseCooldown");
    await time.setNextBlockTimestamp(u + 2n * DAY);
    await f.market.pause();
    expect(await f.market.pauseEpisodeStart()).to.equal(u + 2n * DAY); // fresh episode
    await time.setNextBlockTimestamp(u + 16n * DAY - 1n);
    await expect(f.market.connect(f.outsider).unpauseIfExpired()).to.be.revertedWithCustomError(f.market, "TooEarly");
    await time.setNextBlockTimestamp(u + 16n * DAY);
    await f.market.connect(f.outsider).unpauseIfExpired();
  });

  it("NO RESET BY TOGGLING: unpause + immediate re-pause continues the same episode; it still ends 14 days after the FIRST pause", async function () {
    const f = await loadFixture(fx3);
    await f.market.pause();
    const t0 = BigInt(await time.latest());
    await time.increase(13n * DAY);
    await f.market.unpause();
    await time.increase(3600);
    await f.market.pause(); // allowed: within the episode, 14 days not reached yet
    expect(await f.market.pauseEpisodeStart()).to.equal(t0);
    await time.setNextBlockTimestamp(t0 + 14n * DAY);
    await f.market.connect(f.outsider).unpauseIfExpired(); // this pause only lasted ~1 day, the episode 14
    await expect(f.market.pause()).to.be.revertedWithCustomError(f.market, "PauseCooldown");
    // pauser-side unpause also counts as the end of a pause for the grace rule
    await time.increase(2n * DAY);
    await f.market.pause(); await f.market.unpause();
    await f.market.pause(); // short cycles inside an episode keep working exactly as before
    expect(await f.market.paused()).to.equal(true);
  });

  it("frozen protected clock survives an expired pause: the challenge right is intact after unpauseIfExpired; a new pause is refused during the grace window", async function () {
    const f = await loadFixture(fx3);
    const id = await job(f, null, S(1000));
    await f.market.pause();
    const before = (await f.market.effectiveProtectedDeadline(id)) - BigInt(await time.latest());
    await time.increase(14n * DAY);
    await expect(f.market.connect(f.creator).challengeJob(id, ethers.id("x"))).to.be.revertedWithCustomError(f.market, "EnforcedPause");
    await f.market.connect(f.outsider).unpauseIfExpired();
    const after = (await f.market.effectiveProtectedDeadline(id)) - BigInt(await time.latest());
    expect(after).to.equal(before);
    await expect(f.market.pause()).to.be.revertedWithCustomError(f.market, "PauseCooldown");
    await f.market.connect(f.creator).challengeJob(id, ethers.id("x"));
    expect((await f.market.jobs(id)).status).to.equal(Status.Disputed);
  });

  it("while paused, pull withdrawals and finalization of already-expired windows still work (funds never frozen by the pause itself)", async function () {
    const f = await loadFixture(fxFees);
    const id = await job(f, f.usdc, U(1000));
    await pastWindow(f, id);
    await f.usdc.blacklist(f.provider.address);
    await f.market.finalizeJob(id);
    await f.usdc.unBlacklist(f.provider.address);
    await f.market.pause();
    await expect(f.market.connect(f.provider).withdraw(f.usdc.target)).to.emit(f.market, "Withdrawn").withArgs(f.usdc.target, f.provider.address, U(1100));
  });
});

describe("FREEZE-2026-12-01 B. Arbiter safety exit (30 days of active time in Phase.Arbitration)", function () {
  async function noMajorityArbitration(f) {
    const id = await job(f, null, S(1000));
    const c = await challengeAndSeat(f, id);
    await vote(f, id, [true, false, "c"]); // 1 valid, 1 invalid, 1 commit-without-reveal: no majority of 3
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
    await f.market.connect(f.outsider).resolveStale(id);
    expect((await f.market.disputes(id)).phase).to.equal(Phase.Arbitration);
    return { id, c };
  }

  it("ROUND 0 (no majority): before 30 days -> TooEarly; after -> provider is paid (F2) and a withheld reveal pays the configured penalty", async function () {
    const f = await loadFixture(fx3);
    const { id, c } = await noMajorityArbitration(f);
    const since = await f.market.arbitrationSince(id);
    expect(since).to.equal(BigInt(await time.latest())); // active clock == wall clock (no pause yet)
    const d = await f.market.disputes(id), j = await f.market.jobs(id);
    const bal = async (a) => f.token.balanceOf(a);
    const b0 = { creator: await bal(f.creator), provider: await bal(f.provider), ch: await bal(f.challenger), v0: await bal(c[0]), v1: await bal(c[1]), v2: await bal(c[2]),
      locked: await f.staking.lockedStake(f.provider.address), bond2: (await f.market.verifiers(c[2])).bond, mkt: await bal(f.market.target),
      treasury: await bal(f.treasury), supply: await f.token.totalSupply() };
    await time.setNextBlockTimestamp(since + 30n * DAY);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "TooEarly");
    await time.setNextBlockTimestamp(since + 30n * DAY + 1n);
    // F2: 1 000 SUPER job, 5 % fee. Two revealing jurors take their vote fee from the bond; the remainder goes to the
    // provider, not the challenger. Creator is not refunded. Fee split stays 25 treasury + 15 stakers + 10 burn.
    // LIVENESS-2026-12-14: the juror who committed and did not reveal pays noRevealPenaltyBps (here 10 %) of the
    // duty penalty. That slash is burned on top of the fee burn. The provider's stake is still unlocked, not slashed.
    const payout = S(950), fee = S(50), bondLeft = d.bond - 2n * d.voteFee;
    const nr = (d.penalty * 1000n) / 10000n;
    await expect(f.market.connect(f.outsider).emergencyRelease(id))
      .to.emit(f.market, "ArbiterTimedOut").withArgs(id, 0, false)
      .and.to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, payout, fee, S(10), S(15))
      .and.to.emit(f.market, "VerifierAbsent").withArgs(id, c[2]);
    const jj = await f.market.jobs(id), dd = await f.market.disputes(id);
    expect(jj.status).to.equal(Status.Finalized); expect(dd.phase).to.equal(Phase.Done);
    expect(jj.budget).to.equal(0n); expect(jj.lockedStake).to.equal(0n); expect(dd.bond).to.equal(0n);
    expect((await bal(f.creator)) - b0.creator).to.equal(0n);
    expect((await bal(f.challenger)) - b0.ch).to.equal(0n);
    expect((await bal(f.provider)) - b0.provider).to.equal(payout + bondLeft);
    expect((await bal(c[0])) - b0.v0).to.equal(d.voteFee);
    expect((await bal(c[1])) - b0.v1).to.equal(d.voteFee);
    expect((await bal(c[2])) - b0.v2).to.equal(0n);
    expect((await bal(f.treasury)) - b0.treasury).to.equal(S(25));
    expect(b0.supply - (await f.token.totalSupply())).to.equal(S(10) + nr);
    expect((await f.market.verifiers(c[2])).bond).to.equal(b0.bond2 - nr); // withheld reveal pays the configured penalty
    for (const v of c) { const i = await f.market.verifiers(v); expect(i.duties).to.equal(0n); expect(i.reserved).to.equal(0n); }
    expect(b0.locked - (await f.staking.lockedStake(f.provider.address))).to.equal(j.lockedStake); // provider stake unlocked, not slashed
    expect(b0.mkt - (await bal(f.market.target))).to.equal(S(1000) + d.bond); // escrow fully released
    await expect(f.market.arbitrate(id, true)).to.be.revertedWithCustomError(f.market, "InvalidState");
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
  });

  it("pause time does not count (active clock) and the exit is blocked while paused", async function () {
    const f = await loadFixture(fx3);
    const { id } = await noMajorityArbitration(f);
    const since = await f.market.arbitrationSince(id);
    await f.market.pause(); const p0 = BigInt(await time.latest());
    await time.increase(10n * DAY);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "EnforcedPause");
    await f.market.unpause(); const span = BigInt(await time.latest()) - p0;
    await time.setNextBlockTimestamp(since + 30n * DAY + span);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "TooEarly");
    await time.setNextBlockTimestamp(since + 30n * DAY + span + 1n);
    await f.market.connect(f.outsider).emergencyRelease(id);
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
  });

  it("the arbiter keeps priority: it can still decide after the timeout as long as nobody used the exit", async function () {
    const f = await loadFixture(fx3);
    const { id } = await noMajorityArbitration(f);
    await time.increase(31n * DAY);
    await expect(f.market.connect(f.outsider).arbitrate(id, true)).to.be.revertedWithCustomError(f.market, "AccessControlUnauthorizedAccount");
    await f.market.arbitrate(id, true);
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
  });

  it("APPEAL ROUND (failed appeal draw): after 30 days the round-0 jury outcome is applied (provider paid), exactly like arbitrate(outcome)", async function () {
    const f = await loadFixture(fx3); // only 3 verifiers: no 5 fresh jurors for the appeal -> draw fails
    const id = await job(f, null, S(1000));
    await challengeAndSeat(f, id);
    await vote(f, id, [true, true, true]);
    await f.market.resolveDispute(id);
    expect((await f.market.disputes(id)).outcomeValid).to.equal(true);
    await f.market.connect(f.creator).appeal(id);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "InvalidState"); // Draw, not Arbitration
    await pastWindow(f, id);
    await f.market.connect(f.outsider).resolveStale(id);
    const since = await f.market.arbitrationSince(id);
    await time.setNextBlockTimestamp(since + 30n * DAY);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "TooEarly");
    const j = await f.market.jobs(id), d = await f.market.disputes(id), pb = await f.token.balanceOf(f.provider.address);
    // same as arbitrate(true): budget - fee, plus the round-0 bond remainder (deciding round 1 has no juror to reward)
    const payout = j.budget - (j.budget * BigInt(j.feeBps)) / 10000n + (d.bond - 3n * d.voteFee);
    await time.setNextBlockTimestamp(since + 30n * DAY + 1n);
    await expect(f.market.connect(f.outsider).emergencyRelease(id))
      .to.emit(f.market, "ArbiterTimedOut").withArgs(id, 1, true)
      .and.to.emit(f.market, "DisputeResolved").withArgs(id, true, true);
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
    expect((await f.token.balanceOf(f.provider.address)) - pb).to.equal(payout);
    expect((await f.market.disputes(id)).appealBond).to.equal(0n);
  });

  it("APPEAL ROUND equivalence: emergencyRelease gives the provider exactly what arbitrate(round-0 outcome) gives", async function () {
    const run = async (useExit) => {
      const f = await fx3();
      const id = await job(f, null, S(1000));
      await challengeAndSeat(f, id); await vote(f, id, [true, true, true]); await f.market.resolveDispute(id);
      await f.market.connect(f.creator).appeal(id); await pastWindow(f, id); await f.market.connect(f.outsider).resolveStale(id);
      await time.increase(30n * DAY + 1n);
      const pb = await f.token.balanceOf(f.provider.address), cb = await f.token.balanceOf(f.creator.address), ts = await f.token.totalSupply();
      if (useExit) await f.market.connect(f.outsider).emergencyRelease(id); else await f.market.arbitrate(id, true);
      return [(await f.token.balanceOf(f.provider.address)) - pb, (await f.token.balanceOf(f.creator.address)) - cb, ts - (await f.token.totalSupply())];
    };
    expect(await run(true)).to.deep.equal(await run(false));
  });

  it("not available outside a dispute in arbitration", async function () {
    const f = await loadFixture(fx3);
    await expect(f.market.connect(f.outsider).emergencyRelease(999)).to.be.revertedWithCustomError(f.market, "InvalidState");
    const id = await job(f, null, S(1000));
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
  });
});

describe("FREEZE-2026-12-01 C. Pull fallback: a Circle-blacklisted address never blocks a settlement", function () {
  it("BLACKLISTED PROVIDER: finalizeJob succeeds, fee split unchanged, payout credited; withdraw only to itself, only once unblacklisted", async function () {
    const f = await loadFixture(fxFees);
    const id = await job(f, f.usdc, U(1000));
    await pastWindow(f, id);
    await f.usdc.blacklist(f.provider.address);
    const tb = await f.usdc.balanceOf(f.treasury.address);
    await expect(f.market.finalizeJob(id))
      .to.emit(f.market, "PaymentDeferred").withArgs(f.usdc.target, f.provider.address, U(200))
      .and.to.emit(f.market, "PaymentDeferred").withArgs(f.usdc.target, f.provider.address, U(900))
      .and.to.emit(f.fd, "FeeDistributed").withArgs(id, f.usdc.target, U(100), U(50), U(25), U(20), U(5), anyValue);
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
    expect(await f.market.pendingWithdrawals(f.usdc.target, f.provider.address)).to.equal(U(1100));
    expect((await f.usdc.balanceOf(f.treasury.address)) - tb).to.equal(U(50));
    expect(await f.usdc.balanceOf(f.market.target)).to.equal(U(1100));
    await expect(f.market.connect(f.provider).withdraw(f.usdc.target)).to.be.revertedWith("Blacklistable: account is blacklisted");
    expect(await f.market.pendingWithdrawals(f.usdc.target, f.provider.address)).to.equal(U(1100)); // credit kept
    await expect(f.market.connect(f.outsider).withdraw(f.usdc.target)).to.be.revertedWithCustomError(f.market, "NothingToWithdraw");
    await f.usdc.unBlacklist(f.provider.address);
    const pb = await f.usdc.balanceOf(f.provider.address);
    await expect(f.market.connect(f.provider).withdraw(f.usdc.target)).to.emit(f.market, "Withdrawn").withArgs(f.usdc.target, f.provider.address, U(1100));
    expect((await f.usdc.balanceOf(f.provider.address)) - pb).to.equal(U(1100));
    expect(await f.market.pendingWithdrawals(f.usdc.target, f.provider.address)).to.equal(0n);
    await expect(f.market.connect(f.provider).withdraw(f.usdc.target)).to.be.revertedWithCustomError(f.market, "NothingToWithdraw");
  });

  it("BLACKLISTED CREATOR: cancelJob and reclaimExpired complete (refund credited), provider lock is cleared", async function () {
    const f = await loadFixture(fxFees);
    const id1 = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(f.usdc.target, U(300), 3600, "ipfs://a");
    await f.usdc.blacklist(f.creator.address);
    await expect(f.market.connect(f.creator).cancelJob(id1)).to.emit(f.market, "PaymentDeferred").withArgs(f.usdc.target, f.creator.address, U(300));
    expect((await f.market.jobs(id1)).status).to.equal(Status.Cancelled);
    await f.usdc.unBlacklist(f.creator.address);
    const id2 = await job(f, f.usdc, U(500), false);
    const locked = await f.staking.lockedStake(f.provider.address);
    await time.increase(3601);
    await f.usdc.blacklist(f.creator.address);
    await expect(f.market.connect(f.creator).reclaimExpired(id2)).to.emit(f.market, "JobRefunded").withArgs(id2, f.creator.address, U(500));
    expect((await f.market.jobs(id2)).status).to.equal(Status.Refunded);
    expect(await f.market.pendingWithdrawals(f.usdc.target, f.creator.address)).to.equal(U(800));
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(locked); // USDC job does not lock SUPER
    expect((await f.market.jobs(id2)).lockedStake).to.equal(0n);
  });

  it("BLACKLISTED CHALLENGER + BLACKLISTED JUROR in a USDC-bond dispute: settlement completes, creator refunded, only their USDC is credited", async function () {
    const f = await loadFixture(fxFees);
    const id = await job(f, f.usdc, U(1000));
    const c = await challengeAndSeat(f, id, true);
    const d = await f.market.disputes(id);
    await f.usdc.blacklist(f.challenger.address);
    await f.usdc.blacklist(c[0]);
    await vote(f, id, [false, false, false]);
    await f.market.resolveDispute(id);
    await pastWindow(f, id);
    const cb = await f.usdc.balanceOf(f.creator.address), v1 = await f.usdc.balanceOf(c[1]), sup = await f.token.balanceOf(f.challenger.address);
    await f.market.finalizeDispute(id);
    expect((await f.market.jobs(id)).status).to.equal(Status.Refunded);
    expect((await f.usdc.balanceOf(f.creator.address)) - cb).to.equal(U(1000));
    const vShare = ((U(200) - 3n * d.voteFee) * 1000n) / 10000n; // 10 % of stake remainder after fee reimbursement
    const vDustShare = vShare / 3n;
    expect((await f.usdc.balanceOf(c[1])) - v1).to.equal(d.voteFee + vDustShare);
    expect(await f.market.pendingWithdrawals(f.usdc.target, c[0])).to.equal(d.voteFee + vDustShare);
    expect(await f.market.pendingWithdrawals(f.usdc.target, f.challenger.address)).to.equal(
      d.bond - 3n * d.voteFee + 3n * d.voteFee + ((U(200) - 3n * d.voteFee) * 1000n) / 10000n
    ); // bond remainder + fee reimbursement + challenger slash share
    expect(await f.usdc.balanceOf(f.market.target)).to.equal(
      (await f.market.pendingWithdrawals(f.usdc.target, c[0])) + (await f.market.pendingWithdrawals(f.usdc.target, f.challenger.address))
    );
    expect((await f.token.balanceOf(f.challenger.address)) - sup).to.equal(0n); // slash shares now paid in USDC
  });

  it("BLACKLISTED TREASURY (regression): the fee module already credits it, the mission is paid", async function () {
    const f = await loadFixture(fxFees);
    const id = await job(f, f.usdc, U(1000));
    await pastWindow(f, id);
    await f.usdc.blacklist(f.treasury.address);
    await expect(f.market.finalizeJob(id)).to.emit(f.fd, "TreasuryCredited").withArgs(id, f.treasury.address, U(50));
    expect(await f.fd.treasuryOwed(f.usdc.target, f.treasury.address)).to.equal(U(50));
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
  });
});

describe("FREEZE-2026-12-01 D. Fee split aligned on the 26 Nov 2026 decision (10 % = 5 / 2.5 / 2 / 0.5)", function () {
  it("reference split and mainnet proposal carry the decided values; stakers get the exact 20 % remainder", async function () {
    expect(PM.providerStakeBps).to.equal(2000); // provider stake 20 % (Mensur, 1 Dec 2026)
    expect(C.FEE_SPLIT_2026_11_26).to.deep.equal({ feeBps: 1000, treasuryShareBps: 5000, verifierShareBps: 2500, burnShareBps: 500 });
    for (const p of [PM, PF, C.MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29]) {
      expect([p.feeBps, p.treasuryShareBps, p.verifierShareBps, p.burnShareBps]).to.deep.equal([1000, 5000, 2500, 500]);
      expect(10000 - p.treasuryShareBps - p.verifierShareBps - p.burnShareBps).to.equal(2000);
    }
  });

  it("the older business-plan target (5 % = 3 % company + 2 %) is NOT representable: 60 % of the fee to the company exceeds the 50 % hard cap", async function () {
    const f = await loadFixture(fx3);
    await expect(f.terms.setParams({ ...PM, feeBps: 500, treasuryShareBps: 6000, verifierShareBps: 0, burnShareBps: 0 }))
      .to.be.revertedWithCustomError(f.terms, "InvalidParams");
    await f.terms.setParams(PM); // aligned mainnet proposal is accepted
  });

  it("MAINNET PROPOSAL on-chain (local): 1 000 USDC -> provider 900, company 50, verifiers 25, stakers 20, burn reserve 5", async function () {
    const f = await loadFixture(fxMainnet);
    const id = await job(f, f.usdc, U(1000));
    expect((await f.market.jobs(id)).feeBps).to.equal(1000n);
    expect((await f.market.jobs(id)).lockedStake).to.equal(U(200)); // provider stake 20 % of 1 000 USDC
    await pastWindow(f, id);
    const pb = await f.usdc.balanceOf(f.provider.address), tb = await f.usdc.balanceOf(f.treasury.address);
    await expect(f.market.finalizeJob(id)).to.emit(f.fd, "FeeDistributed").withArgs(id, f.usdc.target, U(100), U(50), U(25), U(20), U(5), anyValue);
    expect((await f.usdc.balanceOf(f.provider.address)) - pb).to.equal(U(1100)); // 900 payout + 200 stake
    expect((await f.usdc.balanceOf(f.treasury.address)) - tb).to.equal(U(50));
    expect(await f.fd.burnReserve(f.usdc.target)).to.equal(U(5));
  });

  it("MAINNET PROPOSAL on-chain (local): 1 000 SUPER -> provider 900, company 50, verifiers 25, stakers 20, 5 SUPER burned", async function () {
    const f = await loadFixture(fxMainnet);
    const id = await job(f, null, S(1000));
    await pastWindow(f, id);
    const pb = await f.token.balanceOf(f.provider.address), tb = await f.token.balanceOf(f.treasury.address), ts = await f.token.totalSupply();
    await expect(f.market.finalizeJob(id)).to.emit(f.fd, "FeeDistributed").withArgs(id, f.token.target, S(100), S(50), S(25), S(20), S(5), anyValue);
    expect((await f.token.balanceOf(f.provider.address)) - pb).to.equal(S(900));
    expect((await f.token.balanceOf(f.treasury.address)) - tb).to.equal(S(50));
    expect(ts - (await f.token.totalSupply())).to.equal(S(5));
  });
});
