// LOCAL ONLY (Hardhat 31337). Cursor audit fixes of 1 Dec 2026, applied locally, nothing deployed:
//   C1 — SuperionStakingV2: depositRewards / first stake over a leftover queue revert QueueRecipientNotSet
//        when totalSupply()==0 and queueRecipient==0 (1-wei capture closed).
//   H3 — SuperionMarketV3Seats.setPaymentToken: constant MAX_SUPER_PER_UNIT = 1e24 (no storage slot, M5-safe).
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const MAX = 10n ** 24n; // must match SuperionMarketV3Seats.MAX_SUPER_PER_UNIT

describe("Audit Cursor 2026-12-01 C1: queueRecipient required at zero supply (LOCAL)", function () {
  async function deployStaking() {
    const [admin, attacker, bob, treasury] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
    const st = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
    await token.approve(await st.getAddress(), ethers.MaxUint256);
    for (const x of [attacker, bob, treasury]) {
      await token.transfer(x.address, S("100000"));
      await token.connect(x).approve(await st.getAddress(), ethers.MaxUint256);
    }
    return { admin, attacker, bob, treasury, token, st };
  }

  it("without queueRecipient, depositRewards at totalSupply==0 reverts QueueRecipientNotSet (no 1-wei capture)", async function () {
    const f = await deployStaking();
    await expect(f.st.depositRewards(S("1000"))).to.be.revertedWithCustomError(f.st, "QueueRecipientNotSet");
    expect(await f.st.queuedRewards()).to.equal(0n);
    await f.st.connect(f.attacker).stake(1n);
    await f.st.connect(f.attacker).depositRewards(1n);
    await time.increase(61);
    const b = await f.token.balanceOf(f.attacker.address);
    await f.st.connect(f.attacker).claimRewards();
    expect((await f.token.balanceOf(f.attacker.address)) - b).to.equal(1n);
  });

  it("with queueRecipient set, zero-supply deposits are forwarded and a later 1-wei staker cannot capture them", async function () {
    const f = await deployStaking();
    await f.st.setQueueRecipient(f.treasury.address);
    const t0 = await f.token.balanceOf(f.treasury.address);
    await expect(f.st.depositRewards(S("1000"))).to.emit(f.st, "QueuedRewardsForwarded").withArgs(f.treasury.address, S("1000"));
    expect(await f.st.queuedRewards()).to.equal(0n);
    expect((await f.token.balanceOf(f.treasury.address)) - t0).to.equal(S("1000"));
    await f.st.connect(f.attacker).stake(1n);
    await f.st.connect(f.attacker).depositRewards(1n);
    await time.increase(61);
    const b = await f.token.balanceOf(f.attacker.address);
    await f.st.connect(f.attacker).claimRewards();
    expect((await f.token.balanceOf(f.attacker.address)) - b).to.equal(1n);
  });
});

