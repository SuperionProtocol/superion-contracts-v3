// LOCAL ONLY (Hardhat 31337). Nothing deployed.
//   F1 — SuperionGovernanceTimelock.updateMarket reverts while any stSUPER remains, so a compromised
//        Safe cannot install a new staking operator and lock/slash existing stake after the 48h delay.
//   F2 — Round-0 emergencyRelease pays delivered work (provider) and forfeits the challenge-bond
//        remainder to that provider. A creator (or a sockpuppet) can no longer stall a silent arbiter
//        into a full refund with the bond returned. Jury and arbiter decisions are unchanged.
const { expect } = require("chai");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { network, ethers } = require("hardhat");
const { governedDeploy, DELAY } = require("../helpers/governed-deploy.cjs");
const { safeCall } = require("../helpers/local-safe.cjs");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const C = require("../scripts/v3/config.cjs");

const P = C.MARKETPLACE_V3_PARAMS_TESTNET;
const PF = C.MARKETPLACE_V3_PARAMS_FEES_2026_11_26;
const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const SPU = 10n ** 12n;
const DAY = 86400n;
const WEEK = 7n * DAY;
const Status = { Disputed: 4n, Finalized: 5n, Refunded: 6n };
const Phase = { Done: 4n, Arbitration: 5n };

let saltN = 0;

async function gov() {
  const g = await governedDeploy(ethers, P);
  g.TL = await g.timelock.getAddress();
  g.S = await g.safe.getAddress();
  return g;
}

async function asSafe(g) {
  await network.provider.send("hardhat_impersonateAccount", [g.S]);
  await network.provider.send("hardhat_setBalance", [g.S, "0xDE0B6B3A7640000"]);
  return ethers.getSigner(g.S);
}

const grant = (c, role, acct) => c.interface.encodeFunctionData("grantRole", [role, acct]);
const upd = (g, a) => g.timelock.interface.encodeFunctionData("updateMarket", [a]);

async function stakeOf(g, user, amount) {
  const sa = await g.staking.getAddress();
  await g.token.transfer(user.address, amount);
  await g.token.connect(user).approve(sa, amount);
  await g.staking.connect(user).stake(amount);
}

async function malicious(g) {
  const sa = await g.staking.getAddress();
  const m = await (await ethers.getContractFactory("TestMaliciousMarket", g.outsider)).deploy(
    sa, await g.token.getAddress(), g.TL
  );
  return { m, F: await m.getAddress(), SA: sa, R: await g.staking.OPERATOR_ROLE() };
}

async function attackBatch(g, F) {
  const s = await asSafe(g);
  const SA = await g.staking.getAddress();
  const R = await g.staking.OPERATOR_ROLE();
  const tg = [g.TL, SA];
  const ds = [upd(g, F), grant(g.staking, R, F)];
  const salt = ethers.id("f1" + (saltN++));
  await g.timelock.connect(s).scheduleBatch(tg, [0, 0], ds, ethers.ZeroHash, salt, DELAY);
  await time.increase(DELAY);
  return () => g.timelock.connect(s).executeBatch(tg, [0, 0], ds, ethers.ZeroHash, salt);
}

async function deployMarket(params, nVerifiers) {
  const all = await ethers.getSigners();
  const [admin, creator, provider, challenger, treasury, outsider] = all;
  const vs = all.slice(6, 6 + nVerifiers);
  const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
  const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
  const market = await (await legacyFactory()).deploy(
    await token.getAddress(), await staking.getAddress(), admin.address, admin.address, admin.address, treasury.address, params
  );
  await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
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
  for (const v of vs) { await staking.connect(v).stake(S(1000)); await market.connect(v).registerVerifierWithStake(S(1000)); }
  return { admin, creator, provider, challenger, treasury, outsider, vs, token, staking, market, usdc };
}

async function completed(f, tok, amount) {
  const id = await f.market.nextJobId();
  if (tok) await f.market.connect(f.creator).createJobWithToken(await tok.getAddress(), amount, 3600, "ipfs://job-" + id);
  else await f.market.connect(f.creator).createJob(amount, 3600, "ipfs://job-" + id);
  await f.market.connect(f.provider).assignJob(id);
  await f.market.connect(f.provider).submitResult(id, "ipfs://res-" + id);
  return id;
}

async function exitAll(f) {
  for (const v of f.vs) await f.market.connect(v).exitVerifier();
}

async function toRound0Arbitration(f, id, challenger) {
  await f.market.connect(challenger).challengeJob(id, ethers.id("c" + id + challenger.address));
  await time.increaseTo((await f.market.effectiveProtectedDeadline(id)) + 1n);
  await f.market.connect(f.outsider).resolveStale(id);
  expect((await f.market.disputes(id)).phase).to.equal(Phase.Arbitration);
  expect((await f.market.disputes(id)).round).to.equal(0n);
}

