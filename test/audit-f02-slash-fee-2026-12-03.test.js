// LOCAL ONLY (Hardhat 31337). Nothing deployed.
// F-02 — a slash that drops a verifier under the minimum stake removes them from the registry
//        (_penalize -> _removeFromList) but, before this fix, did not call FeeDistributor.onVerifierInactive.
//        Voluntary exitVerifier already does. The removed verifier's epoch weight then kept diluting the
//        pool while verifierClaimable stayed 0 (F-03: must still be registered at claim time). That policy
//        is unchanged. A missed reveal still does not suspend anyone (C2, ABSENT-VERIFIER-2026-11-29).
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const { underCoverage } = require("../helpers/under-coverage.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");

const S = (x) => ethers.parseEther(String(x));
const VER = 0;
const EIP170 = 24576;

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
  const mAddr = await market.getAddress();
  const stAddr = await staking.getAddress();
  for (const a of [creator, provider, challenger, outsider, ...vs]) {
    await token.transfer(a.address, S(100000));
    await token.connect(a).approve(stAddr, ethers.MaxUint256);
    await token.connect(a).approve(mAddr, ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S(20000));
  await fd.setParams(86400, 2, 1); // 1-day epochs, suspension lasts 1 epoch after the next one
  const f = { admin, creator, provider, challenger, treasury, outsider, vs, token, staking, market, fd };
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
  await f.market.connect(f.creator).createJob(budget, 3600, "ipfs://f02-" + id);
  await f.market.connect(f.provider).assignJob(id);
  await f.market.connect(f.provider).submitResult(id, "ipfs://res-" + id);
  return id;
}

async function draw(f, id) {
  await mine(1);
  await legacyDraw(f.market, id);
  return Array.from(await f.market.committeeOf(id));
}

const saltOf = (id, round, i) => ethers.id("f02-" + id + "-" + round + "-" + i);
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
  return c;
}