describe("Audit Cursor 2026-12-01 H3: MAX_SUPER_PER_UNIT cap (LOCAL, no storage change)", function () {
  async function deployMarket() {
    const all = await ethers.getSigners();
    const [admin, creator, provider, challenger, treasury] = all;
    const vs = all.slice(5, 8);
    const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
    const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
    const market = await (await legacyFactory()).deploy(await token.getAddress(), await staking.getAddress(), admin.address, admin.address, admin.address, treasury.address, PF);
    await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
    const seats = await ethers.getContractAt("SuperionMarketV3Seats", await market.seatModule());
    const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
    const mAddr = await market.getAddress(), stAddr = await staking.getAddress();
    for (const a of [creator, provider, challenger, ...vs]) {
      await token.transfer(a.address, S(200000));
      await token.connect(a).approve(stAddr, ethers.MaxUint256);
      await token.connect(a).approve(mAddr, ethers.MaxUint256);
      await usdc.mint(a.address, U(1000000));
      await usdc.connect(a).approve(mAddr, ethers.MaxUint256);
    }
    await staking.connect(provider).stake(S(50000));
    for (const v of vs) { await staking.connect(v).stake(S(10000)); await market.connect(v).registerVerifierWithStake(S(10000)); }
    return { admin, creator, provider, challenger, treasury, vs, token, staking, market, seats, usdc };
  }

  const commitOf = (v, sl, voter, id) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [v, sl, voter, id]));
  async function voteAllInvalid(f, id) {
    const c = Array.from(await f.market.committeeOf(id)), d = await f.market.disputes(id), r = await f.market.rounds(id, d.round);
    for (let i = 0; i < c.length; i++) {
      const sl = ethers.id("s" + id + "-" + i);
      await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(false, sl, c[i], id));
    }
    await time.increaseTo(r.commitDeadline + 1n);
    for (let i = 0; i < c.length; i++) await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, false, ethers.id("s" + id + "-" + i));
  }

  it("MAX_SUPER_PER_UNIT is a public constant equal to 1e24 (no storage slot)", async function () {
    const f = await deployMarket();
    expect(await f.seats.MAX_SUPER_PER_UNIT()).to.equal(MAX);
  });

  it("setPaymentToken reverts when superPerUnit > MAX_SUPER_PER_UNIT, and accepts the cap and realistic USDC→SUPER rates", async function () {
    const f = await deployMarket();
    const u = await f.usdc.getAddress();
    await expect(f.market.setPaymentToken(u, true, U(1_000_000), MAX + 1n)).to.be.revertedWithCustomError(f.market, "InvalidParams");
    // cap itself is accepted (constant, not a storage write of a new variable)
    await expect(f.market.setPaymentToken(u, true, U(1_000_000), MAX)).to.emit(f.market, "PaymentTokenUpdated").withArgs(u, true, U(1_000_000), MAX);
    const realistic = [10n ** 12n, 10n ** 15n, 10n ** 18n]; // 1 USDC = 1 / 1000 / 1e6 SUPER
    for (const r of realistic) {
      await expect(f.market.setPaymentToken(u, true, U(1_000_000), r)).to.emit(f.market, "PaymentTokenUpdated").withArgs(u, true, U(1_000_000), r);
      expect((await f.market.paymentTokens(u)).superPerUnit).to.equal(r);
    }
    // disabling a token still works (no cap check when allowed=false)
    await expect(f.market.setPaymentToken(u, false, 0, 0)).to.emit(f.market, "PaymentTokenUpdated").withArgs(u, false, 0, 0);
  });

  it("realistic USDC(6)→SUPER(18) rate: challenge in payment token + _slashAndReimburse does not overflow", async function () {
    const f = await deployMarket();
    const u = await f.usdc.getAddress();
    const r = 10n ** 15n; // 1 USDC = 1000 SUPER
    await f.market.setPaymentToken(u, true, U(1_000_000), r);
    const budget = U(10); // 10 USDC → 10_000 SUPER
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(u, budget, 3600, "ipfs://h3-" + id);
    await f.market.connect(f.provider).assignJob(id);
    expect((await f.market.jobs(id)).lockedStake).to.equal(U(2)); // 20 % of 10 USDC, in the payment token
    await f.market.connect(f.provider).submitResult(id, "ipfs://res-" + id);
    await f.market.connect(f.challenger).challengeJobInPaymentToken(id, ethers.id("c" + id));
    expect(await f.market.bondRate(id)).to.equal(r);
    await mine(1);
    await legacyDraw(f.market, id);
    await voteAllInvalid(f, id);
    await f.market.resolveDispute(id);
    const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
    if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
    await expect(f.market.finalizeDispute(id))
      .to.emit(f.market, "ProviderSlashed")
      .and.to.emit(f.market, "JobRefunded");
    expect((await f.market.jobs(id)).status).to.equal(6n); // Refunded: provider found invalid
    expect((await f.market.jobs(id)).lockedStake).to.equal(0n);
  });
});
