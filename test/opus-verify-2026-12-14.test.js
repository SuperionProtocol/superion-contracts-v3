// OPUS-VERIFY 2026-12-14. LOCAL Hardhat only.
// H-1a, the no-reveal cap, and M-2 assert the FIXED behaviour (they fail on main at 2746803).
// The other cases are unchanged reproductions of behaviour this patch does not change.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time, mine, setBalance } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const { underCoverage } = require("../helpers/under-coverage.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");
const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const SPU = 10n ** 12n;
const STK = 1;
const abi = ethers.AbiCoder.defaultAbiCoder();
const hash = (v, salt, who, id) => ethers.keccak256(abi.encode(["bool", "bytes32", "address", "uint256"], [v, salt, who, id]));

async function base() {
  const all = await ethers.getSigners();
  const [admin, creator, provider, challenger, treasury, relayer, outsider] = all;
  const vs = all.slice(7, 17);
  const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
  const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
  const market = await (await legacyFactory()).deploy(await token.getAddress(), await staking.getAddress(), admin.address, admin.address, admin.address, treasury.address, PF);
  await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
  const fd = await ethers.getContractAt("SuperionFeeDistributor", await market.feeDistributor());
  const terms = await ethers.getContractAt("MissionTerms", await market.terms());
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  await market.setPaymentToken(await usdc.getAddress(), true, U(1000000), SPU);
  const mA = await market.getAddress(), sA = await staking.getAddress();
  for (const a of [creator, provider, challenger, outsider, ...vs]) {
    await token.transfer(a.address, S(100000));
    await token.connect(a).approve(sA, ethers.MaxUint256);
    await token.connect(a).approve(mA, ethers.MaxUint256);
    await usdc.mint(a.address, U(1000000));
    await usdc.connect(a).approve(mA, ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S(20000));
  for (const v of vs) { await staking.connect(v).stake(S(10000)); await market.connect(v).registerVerifier(); }
  await fd.setParams(3600, 2, 1);
  const f = { admin, creator, provider, challenger, treasury, relayer, outsider, vs, token, staking, market, fd, terms, usdc };
  await nextEpoch(f);
  return f;
}
async function nextEpoch(f) { const end = await f.fd.currentEnd(); if (BigInt(await time.latest()) < end) await time.increaseTo(end); await f.fd.poke(); return f.fd.currentEpoch(); }
async function created(f, tok, amount, duration = 3600) {
  const id = await f.market.nextJobId();
  if (tok === "SUPER") await f.market.connect(f.creator).createJob(amount, duration, "ipfs://opus-" + id);
  else await f.market.connect(f.creator).createJobWithToken(await tok.getAddress(), amount, duration, "ipfs://opus-" + id);
  return id;
}
async function completed(f, tok, amount) { const id = await created(f, tok, amount); await f.market.connect(f.provider).assignJob(id); await f.market.connect(f.provider).submitResult(id, "ipfs://r-" + id); return id; }
async function pastWindow(f, id) { const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n; if (BigInt(await time.latest()) < dl) await time.increaseTo(dl); }
async function seat(f, id) { await mine(1); await legacyDraw(f.market, id); return Array.from(await f.market.committeeOf(id)); }
const sig = (a) => ethers.getSigner(a);

describe("OPUS-VERIFY 2026-12-14: reproductions of the Opus static-review findings (LOCAL)", function () {
  it("H-1a FIXED: selected jurors who never commit pay the full duty penalty and cannot check in; arbitration still finishes the dispute", async function () {
    const f = await loadFixture(base);
    // Bound on the mission. On main, 10000 is above the old 25 % cap, so setParams reverts.
    await f.terms.setParams({ ...PF, noRevealPenaltyBps: 10000, noCommitPenaltyBps: 10000 });
    const id = await completed(f, "SUPER", S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("h1a"));
    const c = await seat(f, id);
    const bonds0 = await Promise.all(c.map(async (v) => (await f.market.verifiers(v)).bond));
    await f.market.connect(await sig(c[0])).commitVote(id, hash(true, ethers.id("s0"), c[0], id));
    const rd = await f.market.rounds(id, 0);
    await time.increaseTo(rd.commitDeadline + 1n);
    await f.market.connect(await sig(c[0])).revealVote(id, true, ethers.id("s0"));
    await time.increaseTo(rd.revealDeadline + 1n);
    await expect(f.market.resolveDispute(id)).to.be.revertedWithCustomError(f.market, "NoMajority");
    await f.market.connect(f.outsider).resolveStale(id);
    expect((await f.market.disputes(id)).phase).to.equal(5n); // Arbitration: the stall is bounded, not open-ended
    const penalty = (await f.market.disputes(id)).penalty;
    expect(penalty).to.equal(S(100));
    await f.market.connect(f.admin).arbitrate(id, false);
    for (let i = 1; i < 3; i++) {
      const v = await f.market.verifiers(c[i]);
      expect(v.bond).to.equal(bonds0[i] - penalty); // full duty penalty, not zero
      expect(v.indexPlus1).to.equal(0n); // 900 < min stake: removed, which also suspends
      expect(await f.fd.suspendedUntil(c[i])).to.be.gt(0n);
    }
    await nextEpoch(f);
    await expect(f.fd.connect(await sig(c[1])).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
  });

  it("H-1b: the cap of 200 verifiers is first-come first-served; the 201st registration reverts VerifierCapReached (no eviction)", async function () {
    this.timeout(600000);
    const f = await loadFixture(base);
    const sA = await f.staking.getAddress();
    let listed = 10;
    const extra = [];
    while (listed < 201) {
      const w = ethers.Wallet.createRandom().connect(ethers.provider);
      await setBalance(w.address, S(10));
      await f.token.transfer(w.address, S(1000));
      await f.token.connect(w).approve(sA, ethers.MaxUint256);
      await f.staking.connect(w).stake(S(1000));
      extra.push(w);
      if (listed < 200) { await f.market.connect(w).registerVerifier(); listed++; }
      else break;
    }
    expect(listed).to.equal(200);
    await expect(f.market.connect(extra[extra.length - 1]).registerVerifier()).to.be.revertedWithCustomError(f.market, "VerifierCapReached");
    // Opus variant: 190 x 1000 SUPER is enough to fill all remaining seats here (min stake 1000).
    expect((await f.terms.current()).minVerifierStake).to.equal(S(1000));
  });

  it("M-2 FIXED: after the acceptance window the creator refunds or reopens, and the squatter's stake is forfeited", async function () {
    const f = await loadFixture(base);
    await f.staking.connect(f.outsider).stake(S(5000));
    const duration = 30 * 24 * 3600;
    const id = await created(f, "SUPER", S(1000), duration);
    const id2 = await created(f, "SUPER", S(1000), duration);
    const lock = await f.terms.providerLock(id, S(1000));
    expect(lock).to.equal(S(200));
    const stBefore = await f.staking.balanceOf(f.outsider.address);
    await f.market.connect(f.outsider).assignJob(id);
    await f.market.connect(f.outsider).assignJob(id2);
    expect(await f.staking.lockedStake(f.outsider.address)).to.equal(lock * 2n);
    await expect(f.market.connect(f.creator).cancelJob(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
    await expect(f.market.connect(f.creator).reclaimExpired(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
    await expect(f.market.connect(f.creator).releaseUndelivered(id, true)).to.be.revertedWithCustomError(f.market, "TooEarly");
    const grace = await (await ethers.getContractAt("SuperionMarketV3Seats", await f.market.seatModule())).ASSIGN_GRACE();
    expect(grace).to.equal(86400n);
    await time.increase(grace);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    await f.market.connect(f.creator).releaseUndelivered(id, true);
    expect((await f.market.jobs(id)).status).to.equal(6n); // Refunded
    expect((await f.token.balanceOf(f.creator.address)) - creatorBefore).to.equal(S(1000));
    await f.market.connect(f.creator).releaseUndelivered(id2, false);
    expect((await f.market.jobs(id2)).status).to.equal(1n); // Open again
    expect((await f.market.jobs(id2)).provider).to.equal(ethers.ZeroAddress);
    expect(await f.staking.lockedStake(f.outsider.address)).to.equal(0n);
    expect(await f.staking.balanceOf(f.outsider.address)).to.equal(stBefore - lock * 2n);
    await f.market.connect(f.provider).assignJob(id2); // a real provider can take the reopened job
    expect((await f.market.jobs(id2)).provider).to.equal(f.provider.address);
  });

  it("L-1: MissionTerms accepts responseWindow >= voteCommitWindow, and then a pure no-show can never be replaced (TooLate)", async function () {
    const f = await loadFixture(base);
    await f.terms.setParams({ ...PF, voteCommitWindow: 300, responseWindow: 600 });
    const id = await completed(f, "SUPER", S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("l1"));
    const c = await seat(f, id);
    const sd = await f.market.seatDeadline(id, c[0]);
    const rd = await f.market.rounds(id, 0);
    expect(sd).to.be.gt(rd.commitDeadline);
    await time.increaseTo(rd.commitDeadline);
    await expect(f.market.replaceAbsent(id, 0)).to.be.revertedWithCustomError(f.market, "TooEarly"); // seat deadline not reached yet
    await time.increaseTo(sd + 1n);
    await expect(f.market.replaceAbsent(id, 0)).to.be.revertedWithCustomError(f.market, "TooLate");
  });

  it("L-2: dangerous-but-valid parameters are accepted: providerStakeBps = 0 (no provider slash possible), setQueueRecipient(address(0))", async function () {
    const f = await loadFixture(base);
    await f.terms.setParams({ ...PF, providerStakeBps: 0 });
    const id = await created(f, "SUPER", S(1000));
    await f.market.connect(f.provider).assignJob(id);
    expect((await f.market.jobs(id)).lockedStake).to.equal(0n);
    await expect(f.staking.connect(f.admin).setQueueRecipient(ethers.ZeroAddress)).to.not.be.reverted;
  });

  it("H-1 detail FIXED: noRevealPenaltyBps and noCommitPenaltyBps may be the full duty penalty; 10001 is rejected", async function () {
    const f = await loadFixture(base);
    expect(await f.terms.MAX_NO_REVEAL_BPS()).to.equal(10000n);
    await expect(f.terms.setParams({ ...PF, noRevealPenaltyBps: 10001 })).to.be.revertedWithCustomError(f.terms, "InvalidParams");
    await expect(f.terms.setParams({ ...PF, noCommitPenaltyBps: 10001 })).to.be.revertedWithCustomError(f.terms, "InvalidParams");
    await expect(f.terms.setParams({ ...PF, noRevealPenaltyBps: 10000, noCommitPenaltyBps: 10000 })).to.not.be.reverted;
  });

  it("M-3: while the SUPER token is paused, finalizeJob of a SUPER mission reverts; a USDC mission without slash still finalizes", async function () {
    const f = await loadFixture(base);
    const idS = await completed(f, "SUPER", S(1000));
    const idU = await completed(f, f.usdc, U(1000));
    await pastWindow(f, idS); await pastWindow(f, idU);
    await f.token.connect(f.admin).pause();
    await expect(f.market.finalizeJob(idS)).to.be.reverted; // token _update whenNotPaused
    await expect(f.market.finalizeJob(idU)).to.emit(f.market, "JobFinalized");
    await f.token.connect(f.admin).unpause();
    await expect(f.market.finalizeJob(idS)).to.emit(f.market, "JobFinalized");
  });

  it("M-6: a staker who delegates its votes loses its USDC staker share; the delegate can claim it", async function () {
    const f = await loadFixture(base);
    const ua = await f.usdc.getAddress();
    const A = f.outsider, B = f.vs[0];
    await f.staking.connect(A).stake(S(10000)); // auto self-delegation on first stake
    await f.staking.connect(A).delegate(B.address);
    await time.increase(5); const e = await nextEpoch(f); await time.increase(5);
    const id = await completed(f, f.usdc, U(1000));
    await pastWindow(f, id); await f.market.finalizeJob(id);
    await nextEpoch(f);
    const pool = (await f.fd.pools(STK, ua, e)).amount;
    expect(pool).to.be.gt(0n);
    const tS = await f.fd.epochStart(e), total = await f.staking.getPastTotalSupply(tS);
    expect(await f.staking.balanceOf(A.address)).to.equal(S(10000));
    expect(await f.fd.stakerClaimable(ua, e, A.address)).to.equal(0n);
    const bClaim = await f.fd.stakerClaimable(ua, e, B.address);
    expect(bClaim).to.equal((pool * S(20000)) / total); // B's own 10000 + A's 10000
    await expect(f.fd.connect(B).claim(STK, ua, e)).to.emit(f.fd, "Claimed");
  });

  it("I-3: deployed bytecode size of the market vs EIP-170 (24576 bytes)", async function () {
    if (underCoverage()) this.skip(); // instrumentation pushes the runtime past 24,576; the uninstrumented check is I-3
    const art = await artifacts.readArtifact("SuperionJobMarketplaceV3");
    const size = (art.deployedBytecode.length - 2) / 2;
    console.log("      SuperionJobMarketplaceV3 deployed bytecode:", size, "bytes; margin", 24576 - size);
    expect(size).to.be.lte(24576);
  });
});
