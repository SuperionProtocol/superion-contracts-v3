// Audit PoC 2026-12-14. Local Hardhat only. Does not change production contracts.
// Proves M-01: once a juror has committed, replaceAbsent cannot remove them, and during the
// reveal window that juror can see the other votes and withhold. On a split committee one
// withhold is enough to block a majority. The penalty is noRevealPenaltyBps of the duty
// penalty (10% here) if the arbiter later settles, and zero if round-0 emergencyRelease runs.
const { expect } = require("chai");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const H = require("../helpers/filing-shortage-fixture.cjs");
const { ethers, P, S, time } = H;

// Commit window longer than the response window, so a pure no-show CAN be replaced.
// The deployed full-testnet set has the same shape (1200s commit, 600s response).
const PR = { ...P, voteCommitWindow: 3600, voteRevealWindow: 600, responseWindow: 600 };
const abi = ethers.AbiCoder.defaultAbiCoder();
const hash = (v, salt, who, id) => ethers.keccak256(abi.encode(["bool", "bytes32", "address", "uint256"], [v, salt, who, id]));
const signer = (a) => ethers.getSigner(a);

async function fxt() {
  const f = await H.fixture();
  f.terms = await ethers.getContractAt("MissionTerms", await f.market.terms());
  await f.terms.setParams(PR);
  return f;
}

async function seated() {
  const f = await loadFixture(fxt);
  const id = await H.completed(f);
  await H.fileChallenge(f, id);
  const c = await H.draw(f, id);
  return { f, id, c };
}

async function commit(f, id, who, v, salt) {
  await f.market.connect(await signer(who)).commitVote(id, hash(v, salt, who, id));
}

describe("audit 2026-12-14 PoC: commit-and-withhold vetoes a split jury", function () {
  it("a committed juror cannot be replaced; a pure no-show on the same job can", async function () {
    const { f, id, c } = await seated();
    const t0 = BigInt((await ethers.provider.getBlock("latest")).timestamp);
    await commit(f, id, c[2], false, ethers.id("withhold"));
    await time.setNextBlockTimestamp(t0 + 601n);
    await expect(f.market.replaceAbsent(id, 2)).to.be.revertedWithCustomError(f.market, "NotAllowed");
    await expect(f.market.replaceAbsent(id, 0)).to.emit(f.market, "ReplacementRequested");
    expect(await f.market.memberVote(id, c[2])).to.equal(2n);
    expect(await f.market.memberVote(id, c[0])).to.equal(1n);
  });

  it("on a 1-1 split, withholding the third vote blocks the majority and costs 10% if the arbiter settles", async function () {
    const { f, id, c } = await seated();
    const salt = ethers.id("pivot");
    await commit(f, id, c[0], true, ethers.id("a"));
    await commit(f, id, c[1], false, ethers.id("b"));
    await commit(f, id, c[2], false, salt);
    const rd = await f.market.rounds(id, 0);
    await time.increaseTo(rd.commitDeadline + 1n);
    await f.market.connect(await signer(c[0])).revealVote(id, true, ethers.id("a"));
    await f.market.connect(await signer(c[1])).revealVote(id, false, ethers.id("b"));
    // The third juror can see both reveals and choose not to publish the committed vote.
    await time.increaseTo(rd.revealDeadline + 1n);
    // NotAllowed is checked before TooLate: a commit (memberVote == 2) is "not absent"
    // for the whole round, including after the reveal window has opened.
    await expect(f.market.replaceAbsent(id, 2)).to.be.revertedWithCustomError(f.market, "NotAllowed");
    expect(await f.market.majorityOf(id)).to.deep.equal([false, false]);
    await expect(f.market.resolveDispute(id)).to.be.revertedWithCustomError(f.market, "NoMajority");

    const penalty = (await f.market.disputes(id)).penalty;
    const small = (penalty * 1000n) / 10000n;
    expect(penalty).to.equal(S("100"));
    expect(small).to.equal(S("10"));
    const bondBefore = (await f.market.verifiers(c[2])).bond;

    await f.market.resolveStale(id);
    expect((await f.market.disputes(id)).phase).to.equal(5n); // Arbitration
    await H.arbitrate(f, id, true);

    const bondAfter = (await f.market.verifiers(c[2])).bond;
    expect(bondBefore - bondAfter).to.equal(small);
    expect(bondBefore - bondAfter).to.be.lt(penalty);
    // The two revealers were not slashed. Escrow is not left on the market.
    expect((await f.market.verifiers(c[0])).bond).to.equal(bondBefore);
    expect((await f.market.verifiers(c[1])).bond).to.equal(bondBefore);
    expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect((await f.market.jobs(id)).status).to.equal(5n); // Finalized, arbiter sided with the provider
  });

  it("the same withhold costs nothing if the arbiter stays silent and emergencyRelease pays the provider", async function () {
    const { f, id, c } = await seated();
    await commit(f, id, c[0], true, ethers.id("a"));
    await commit(f, id, c[1], false, ethers.id("b"));
    await commit(f, id, c[2], false, ethers.id("pivot"));
    const rd = await f.market.rounds(id, 0);
    await time.increaseTo(rd.commitDeadline + 1n);
    await f.market.connect(await signer(c[0])).revealVote(id, true, ethers.id("a"));
    await f.market.connect(await signer(c[1])).revealVote(id, false, ethers.id("b"));
    await time.increaseTo(rd.revealDeadline + 1n);
    await f.market.resolveStale(id);

    const bondBefore = (await f.market.verifiers(c[2])).bond;
    const providerBefore = await f.token.balanceOf(f.provider.address);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    await time.increase(30 * 24 * 60 * 60 + 1);
    await f.market.connect(f.outsider).emergencyRelease(id);

    expect((await f.market.verifiers(c[2])).bond).to.equal(bondBefore);
    expect((await f.market.jobs(id)).status).to.equal(5n); // Finalized
    const providerGain = (await f.token.balanceOf(f.provider.address)) - providerBefore;
    // Budget 1000, fee 5% = 50, payout 950. Bond 100, two revealers take 30 each, remainder 40.
    expect(providerGain).to.equal(S("990"));
    expect(await f.token.balanceOf(f.creator.address)).to.equal(creatorBefore);
    expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect((await f.staking.lockedStake(f.provider.address))).to.equal(0n);
  });

  it("control: one withhold does not block a committee that already has a majority", async function () {
    const { f, id, c } = await seated();
    await commit(f, id, c[0], false, ethers.id("a"));
    await commit(f, id, c[1], false, ethers.id("b"));
    await commit(f, id, c[2], true, ethers.id("c"));
    const rd = await f.market.rounds(id, 0);
    await time.increaseTo(rd.commitDeadline + 1n);
    await f.market.connect(await signer(c[0])).revealVote(id, false, ethers.id("a"));
    await f.market.connect(await signer(c[1])).revealVote(id, false, ethers.id("b"));
    await time.increaseTo(rd.revealDeadline + 1n);
    expect(await f.market.majorityOf(id)).to.deep.equal([true, false]);
    await f.market.resolveDispute(id);
    expect((await f.market.disputes(id)).phase).to.equal(3n); // Decided
    expect((await f.market.disputes(id)).outcomeValid).to.equal(false);
  });
});
