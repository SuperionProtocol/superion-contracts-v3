// LOCAL Hardhat only. Nothing deployed.
// Regression coverage for onVerifierInactive at and around a fee-epoch boundary.
// A removal that is itself the write closing the epoch must drop the leaver's weight
// from that epoch. A past epoch closed by an earlier transaction stays frozen.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const {
  MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF,
  MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29: FULL,
} = require("../scripts/v3/config.cjs");

const S = (x) => ethers.parseEther(String(x));
const VER = 0;
const EPOCH = 86400;

async function base() {
  const all = await ethers.getSigners();
  const [admin, creator, provider, challenger, treasury, outsider] = all;
  const vs = all.slice(6, 16);
  const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
  const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
  const market = await (await legacyFactory()).deploy(
    await token.getAddress(), await staking.getAddress(), admin.address, admin.address, admin.address, treasury.address, PF
  );
  await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
  const fd = await ethers.getContractAt("SuperionFeeDistributor", await market.feeDistributor());
  const terms = await ethers.getContractAt("MissionTerms", await market.terms());
  const mAddr = await market.getAddress();
  const stAddr = await staking.getAddress();
  for (const a of [creator, provider, challenger, outsider, ...vs]) {
    await token.transfer(a.address, S(100000));
    await token.connect(a).approve(stAddr, ethers.MaxUint256);
    await token.connect(a).approve(mAddr, ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S(20000));
  await fd.setParams(EPOCH, 2, 1);
  const f = { admin, creator, provider, challenger, treasury, outsider, vs, token, staking, market, fd, terms };
  await nextEpoch(f);
  return f;
}

async function nextEpoch(f) {
  const end = await f.fd.currentEnd();
  if (BigInt(await time.latest()) < end) await time.increaseTo(end);
  await f.fd.poke();
  return f.fd.currentEpoch();
}

async function register(f, user, bond) {
  await f.staking.connect(user).stake(bond);
  await f.market.connect(user).registerVerifierWithStake(bond);
}

async function completed(f, budget) {
  const id = await f.market.nextJobId();
  await f.market.connect(f.creator).createJob(budget, 3600, "ipfs://ovi-" + id);
  await f.market.connect(f.provider).assignJob(id);
  await f.market.connect(f.provider).submitResult(id, "ipfs://res-" + id);
  return id;
}

async function finalize(f, id) {
  const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
  if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
  await f.market.finalizeJob(id);
}

async function sitOnBoundary(fd) {
  await time.increaseTo(await fd.currentEnd());
}

const saltOf = (id, round, i) => ethers.id("ovi-" + id + "-" + round + "-" + i);
const commitOf = (value, salt, voter, id) => ethers.keccak256(
  ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [value, salt, voter, id])
);

async function voteAll(f, id, value) {
  const c = Array.from(await f.market.committeeOf(id));
  const d = await f.market.disputes(id);
  const r = await f.market.rounds(id, d.round);
  for (let i = 0; i < c.length; i++) {
    await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(value, saltOf(id, d.round, i), c[i], id));
  }
  await time.increaseTo(r.commitDeadline + 1n);
  for (let i = 0; i < c.length; i++) {
    await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, value, saltOf(id, d.round, i));
  }
}

