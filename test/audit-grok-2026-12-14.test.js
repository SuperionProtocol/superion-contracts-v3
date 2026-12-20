// Independent audit cases (2026-12-14). Local Hardhat only. VRF is the in-repo mock.
// M-1, M-2, M-3 and M-3b assert the FIXED behaviour (they fail on main at 2746803).
// L-1 is unchanged: the bond-sized fee-on-transfer case is not part of this patch.
const { expect } = require("chai");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const H = require("../helpers/filing-shortage-fixture.cjs");
const { oracle } = require("../helpers/legacy-vrf-fixture.cjs");
const { ethers } = H;
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const abi = ethers.AbiCoder.defaultAbiCoder();
const DAY = 86400;

function commitHash(valid, salt, who, id) {
  return ethers.keccak256(abi.encode(["bool", "bytes32", "address", "uint256"], [valid, salt, who, id]));
}

async function commit(market, id, who, valid, salt) {
  const signer = await ethers.getSigner(who);
  await market.connect(signer).commitVote(id, commitHash(valid, salt, who, id));
}

async function reveal(market, id, who, valid, salt) {
  const signer = await ethers.getSigner(who);
  await market.connect(signer).revealVote(id, valid, salt);
}

async function openDispute(f, budget) {
  const id = await f.market.nextJobId();
  await f.market.connect(f.creator).createJob(budget, 3600, "audit-poc");
  await f.market.connect(f.provider).assignJob(id);
  await f.market.connect(f.provider).submitResult(id, "audit-result");
  await f.market.connect(f.challenger).challengeJob(id, ethers.id("audit-challenge-" + id));
  const committee = await H.draw(f, id);
  return { id, committee };
}