async function releaseAfterTimeout(f, id) {
  const since = await f.market.arbitrationSince(id);
  await time.setNextBlockTimestamp(since + 30n * DAY);
  await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "TooEarly");
  await time.setNextBlockTimestamp(since + 30n * DAY + 1n);
  return f.market.connect(f.outsider).emergencyRelease(id);
}

const commitOf = (v, sl, voter, id) => ethers.keccak256(
  ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [v, sl, voter, id])
);

describe("F1: updateMarket cannot hand existing stake to a new operator (LOCAL)", function () {
  it("compromised Safe + 48h: updateMarket + grantRole reverts while unlocked stake exists; steal cannot lock or slash it", async function () {
    const g = await loadFixture(gov);
    const alice = g.vs[8];
    const M = await g.market.getAddress();
    const { m, F, SA, R } = await malicious(g);
    await stakeOf(g, alice, S(5000));
    expect(await g.staking.totalSupply()).to.equal(S(5000));
    expect(await g.staking.lockedStake(alice.address)).to.equal(0n);

    const exec = await attackBatch(g, F);
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "UpdateMarketWhileStaked").withArgs(S(5000));

    expect(await g.timelock.officialMarket()).to.equal(M);
    expect(await g.staking.hasRole(R, M)).to.equal(true);
    expect(await g.staking.hasRole(R, F)).to.equal(false);
    await expect(m.connect(g.outsider).steal(alice.address))
      .to.be.revertedWithCustomError(g.staking, "AccessControlUnauthorizedAccount").withArgs(F, R);
    expect(await g.staking.balanceOf(alice.address)).to.equal(S(5000));
    expect(await g.staking.lockedStake(alice.address)).to.equal(0n);
    expect(await g.token.balanceOf(F)).to.equal(0n);

    // The role door stays shut too: officialMarket did not change, so the grant alone is refused.
    const s = await asSafe(g);
    const salt = ethers.id("f1-grant" + (saltN++));
    const data = grant(g.staking, R, F);
    await g.timelock.connect(s).schedule(SA, 0, data, ethers.ZeroHash, salt, DELAY);
    await time.increase(DELAY);
    await expect(g.timelock.connect(s).execute(SA, 0, data, ethers.ZeroHash, salt))
      .to.be.revertedWithCustomError(g.timelock, "RoleRecipientNotAllowed").withArgs(R, F);

    await g.staking.connect(alice).requestUnstake(S(5000));
    expect(await g.staking.balanceOf(alice.address)).to.equal(0n);
    expect((await g.staking.unbonding(alice.address)).amount).to.equal(S(5000));
  });

  it("the same batch is refused when part of the stake is already locked: the malicious market never receives OPERATOR_ROLE", async function () {
    const g = await loadFixture(gov);
    const alice = g.vs[8];
    const M = await g.market.getAddress();
    const { m, F, R } = await malicious(g);
    await stakeOf(g, alice, S(5000));
    await network.provider.send("hardhat_impersonateAccount", [M]);
    await network.provider.send("hardhat_setBalance", [M, "0xDE0B6B3A7640000"]);
    await g.staking.connect(await ethers.getSigner(M)).lock(alice.address, S(1000));

    const exec = await attackBatch(g, F);
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "UpdateMarketWhileStaked").withArgs(S(5000));
    await expect(m.connect(g.outsider).steal(alice.address))
      .to.be.revertedWithCustomError(g.staking, "AccessControlUnauthorizedAccount");
    expect(await g.staking.balanceOf(alice.address)).to.equal(S(5000));
    expect(await g.staking.lockedStake(alice.address)).to.equal(S(1000));
    expect(await g.staking.hasRole(R, F)).to.equal(false);
    expect(await g.timelock.officialMarket()).to.equal(M);
  });

  it("full Safe 2-of-3 signatures, then 48h, still cannot execute the batch", async function () {
    const g = await loadFixture(gov);
    const alice = g.vs[8];
    const { F, SA, R } = await malicious(g);
    await stakeOf(g, alice, S(5000));
    const targets = [g.TL, SA];
    const payloads = [upd(g, F), grant(g.staking, R, F)];
    const salt = ethers.id("f1-safe" + (saltN++));
    const schedule = g.timelock.interface.encodeFunctionData("scheduleBatch", [targets, [0, 0], payloads, ethers.ZeroHash, salt, DELAY]);
    const execute = g.timelock.interface.encodeFunctionData("executeBatch", [targets, [0, 0], payloads, ethers.ZeroHash, salt]);
    await safeCall(ethers, g.safe, g.TL, schedule, g.owners.slice(0, 2), g.relayer);
    await time.increase(DELAY);
    await expect(safeCall(ethers, g.safe, g.TL, execute, g.owners.slice(0, 2), g.relayer)).to.be.revertedWith("GS013");
    expect(await g.staking.balanceOf(alice.address)).to.equal(S(5000));
    expect(await g.staking.hasRole(R, F)).to.equal(false);
    expect(await g.timelock.officialMarket()).to.equal(await g.market.getAddress());
  });

  it("one staker leaving does not expose the others: supply left by Bob still blocks updateMarket", async function () {
    const g = await loadFixture(gov);
    const alice = g.vs[8], bob = g.vs[9];
    const { F } = await malicious(g);
    await stakeOf(g, alice, S(5000));
    await stakeOf(g, bob, S(1000));
    await g.staking.connect(alice).requestUnstake(S(5000));
    expect(await g.staking.totalSupply()).to.equal(S(1000));
    const exec = await attackBatch(g, F);
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "UpdateMarketWhileStaked").withArgs(S(1000));
    expect(await g.staking.balanceOf(bob.address)).to.equal(S(1000));
    expect(await g.staking.lockedStake(bob.address)).to.equal(0n);
  });

  it("once nobody is staked, migration works, but SUPER already in unbonding cannot be locked or slashed", async function () {
    const g = await loadFixture(gov);
    const alice = g.vs[8];
    const M = await g.market.getAddress();
    const { m, F, R } = await malicious(g);
    await stakeOf(g, alice, S(5000));
    const aliceSuper = await g.token.balanceOf(alice.address);
    await g.staking.connect(alice).requestUnstake(S(5000));
    expect(await g.staking.totalSupply()).to.equal(0n);

    const exec = await attackBatch(g, F);
    await expect(exec()).to.emit(g.timelock, "OfficialMarketUpdated").withArgs(M, F);
    expect(await g.staking.hasRole(R, F)).to.equal(true);
    expect(await g.staking.hasRole(R, M)).to.equal(false);
    await m.connect(g.outsider).steal(alice.address); // nothing left to lock
    expect(await g.token.balanceOf(F)).to.equal(0n);
    expect((await g.staking.unbonding(alice.address)).amount).to.equal(S(5000));

    await time.increase(WEEK);
    await g.staking.connect(alice).completeUnstake();
    expect(await g.token.balanceOf(alice.address) - aliceSuper).to.equal(S(5000));
    expect(await g.token.balanceOf(F)).to.equal(0n);
  });
});