describe("F-02: slash below minimum stake notifies FeeDistributor (LOCAL)", function () {
  it("appeal overturn removes verifiers under minStake and notifies; a slash that lands exactly on minStake does not", async function () {
    const f = await loadFixture(base);
    const [A, B, C, D, E, F, G, H] = f.vs;
    const ta = await f.token.getAddress();
    // Round 0 is frozen at challenge time. Only these three exist, so they are the committee.
    await register(f, A, S(1000)); // penalty will drop this under the 1000 minimum
    await register(f, B, S(1000));
    await register(f, C, S(1100)); // 1100 - 100 = 1000, still registered
    const id = await completed(f, S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("f02-appeal"));
    const c0 = await draw(f, id);
    expect(c0.map((a) => a.toLowerCase()).sort()).to.deep.equal(
      [A, B, C].map((v) => v.address.toLowerCase()).sort()
    );
    await voteAll(f, id, false);
    await f.market.resolveDispute(id);
    expect((await f.market.disputes(id)).penalty).to.equal(S(100));

    for (const v of [D, E, F, G, H]) await register(f, v, S(2000));
    const e = await f.fd.currentEpoch();
    for (const v of [A, B, C, D, E]) await f.fd.connect(v).checkIn();
    const weightBefore = (await f.fd.verifierWeight(e));
    expect(weightBefore).to.equal(S(1000) + S(1000) + S(1100) + S(2000) + S(2000));

    await f.market.connect(f.provider).appeal(id);
    const c1 = await draw(f, id);
    expect(c1.length).to.equal(5);
    for (const a of c1) expect(c0).to.not.include(a);
    await voteAll(f, id, true);
    const rc = await (await f.market.resolveDispute(id)).wait();
    const suspended = rc.logs.flatMap((log) => {
      try { const ev = f.fd.interface.parseLog(log); return ev && ev.name === "VerifierSuspended" ? [ev] : []; }
      catch { return []; }
    });
    expect(suspended.map((ev) => ev.args.verifier.toLowerCase()).sort()).to.deep.equal(
      [A.address, B.address].map((a) => a.toLowerCase()).sort()
    );
    for (const ev of suspended) {
      expect(ev.args.epoch).to.equal(e);
      expect(ev.args.until).to.equal(e + 2n);
    }
    expect(suspended.map((ev) => ev.args.verifier.toLowerCase())).to.not.include(C.address.toLowerCase());
    const penalized = rc.logs.flatMap((log) => {
      try { const ev = f.market.interface.parseLog(log); return ev && ev.name === "VerifierPenalized" ? [ev] : []; }
      catch { return []; }
    });
    expect(penalized.map((ev) => [ev.args.verifier.toLowerCase(), ev.args.amount])).to.deep.equal(
      c0.map((a) => [a.toLowerCase(), S(100)])
    );

    const aInfo = await f.market.verifiers(A.address);
    const bInfo = await f.market.verifiers(B.address);
    const cInfo = await f.market.verifiers(C.address);
    expect(aInfo.bond).to.equal(S(900));
    expect(aInfo.indexPlus1).to.equal(0n);
    expect(bInfo.bond).to.equal(S(900));
    expect(bInfo.indexPlus1).to.equal(0n);
    expect(cInfo.bond).to.equal(S(1000));
    expect(cInfo.indexPlus1).to.not.equal(0n);

    expect(await f.fd.checkedIn(e, A.address)).to.equal(0n);
    expect(await f.fd.checkedIn(e, B.address)).to.equal(0n);
    expect(await f.fd.checkedIn(e, C.address)).to.equal(S(1100)); // partial slash does not rewrite the epoch weight
    const weightAfter = S(1100) + S(2000) + S(2000);
    expect(await f.fd.verifierWeight(e)).to.equal(weightAfter);
    expect(await f.fd.currentEpoch()).to.equal(e);

    await expect(f.fd.connect(A).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
    await expect(f.fd.connect(B).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");

    // Unlocking the residual bond is not a second registry exit: the slash deadline stays.
    const untilA = await f.fd.suspendedUntil(A.address);
    expect(untilA).to.equal(e + 2n);
    await expect(f.market.connect(A).exitVerifier()).to.not.emit(f.fd, "VerifierSuspended");
    expect(await f.fd.suspendedUntil(A.address)).to.equal(untilA);
    await register(f, A, S(1000));
    await expect(f.fd.connect(A).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
    expect((await f.market.verifiers(A.address)).indexPlus1).to.not.equal(0n);

    const pool = S(25); // 2.5 % of the 1000 SUPER budget
    expect((await f.fd.pools(VER, ta, e)).amount).to.equal(pool);
    await nextEpoch(f);
    // A is registered again, so a zero claim is the cleared weight and not only the F-03 registration gate.
    expect(await f.fd.verifierClaimable(ta, e, A.address)).to.equal(0n);
    expect(await f.fd.verifierClaimable(ta, e, B.address)).to.equal(0n); // still unregistered (F-03) and weight 0
    const shareOf = (w) => (pool * w) / weightAfter;
    expect(await f.fd.verifierClaimable(ta, e, C.address)).to.equal(shareOf(S(1100)));
    expect(await f.fd.verifierClaimable(ta, e, D.address)).to.equal(shareOf(S(2000)));
    expect(await f.fd.verifierClaimable(ta, e, E.address)).to.equal(shareOf(S(2000)));
    let paid = 0n;
    for (const [v, w] of [[C, S(1100)], [D, S(2000)], [E, S(2000)]]) {
      const amount = shareOf(w);
      await expect(f.fd.connect(v).claim(VER, ta, e)).to.emit(f.fd, "Claimed").withArgs(VER, ta, e, v.address, amount);
      paid += amount;
    }
    expect(pool - paid).to.be.lessThan(3n);
    await expect(f.fd.connect(A).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
    await expect(f.fd.connect(B).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
    await expect(f.fd.connect(A).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed"); // epoch e+1, suspended until e+2
    // A later epoch would restart the ban if exitVerifier notified again. It keeps the slash deadline.
    const untilB = await f.fd.suspendedUntil(B.address);
    expect(untilB).to.equal(e + 2n);
    await expect(f.market.connect(B).exitVerifier()).to.not.emit(f.fd, "VerifierSuspended");
    expect(await f.fd.suspendedUntil(B.address)).to.equal(untilB);
    await register(f, B, S(1000));
    await expect(f.fd.connect(B).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
    await f.fd.connect(C).checkIn(); // still registered, not suspended
    await nextEpoch(f);
    expect(await f.fd.currentEpoch()).to.equal(e + 2n);
    await f.fd.connect(A).checkIn();
    await f.fd.connect(B).checkIn();
    expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect(await f.token.balanceOf(await f.fd.getAddress())).to.equal(await f.fd.liabilities(ta));
  });

  it("commit-without-reveal below minStake removes the verifier and notifies the fee module", async function () {
    const f = await loadFixture(base);
    const low = f.vs[0];
    const peer = f.vs[1];
    const third = f.vs[2];
    await register(f, low, S(1000));
    await register(f, peer, S(1000));
    await register(f, third, S(1000));
    const ta = await f.token.getAddress();
    const e = await f.fd.currentEpoch();
    const id = await completed(f, S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("f02-nr-low"));
    const c = await draw(f, id);
    const missed = c[2];
    const revealed = c[0];
    await f.fd.connect(await ethers.getSigner(missed)).checkIn();
    await f.fd.connect(await ethers.getSigner(revealed)).checkIn();
    expect(await f.fd.verifierWeight(e)).to.equal(S(2000));

    const dRound = await f.market.disputes(id);
    const rd = await f.market.rounds(id, dRound.round);
    for (let i = 0; i < c.length; i++) {
      await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(true, saltOf(id, 0, i), c[i], id));
    }
    await time.increaseTo(rd.commitDeadline + 1n);
    await f.market.connect(await ethers.getSigner(c[0])).revealVote(id, true, saltOf(id, 0, 0));
    await f.market.connect(await ethers.getSigner(c[1])).revealVote(id, true, saltOf(id, 0, 1));
    await time.increaseTo(rd.revealDeadline + 1n);
    await f.market.resolveDispute(id);
    const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
    if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
    const nr = S(10); // 10 % of the 100 minimum penalty
    const rc = await (await f.market.finalizeDispute(id)).wait();
    const suspended = rc.logs.flatMap((log) => {
      try { const ev = f.fd.interface.parseLog(log); return ev && ev.name === "VerifierSuspended" ? [ev] : []; }
      catch { return []; }
    });
    expect(suspended.map((ev) => ev.args.verifier.toLowerCase())).to.deep.equal([missed.toLowerCase()]);
    expect(suspended[0].args.epoch).to.equal(e);
    expect(suspended[0].args.until).to.equal(e + 2n);
    const penalized = rc.logs.flatMap((log) => {
      try { const ev = f.market.interface.parseLog(log); return ev && ev.name === "VerifierPenalized" ? [ev] : []; }
      catch { return []; }
    });
    expect(penalized.map((ev) => [ev.args.verifier.toLowerCase(), ev.args.amount])).to.deep.equal([[missed.toLowerCase(), nr]]);

    const info = await f.market.verifiers(missed);
    expect(info.bond).to.equal(S(990));
    expect(info.indexPlus1).to.equal(0n);
    expect(await f.fd.checkedIn(e, missed)).to.equal(0n);
    expect(await f.fd.verifierWeight(e)).to.equal(S(1000));
    expect(await f.fd.checkedIn(e, revealed)).to.equal(S(1000));

    const missedSigner = await ethers.getSigner(missed);
    await expect(f.fd.connect(missedSigner).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
    await f.market.connect(missedSigner).exitVerifier();
    await f.staking.connect(missedSigner).stake(S(1000));
    await f.market.connect(missedSigner).registerVerifierWithStake(S(1000));
    await expect(f.fd.connect(missedSigner).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");

    await nextEpoch(f);
    expect(await f.fd.verifierClaimable(ta, e, missed)).to.equal(0n);
    expect(await f.fd.verifierClaimable(ta, e, revealed)).to.equal(S(25));
    await expect(f.fd.connect(await ethers.getSigner(revealed)).claim(VER, ta, e))
      .to.emit(f.fd, "Claimed").withArgs(VER, ta, e, revealed, S(25));
    await expect(f.fd.connect(missedSigner).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
    expect(await f.token.balanceOf(await f.fd.getAddress())).to.equal(await f.fd.liabilities(ta));
  });

  it("a commit-without-reveal that stays above minStake is penalized without suspension or weight loss", async function () {
    const f = await loadFixture(base);
    const ta = await f.token.getAddress();
    for (const v of f.vs.slice(0, 3)) await register(f, v, S(2000));
    const e = await f.fd.currentEpoch();
    const id = await completed(f, S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("f02-nr-high"));
    const c = await draw(f, id);
    await f.fd.connect(await ethers.getSigner(c[2])).checkIn();
    await f.fd.connect(await ethers.getSigner(c[0])).checkIn();
    const weight = await f.fd.verifierWeight(e);
    expect(weight).to.equal(S(4000));
    const d = await f.market.disputes(id);
    const r = await f.market.rounds(id, d.round);
    for (let i = 0; i < c.length; i++) {
      await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(true, saltOf(id, 0, i), c[i], id));
    }
    await time.increaseTo(r.commitDeadline + 1n);
    await f.market.connect(await ethers.getSigner(c[0])).revealVote(id, true, saltOf(id, 0, 0));
    await f.market.connect(await ethers.getSigner(c[1])).revealVote(id, true, saltOf(id, 0, 1));
    await time.increaseTo(r.revealDeadline + 1n);
    await f.market.resolveDispute(id);
    const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
    if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
    const tx = f.market.finalizeDispute(id);
    await expect(tx).to.emit(f.market, "VerifierPenalized").withArgs(id, c[2], S(10));
    await expect(tx).to.not.emit(f.fd, "VerifierSuspended");
    const stayed = await f.market.verifiers(c[2]);
    expect(stayed.bond).to.equal(S(1990));
    expect(stayed.indexPlus1).to.not.equal(0n);
    expect(await f.fd.checkedIn(e, c[2])).to.equal(S(2000));
    expect(await f.fd.verifierWeight(e)).to.equal(weight);
    await nextEpoch(f);
    const half = (S(25) * S(2000)) / weight;
    expect(await f.fd.verifierClaimable(ta, e, c[2])).to.equal(half);
    expect(await f.fd.verifierClaimable(ta, e, c[0])).to.equal(half);
    await expect(f.fd.connect(await ethers.getSigner(c[2])).claim(VER, ta, e))
      .to.emit(f.fd, "Claimed").withArgs(VER, ta, e, c[2], half);
    const now = await f.fd.currentEpoch();
    await f.fd.connect(await ethers.getSigner(c[2])).checkIn();
    expect(await f.fd.checkedIn(now, c[2])).to.equal(S(1990));
    expect(await f.token.balanceOf(await f.fd.getAddress())).to.equal(await f.fd.liabilities(ta));
  });

  it("a pure no-show is not penalized and is not suspended (C2 still holds)", async function () {
    const f = await loadFixture(base);
    for (const v of f.vs.slice(0, 3)) await register(f, v, S(1000));
    const ta = await f.token.getAddress();
    const e = await f.fd.currentEpoch();
    const id = await completed(f, S(1000));
    await f.market.connect(f.challenger).challengeJob(id, ethers.id("f02-noshow"));
    const c = await draw(f, id);
    const missed = c[2];
    const voter = c[0];
    await f.fd.connect(await ethers.getSigner(missed)).checkIn();
    await f.fd.connect(await ethers.getSigner(voter)).checkIn();
    const weight = await f.fd.verifierWeight(e);
    const d = await f.market.disputes(id);
    const r = await f.market.rounds(id, d.round);
    for (const i of [0, 1]) {
      await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(true, saltOf(id, 0, i), c[i], id));
    }
    await time.increaseTo(r.commitDeadline + 1n);
    for (const i of [0, 1]) {
      await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, true, saltOf(id, 0, i));
    }
    await time.increaseTo(r.revealDeadline + 1n);
    await f.market.resolveDispute(id);
    const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
    if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
    const tx = f.market.finalizeDispute(id);
    await expect(tx).to.emit(f.market, "VerifierAbsent").withArgs(id, missed);
    await expect(tx).to.not.emit(f.market, "VerifierPenalized");
    await expect(tx).to.not.emit(f.fd, "VerifierSuspended");
    expect((await f.market.verifiers(missed)).bond).to.equal(S(1000));
    expect((await f.market.verifiers(missed)).indexPlus1).to.not.equal(0n);
    expect(await f.fd.checkedIn(e, missed)).to.equal(S(1000));
    expect(await f.fd.verifierWeight(e)).to.equal(weight);
    await nextEpoch(f);
    const half = S(25) / 2n;
    expect(await f.fd.verifierClaimable(ta, e, missed)).to.equal(half);
    expect(await f.fd.verifierClaimable(ta, e, voter)).to.equal(half);
    await f.fd.connect(await ethers.getSigner(missed)).checkIn();
  });

  it("the marketplace constructor rejects a zero fee distributor, and the runtime stays under EIP-170", async function () {
    const f = await loadFixture(base);
    expect(await f.market.feeDistributor()).to.not.equal(ethers.ZeroAddress);
    const mock = await (await ethers.getContractFactory("LocalVrfCoordinatorMock")).deploy();
    const sub = await mock.nextSubscription();
    await mock.createSubscription();
    await mock.fundSubscription(sub, 10000);
    const cfg = {
      coordinator: await mock.getAddress(),
      subscriptionId: sub,
      keyHash: ethers.id("LOCAL_ONLY"),
      confirmations: 3,
      callbackGasLimit: 2500000,
      nativePayment: false,
    };
    const seats = await (await ethers.getContractFactory("SuperionMarketV3Seats")).deploy();
    const Factory = await ethers.getContractFactory("SuperionJobMarketplaceV3");
    await expect(Factory.deploy(
      await f.token.getAddress(), await f.staking.getAddress(), f.admin.address, f.admin.address, f.admin.address,
      f.treasury.address, PF, cfg, ethers.ZeroAddress, await seats.getAddress()
    )).to.be.reverted;

    const art = require("../artifacts/contracts/v3/SuperionJobMarketplaceV3.sol/SuperionJobMarketplaceV3.json");
    const runtime = (art.deployedBytecode.length - 2) / 2;
    const deployed = await ethers.provider.getCode(await f.market.getAddress());
    expect((deployed.length - 2) / 2).to.equal(runtime);
    // Instrumentation inflates the runtime (about 24,357 -> 57,017). The absolute EIP-170
    // check stays in force for `hardhat test`; coverage only checks that the deployed
    // code still matches the artifact that was just compiled.
    if (!underCoverage()) {
      expect(runtime).to.equal(24357); // 14 Dec 2026 audit fixes; 7 Dec deployment was 24,031 (margin 545)
      expect(EIP170 - runtime).to.equal(219);
    }
  });
});