describe("audit-grok-2026-12-14 PoCs", function () {
  it("M-1 FIXED: a last-block check-in is time-weighted and does not take the epoch's verifier fees", async function () {
    const f = await loadFixture(H.fixture);
    const terms = await ethers.getContractAt("MissionTerms", await f.market.terms());
    const fd = await ethers.getContractAt("SuperionFeeDistributor", await f.market.feeDistributor());
    await terms.setParams({
      ...H.P,
      feeBps: 1000,
      treasuryShareBps: 5000,
      verifierShareBps: 2500,
      burnShareBps: 500,
    });
    await f.staking.setQueueRecipient(f.treasury.address);

    const honest = f.vs[0];
    const epoch = await fd.currentEpoch();
    await fd.connect(honest).checkIn();

    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(S(1000), 3600, "audit-snipe");
    await f.market.connect(f.provider).assignJob(id);
    await f.market.connect(f.provider).submitResult(id, "audit-snipe-result");
    await time.increaseTo((await f.market.effectiveProtectedDeadline(id)) + 1n);
    await f.market.finalizeJob(id);

    const pool = (await fd.pools(0, await f.token.getAddress(), epoch)).amount;
    expect(pool).to.equal(S(25));

    await f.token.transfer(f.outsider.address, S(20000));
    await f.token.connect(f.outsider).approve(await f.staking.getAddress(), ethers.MaxUint256);
    await f.staking.connect(f.outsider).stake(S(9000));

    const end = await fd.currentEnd();
    await time.setNextBlockTimestamp(end - 2n);
    await f.market.connect(f.outsider).registerVerifierWithStake(S(9000));
    await time.setNextBlockTimestamp(end - 1n);
    await fd.connect(f.outsider).checkIn();
    expect(await fd.currentEpoch()).to.equal(epoch);
    const whaleWeight = await fd.checkedIn(epoch, f.outsider.address);
    expect(await fd.checkedIn(epoch, honest.address)).to.equal(S(1000)); // checked in during the first half: full bond
    expect(whaleWeight).to.be.lt(S(1)); // last block of a 7-day epoch is bond * 1 second / span

    await time.setNextBlockTimestamp(end);
    await fd.poke();
    expect(await fd.currentEpoch()).to.equal(epoch + 1n);

    const token = await f.token.getAddress();
    const honestBefore = await f.token.balanceOf(honest.address);
    const whaleBefore = await f.token.balanceOf(f.outsider.address);
    await fd.connect(honest).claim(0, token, epoch);
    if (whaleWeight > 0n) await fd.connect(f.outsider).claim(0, token, epoch);
    const honestGot = (await f.token.balanceOf(honest.address)) - honestBefore;
    const whaleGot = (await f.token.balanceOf(f.outsider.address)) - whaleBefore;

    expect(honestGot).to.be.gt(S(24));
    expect(whaleGot).to.be.lt(S(1));
    expect(honestGot + whaleGot).to.be.lte(pool);
  });

  it("M-2 FIXED: an oversized open job cannot be assigned, and a failed appeal draw returns the appeal bond", async function () {
    const f = await loadFixture(H.fixture);
    const budget = S(5000);
    expect(await f.market.maxJobBudget()).to.equal(budget);

    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(budget, 3600, "audit-cap");
    await f.market.connect(f.provider).assignJob(id);
    await f.market.connect(f.provider).submitResult(id, "audit-cap-result");
    const parked = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(S(2000), 3600, "audit-cap-parked");

    const colluders = f.vs.slice(0, 3);
    await H.keep(f, colluders);
    expect(await f.market.totalVerifierBond()).to.equal(S(3000));
    expect(await f.market.maxJobBudget()).to.equal(S(1500));
    await expect(f.market.connect(f.provider).assignJob(parked)).to.be.revertedWithCustomError(f.market, "JobTooLarge");
    await expect(f.market.connect(f.creator).createJob(budget, 3600, "audit-cap-too-big")).to.be.revertedWithCustomError(
      f.market,
      "JobTooLarge"
    );

    await f.market.connect(f.challenger).challengeJob(id, ethers.id("audit-cap-challenge"));
    const committee = await H.draw(f, id);
    expect(committee.length).to.equal(3);
    for (const seat of committee) {
      expect(colluders.map((v) => v.address.toLowerCase())).to.include(seat.toLowerCase());
    }
    await H.vote(f, id, [true, true, true]);
    await f.market.resolveDispute(id);
    expect((await f.market.disputes(id)).outcomeValid).to.equal(true);

    const challengerBefore = await f.token.balanceOf(f.challenger.address);
    await f.market.connect(f.challenger).appeal(id);
    const appealPaid = challengerBefore - (await f.token.balanceOf(f.challenger.address));
    expect(appealPaid).to.equal(S(1000));

    const engine = await oracle(f.market);
    const appealDraw = await engine.status(id, 1);
    expect(appealDraw.state).to.equal(4n);
    expect(appealDraw.count).to.equal(0n);
    await expect(f.market.drawCommittee(id)).to.be.revertedWithCustomError(f.market, "NotEnoughVerifiers");

    await H.eligibleArbitration(f, id);
    expect((await f.market.disputes(id)).phase).to.equal(5n);

    await time.increase(30 * DAY + 1);
    const providerBefore = await f.token.balanceOf(f.provider.address);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    await f.market.connect(f.outsider).emergencyRelease(id);

    expect((await f.market.jobs(id)).status).to.equal(5n);
    expect((await f.token.balanceOf(f.provider.address)) - providerBefore).to.equal(S(4800));
    expect(await f.token.balanceOf(f.creator.address)).to.equal(creatorBefore);
    // The appeal draw never seated a jury. The bond comes back. The round-0 payout (F2 / appeal timeout) stands.
    expect(await f.token.balanceOf(f.challenger.address)).to.equal(challengerBefore);
    expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(S(2000)); // only the still-open parked job remains
    for (const v of colluders) {
      expect((await f.market.verifiers(v.address)).bond).to.equal(S(1000));
    }
  });

  it("M-3 FIXED: withholding a reveal costs the full duty penalty, the same slash as the overturned majority", async function () {
    const f = await loadFixture(H.fixture);
    const terms = await ethers.getContractAt("MissionTerms", await f.market.terms());
    await terms.setParams({ ...H.P, noRevealPenaltyBps: 10000, noCommitPenaltyBps: 10000 });
    const { id, committee } = await openDispute(f, S(1000));
    const [a, b, dodger] = committee;
    const salt = ethers.id("audit-dodge");
    await commit(f.market, id, a, true, salt);
    await commit(f.market, id, b, true, salt);
    await commit(f.market, id, dodger, true, salt);

    const round = await f.market.rounds(id, 0);
    await time.increaseTo(round.commitDeadline + 1n);
    await reveal(f.market, id, a, true, salt);
    await reveal(f.market, id, b, true, salt);
    await time.increaseTo(round.revealDeadline + 1n);
    await f.market.resolveDispute(id);
    expect((await f.market.disputes(id)).outcomeValid).to.equal(true);

    await f.market.connect(f.creator).appeal(id);
    const appealCommittee = await H.draw(f, id);
    expect(appealCommittee.length).to.equal(5);
    for (const seat of appealCommittee) expect(committee).to.not.include(seat);
    const appealSalt = ethers.id("audit-appeal");
    for (const seat of appealCommittee) await commit(f.market, id, seat, false, appealSalt);
    const appealRound = await f.market.rounds(id, 1);
    await time.increaseTo(appealRound.commitDeadline + 1n);
    for (const seat of appealCommittee) await reveal(f.market, id, seat, false, appealSalt);
    const wallet = async (who) => f.token.balanceOf(who);
    const beforeA = await wallet(a);
    const beforeB = await wallet(b);
    const beforeDodger = await wallet(dodger);
    await f.market.resolveDispute(id);

    expect((await f.market.verifiers(a)).bond).to.equal(S(900));
    expect((await f.market.verifiers(b)).bond).to.equal(S(900));
    expect((await f.market.verifiers(dodger)).bond).to.equal(S(900));
    expect(await f.staking.balanceOf(a)).to.equal(S(9900));
    expect(await f.staking.balanceOf(dodger)).to.equal(S(9900));
    // Vote fee is 30 SUPER. The dodger pays the same 100 slash and does not receive the fee.
    expect((await wallet(a)) - beforeA).to.equal(S(30));
    expect((await wallet(b)) - beforeB).to.equal(S(30));
    expect(await wallet(dodger)).to.equal(beforeDodger);
  });

  it("M-3b FIXED: round-0 emergencyRelease still pays the provider and now charges the full withheld-reveal penalty", async function () {
    const f = await loadFixture(H.fixture);
    const terms = await ethers.getContractAt("MissionTerms", await f.market.terms());
    await terms.setParams({ ...H.P, noRevealPenaltyBps: 10000, noCommitPenaltyBps: 10000 });

    async function splitAndWithhold() {
      const opened = await openDispute(f, S(1000));
      const [pro, con, dodger] = opened.committee;
      const salt = ethers.id("audit-split-" + opened.id);
      await commit(f.market, opened.id, pro, true, salt);
      await commit(f.market, opened.id, con, false, salt);
      await commit(f.market, opened.id, dodger, true, salt);
      const round = await f.market.rounds(opened.id, 0);
      await time.increaseTo(round.commitDeadline + 1n);
      await reveal(f.market, opened.id, pro, true, salt);
      await reveal(f.market, opened.id, con, false, salt);
      await time.increaseTo(round.revealDeadline + 1n);
      await expect(f.market.resolveDispute(opened.id)).to.be.revertedWithCustomError(f.market, "NoMajority");
      await f.market.resolveStale(opened.id);
      return { ...opened, dodger };
    }

    const hung = await splitAndWithhold();
    await time.increase(30 * DAY + 1);
    const providerBefore = await f.token.balanceOf(f.provider.address);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    const dodgerSuper = await f.token.balanceOf(hung.dodger);
    await f.market.emergencyRelease(hung.id);
    expect(await f.token.balanceOf(hung.dodger)).to.equal(dodgerSuper); // slash comes out of the bond, not the wallet
    expect((await f.market.jobs(hung.id)).status).to.equal(5n); // F2: provider is paid, creator is not refunded
    expect((await f.token.balanceOf(f.provider.address)) - providerBefore).to.equal(S(990));
    expect(await f.token.balanceOf(f.creator.address)).to.equal(creatorBefore);
    expect((await f.market.verifiers(hung.dodger)).bond).to.equal(S(900));

    const judged = await splitAndWithhold();
    await H.arbitrate(f, judged.id, true);
    expect((await f.market.jobs(judged.id)).status).to.equal(5n);
    expect((await f.market.verifiers(judged.dodger)).bond).to.equal(S(900));
  });

  it("L-1: constant fee-on-transfer cannot open a job; a bond-sized fee locks a disputed job under the production fee", async function () {
    const f = await loadFixture(H.fixture);
    const token = await (await ethers.getContractFactory("AuditConditionalFeeToken")).deploy();
    const market = await f.market.getAddress();
    await token.configure(market, 0);
    await token.mint(f.creator.address, U(5000));
    await token.connect(f.creator).approve(market, ethers.MaxUint256);
    await token.mint(f.provider.address, U(5000));
    await token.connect(f.provider).approve(market, ethers.MaxUint256);
    await f.market.setPaymentToken(await token.getAddress(), true, U(5000), 10n ** 12n);
    await expect(
      f.market.connect(f.creator).createJobWithToken(await token.getAddress(), U(1000), 3600, "constant-fee")
    ).to.be.revertedWithCustomError(f.market, "InvalidParams");

    await token.configure(market, 1);
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(await token.getAddress(), U(1000), 3600, "bond-fee");
    expect(await token.balanceOf(market)).to.equal(U(1000));
    await f.market.connect(f.provider).assignJob(id);
    await f.market.connect(f.provider).submitResult(id, "bond-fee-result");
    await token.mint(f.challenger.address, U(5000));
    await token.connect(f.challenger).approve(market, ethers.MaxUint256);
    const before = await token.balanceOf(market);
    await f.market.connect(f.challenger).challengeJobInPaymentToken(id, ethers.id("bond-fee"));
    const bond = (await f.market.disputes(id)).bond;
    const received = (await token.balanceOf(market)) - before;
    expect(bond).to.equal(U(100));
    expect(received).to.equal(U(50));

    const committee = await H.draw(f, id);
    await H.vote(f, id, [true, true, true]);
    await f.market.resolveDispute(id);
    await time.increaseTo((await f.market.effectiveProtectedDeadline(id)) + 1n);
    await expect(f.market.finalizeDispute(id)).to.be.reverted;
    expect((await f.market.jobs(id)).status).to.equal(4n);
    expect(await token.balanceOf(market)).to.equal(U(2050)); // 1000 budget + 1000 provider stake (historical 100 %) + 50 bond received
  });
});