describe("F2: round-0 emergencyRelease pays delivered work and forfeits the challenge bond (LOCAL)", function () {
  async function deliveredThenEmptyJury(params, amount, usdc) {
    const f = await deployMarket(params, 3);
    // The job must be created while verifiers are still registered (job cap). They then leave, so the
    // draw cannot seat a jury and the dispute is forced into round-0 arbitration.
    const id = await completed(f, usdc ? f.usdc : null, amount);
    await exitAll(f);
    return { f, id };
  }

  it("creator self-challenge + failed draw + silent arbiter: provider is paid, creator loses the bond, budget is not refunded", async function () {
    const f = await deployMarket(P, 3);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    const id = await completed(f, null, S(1000));
    await exitAll(f);
    const providerBefore = await f.token.balanceOf(f.provider.address);
    const locked = await f.staking.lockedStake(f.provider.address);
    const supplyBefore = await f.token.totalSupply();
    const treasuryBefore = await f.token.balanceOf(f.treasury.address);
    await toRound0Arbitration(f, id, f.creator);
    const j = await f.market.jobs(id), d = await f.market.disputes(id);
    expect(d.challenger).to.equal(f.creator.address);
    expect((await f.market.committeeOf(id)).length).to.equal(0);
    const payout = j.budget - (j.budget * BigInt(j.feeBps)) / 10000n;
    const fee = j.budget - payout;
    await expect(releaseAfterTimeout(f, id))
      .to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, payout, fee, S(10), S(15));
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
    expect((await f.market.disputes(id)).phase).to.equal(Phase.Done);
    expect((await f.market.disputes(id)).bond).to.equal(0n);
    // Creator paid the budget and the bond, and receives neither back. Provider is paid and keeps the bond.
    expect(await f.token.balanceOf(f.creator.address)).to.equal(creatorBefore - j.budget - d.bond);
    expect((await f.token.balanceOf(f.provider.address)) - providerBefore).to.equal(payout + d.bond);
    expect((await f.token.balanceOf(f.treasury.address)) - treasuryBefore).to.equal(S(25));
    expect(supplyBefore - (await f.token.totalSupply())).to.equal(S(10));
    expect(locked - (await f.staking.lockedStake(f.provider.address))).to.equal(j.lockedStake);
    expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(0n);
  });

  it("a sockpuppet challenger does not help: the creator is still not refunded and the bond is not returned", async function () {
    const { f, id } = await deliveredThenEmptyJury(P, S(1000), false);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    const puppetBefore = await f.token.balanceOf(f.outsider.address);
    const providerBefore = await f.token.balanceOf(f.provider.address);
    await toRound0Arbitration(f, id, f.outsider);
    const j = await f.market.jobs(id), d = await f.market.disputes(id);
    const payout = j.budget - (j.budget * BigInt(j.feeBps)) / 10000n;
    await releaseAfterTimeout(f, id);
    expect((await f.token.balanceOf(f.creator.address)) - creatorBefore).to.equal(0n);
    expect(await f.token.balanceOf(f.outsider.address)).to.equal(puppetBefore - d.bond);
    expect((await f.token.balanceOf(f.provider.address)) - providerBefore).to.equal(payout + d.bond);
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
  });

  it("USDC job, SUPER challenge bond: provider receives the USDC payout and the forfeited SUPER bond; creator receives neither", async function () {
    const f = await deployMarket(PF, 3);
    const id = await completed(f, f.usdc, U(1000));
    await exitAll(f);
    const creatorUsdc = await f.usdc.balanceOf(f.creator.address);
    const providerUsdc = await f.usdc.balanceOf(f.provider.address);
    const creatorSuper = await f.token.balanceOf(f.creator.address);
    const providerSuper = await f.token.balanceOf(f.provider.address);
    const treasuryUsdc = await f.usdc.balanceOf(f.treasury.address);
    await toRound0Arbitration(f, id, f.creator);
    const j = await f.market.jobs(id), d = await f.market.disputes(id);
    const payout = j.budget - (j.budget * BigInt(j.feeBps)) / 10000n;
    await expect(releaseAfterTimeout(f, id))
      .to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, payout, j.budget - payout, 0n, U(20));
    expect((await f.usdc.balanceOf(f.provider.address)) - providerUsdc).to.equal(payout + j.lockedStake); // payout + returned USDC stake
    expect(await f.usdc.balanceOf(f.creator.address)).to.equal(creatorUsdc);
    expect((await f.usdc.balanceOf(f.treasury.address)) - treasuryUsdc).to.equal(U(50));
    expect((await f.token.balanceOf(f.provider.address)) - providerSuper).to.equal(d.bond);
    expect(await f.token.balanceOf(f.creator.address)).to.equal(creatorSuper - d.bond);
    expect((await f.market.jobs(id)).status).to.equal(Status.Finalized);
  });

  it("a real jury that finds the work invalid still refunds the creator (legitimate dispute unchanged)", async function () {
    const f = await deployMarket(P, 3);
    const id = await completed(f, null, S(1000));
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    const budget = (await f.market.jobs(id)).budget;
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("jury"));
    await mine(1);
    await legacyDraw(f.market, id);
    const c = Array.from(await f.market.committeeOf(id));
    const dRound = await f.market.disputes(id);
    const rd = await f.market.rounds(id, dRound.round);
    for (let i = 0; i < c.length; i++) {
      const sl = ethers.id("inv" + i);
      await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(false, sl, c[i], id));
    }
    await time.increaseTo(rd.commitDeadline + 1n);
    for (let i = 0; i < c.length; i++) {
      await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, false, ethers.id("inv" + i));
    }
    await f.market.resolveDispute(id);
    const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
    if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
    await f.market.finalizeDispute(id);
    expect((await f.market.jobs(id)).status).to.equal(Status.Refunded);
    expect((await f.token.balanceOf(f.creator.address)) - creatorBefore).to.equal(budget);
  });

  it("the arbiter can still refund the creator after a failed draw; the safety exit does not replace that decision", async function () {
    const { f, id } = await deliveredThenEmptyJury(P, S(1000), false);
    const creatorBefore = await f.token.balanceOf(f.creator.address);
    await toRound0Arbitration(f, id, f.challenger);
    const budget = (await f.market.jobs(id)).budget;
    await f.market.connect(f.admin).arbitrate(id, false);
    expect((await f.market.jobs(id)).status).to.equal(Status.Refunded);
    expect((await f.token.balanceOf(f.creator.address)) - creatorBefore).to.equal(budget);
    await expect(f.market.connect(f.outsider).emergencyRelease(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
  });
});