describe("onVerifierInactive epoch boundary (LOCAL)", function () {
  it("mid-epoch exit still clears the leaver's weight and pays the remaining checked-in verifier the whole pool", async function () {
    const f = await loadFixture(base);
    const [leaver, stayer] = f.vs;
    await register(f, leaver, S(1000));
    await register(f, stayer, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(leaver).checkIn();
    await f.fd.connect(stayer).checkIn();
    const id = await completed(f, S(1000));
    await finalize(f, id);
    const token = await f.token.getAddress();
    const pool = (await f.fd.pools(VER, token, epoch)).amount;
    expect(pool).to.equal(S(25));

    await f.market.connect(leaver).exitVerifier();
    expect(await f.fd.currentEpoch()).to.equal(epoch);
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(0n);
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(1000));

    await nextEpoch(f);
    expect(await f.fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool);
    await expect(f.fd.connect(stayer).claim(VER, token, epoch)).to.emit(f.fd, "Claimed").withArgs(VER, token, epoch, stayer.address, pool);
  });

  it("exit at the exact epoch boundary clears the closed epoch and pays the stayer the whole pool", async function () {
    const f = await loadFixture(base);
    const [leaver, stayer] = f.vs;
    await register(f, leaver, S(1000));
    await register(f, stayer, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(leaver).checkIn();
    await f.fd.connect(stayer).checkIn();
    const id = await completed(f, S(1000));
    await finalize(f, id);
    const token = await f.token.getAddress();
    const pool = (await f.fd.pools(VER, token, epoch)).amount;
    expect(pool).to.equal(S(25));

    await sitOnBoundary(f.fd);
    await expect(f.market.connect(leaver).exitVerifier()).to.emit(f.fd, "VerifierSuspended");
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(0n);
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(1000));
    await f.fd.poke();
    expect(await f.fd.currentEpoch()).to.equal(epoch + 1n);
    expect(await f.fd.verifierClaimable(token, epoch, leaver.address)).to.equal(0n);
    expect(await f.fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool);
    await expect(f.fd.connect(leaver).claim(VER, token, epoch)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
    await expect(f.fd.connect(stayer).claim(VER, token, epoch)).to.emit(f.fd, "Claimed").withArgs(VER, token, epoch, stayer.address, pool);
  });

  it("exit after several epoch lengths with no poke still clears the long-running current epoch", async function () {
    const f = await loadFixture(base);
    const [leaver, stayer] = f.vs;
    await register(f, leaver, S(1000));
    await register(f, stayer, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(leaver).checkIn();
    await f.fd.connect(stayer).checkIn();
    const id = await completed(f, S(1000));
    await finalize(f, id);
    const token = await f.token.getAddress();
    const pool = (await f.fd.pools(VER, token, epoch)).amount;

    await time.increase(3 * EPOCH);
    expect(await f.fd.currentEpoch()).to.equal(epoch);
    await f.market.connect(leaver).exitVerifier();
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(0n);
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(1000));
    await f.fd.poke();
    expect(await f.fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool);
    await expect(f.fd.connect(stayer).claim(VER, token, epoch)).to.emit(f.fd, "Claimed").withArgs(VER, token, epoch, stayer.address, pool);
  });

  it("boundary exit of the last checked-in verifier zeros the epoch weight so the pool can roll over", async function () {
    const f = await loadFixture(base);
    const leaver = f.vs[0];
    const idle = f.vs[1];
    await register(f, leaver, S(1000));
    await register(f, idle, S(1000)); // listed, never checked in: the job cap needs the extra bond
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(leaver).checkIn();
    const id = await completed(f, S(1000));
    await finalize(f, id);
    const token = await f.token.getAddress();
    const pool = (await f.fd.pools(VER, token, epoch)).amount;
    expect(pool).to.equal(S(25));
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(1000));

    await sitOnBoundary(f.fd);
    await f.market.connect(leaver).exitVerifier();
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(0n);
    expect(await f.fd.verifierWeight(epoch)).to.equal(0n);
    await f.fd.poke();
    await expect(f.fd.rollover(VER, token, epoch)).to.emit(f.fd, "RolledOver");
    const cur = await f.fd.currentEpoch();
    expect((await f.fd.pools(VER, token, cur)).amount).to.equal(pool);
  });

  it("a verifier removed at the boundary can check in again only after inactivityEpochs, and the old epoch stays cleared", async function () {
    const f = await loadFixture(base);
    const [leaver, stayer] = f.vs;
    await register(f, leaver, S(1000));
    await register(f, stayer, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(leaver).checkIn();
    await f.fd.connect(stayer).checkIn();
    await sitOnBoundary(f.fd);
    await f.market.connect(leaver).exitVerifier();
    const until = await f.fd.suspendedUntil(leaver.address);
    expect(until).to.equal(epoch + 2n + (await f.fd.inactivityEpochs()));
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(0n);

    await register(f, leaver, S(1000));
    await expect(f.fd.connect(leaver).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
    while ((await f.fd.currentEpoch()) < until) await nextEpoch(f);
    await f.fd.connect(leaver).checkIn();
    expect(await f.fd.checkedIn(until, leaver.address)).to.equal(S(1000));
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(0n);
  });

  it("slash removals at the boundary clear every removed verifier, including the second notice in the same transaction", async function () {
    const f = await loadFixture(base);
    await f.terms.setParams(FULL);
    const [A, B, C] = f.vs;
    await register(f, A, S(1000));
    await register(f, B, S(1000));
    await register(f, C, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(A).checkIn();
    await f.fd.connect(B).checkIn();
    await f.fd.connect(C).checkIn();

    const id = await completed(f, S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("ovi-nocommit"));
    await mine(1);
    await legacyDraw(f.market, id);
    const committee = Array.from(await f.market.committeeOf(id));
    expect(committee.map((a) => a.toLowerCase()).sort()).to.deep.equal(
      [A, B, C].map((v) => v.address.toLowerCase()).sort()
    );
    // C commits and reveals; A and B never commit. One vote is not a majority, so the
    // dispute goes to the arbiter timeout. Full no-commit penalty then drops A and B
    // under min stake, and emergencyRelease notifies the fee module twice in one call.
    const cIndex = committee.findIndex((a) => a.toLowerCase() === C.address.toLowerCase());
    await f.market.connect(C).commitVote(id, commitOf(true, saltOf(id, 0, cIndex), C.address, id));
    const round = await f.market.rounds(id, 0);
    await time.increaseTo(round.commitDeadline + 1n);
    await f.market.connect(C).revealVote(id, true, saltOf(id, 0, cIndex));
    await time.increaseTo(round.revealDeadline + 1n);
    await expect(f.market.resolveDispute(id)).to.be.revertedWithCustomError(f.market, "NoMajority");
    await f.market.resolveStale(id);
    await time.increase(30 * 86400 + 1);

    // No fee-distributor write ran during the wait, so this release is what closes the epoch.
    await f.market.emergencyRelease(id);
    expect((await f.market.verifiers(A.address)).indexPlus1).to.equal(0n);
    expect((await f.market.verifiers(B.address)).indexPlus1).to.equal(0n);
    expect((await f.market.verifiers(C.address)).indexPlus1).to.not.equal(0n);
    expect(await f.fd.checkedIn(epoch, A.address)).to.equal(0n);
    expect(await f.fd.checkedIn(epoch, B.address)).to.equal(0n);
    expect(await f.fd.checkedIn(epoch, C.address)).to.equal(S(1000));
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(1000));
  });

  it("exit after a previous transaction already closed the epoch leaves that past epoch frozen", async function () {
    const f = await loadFixture(base);
    const [leaver, stayer] = f.vs;
    await register(f, leaver, S(1000));
    await register(f, stayer, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.fd.connect(leaver).checkIn();
    await f.fd.connect(stayer).checkIn();
    const id = await completed(f, S(1000));
    await finalize(f, id);
    const token = await f.token.getAddress();
    const pool = (await f.fd.pools(VER, token, epoch)).amount;

    await sitOnBoundary(f.fd);
    await f.fd.poke();
    expect(await f.fd.currentEpoch()).to.equal(epoch + 1n);
    await f.market.connect(leaver).exitVerifier();
    // Past-epoch weights stay final once a previous transaction closed the epoch.
    expect(await f.fd.checkedIn(epoch, leaver.address)).to.equal(S(1000));
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(2000));
    expect(await f.fd.verifierClaimable(token, epoch, leaver.address)).to.equal(0n);
    expect(await f.fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool / 2n);
    await expect(f.fd.connect(stayer).claim(VER, token, epoch)).to.emit(f.fd, "Claimed").withArgs(VER, token, epoch, stayer.address, pool / 2n);
  });

  async function actorFixture() {
    const f = await base();
    const actor = await (await ethers.getContractFactory("TestFeeEpochActor")).deploy();
    const actorAddr = await actor.getAddress();
    await f.token.transfer(actorAddr, S(10000));
    await actor.approve(await f.token.getAddress(), await f.staking.getAddress());
    await actor.stakeAndRegister(await f.staking.getAddress(), await f.market.getAddress(), S(1000));
    return { ...f, actor, actorAddr };
  }

  it("a same-transaction claim of an older epoch does not freeze the epoch that just closed", async function () {
    const f = await loadFixture(actorFixture);
    const stayer = f.vs[0];
    await register(f, stayer, S(1000));
    const older = await f.fd.currentEpoch();
    await f.actor.checkIn(await f.fd.getAddress());
    await f.fd.connect(stayer).checkIn();
    await finalize(f, await completed(f, S(1000)));
    const token = await f.token.getAddress();
    expect((await f.fd.pools(VER, token, older)).amount).to.equal(S(25));

    const epoch = await nextEpoch(f);
    await f.actor.checkIn(await f.fd.getAddress());
    await f.fd.connect(stayer).checkIn();
    await finalize(f, await completed(f, S(1000)));
    const pool = (await f.fd.pools(VER, token, epoch)).amount;
    expect(pool).to.equal(S(25));

    await sitOnBoundary(f.fd);
    await f.actor.claimThenExit(await f.fd.getAddress(), await f.market.getAddress(), token, older);
    expect(await f.fd.checkedIn(epoch, f.actorAddr)).to.equal(0n);
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(1000));
    expect(await f.fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool);
    await expect(f.fd.connect(stayer).claim(VER, token, epoch)).to.emit(f.fd, "Claimed").withArgs(VER, token, epoch, stayer.address, pool);
  });

  it("a same-transaction claim of the just-closed epoch keeps that epoch frozen for the later exit", async function () {
    const f = await loadFixture(actorFixture);
    const stayer = f.vs[0];
    await register(f, stayer, S(1000));
    const epoch = await f.fd.currentEpoch();
    await f.actor.checkIn(await f.fd.getAddress());
    await f.fd.connect(stayer).checkIn();
    await finalize(f, await completed(f, S(1000)));
    const token = await f.token.getAddress();
    const pool = (await f.fd.pools(VER, token, epoch)).amount;
    expect(pool).to.equal(S(25));

    await sitOnBoundary(f.fd);
    await f.actor.claimThenExit(await f.fd.getAddress(), await f.market.getAddress(), token, epoch);
    expect(await f.fd.checkedIn(epoch, f.actorAddr)).to.equal(S(1000));
    expect(await f.fd.verifierWeight(epoch)).to.equal(S(2000));
    expect(await f.fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool / 2n);
    await expect(f.fd.connect(stayer).claim(VER, token, epoch)).to.emit(f.fd, "Claimed").withArgs(VER, token, epoch, stayer.address, pool / 2n);
  });
});
