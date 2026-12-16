// LOCAL Hardhat only. No contract changes.
// Covers paths the 16 Dec 2026 coverage run never executed, using the 14 Dec Base Sepolia
// parameter set (scripts/v3/config.cjs MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29):
// noCommitPenaltyBps and noRevealPenaltyBps are both 10000.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const H = require("../helpers/filing-shortage-fixture.cjs");
const { legacyFactory } = require("../helpers/legacy-vrf-fixture.cjs");
const { deployLocalSafe, safeCall } = require("../helpers/local-safe.cjs");
const { governedDeploy, DELAY } = require("../helpers/governed-deploy.cjs");
const {
  MARKETPLACE_V3_PARAMS_TESTNET: P,
  MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29: FULL,
} = require("../scripts/v3/config.cjs");

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const abi = ethers.AbiCoder.defaultAbiCoder();
const DAY = 86400;
let saltN = 0;

async function termsOf(market) {
  return ethers.getContractAt("MissionTerms", await market.terms());
}
async function fdOf(market) {
  return ethers.getContractAt("SuperionFeeDistributor", await market.feeDistributor());
}
async function applyDeployedParams(f) {
  const terms = await termsOf(f.market);
  await terms.setParams(FULL);
  return terms;
}
async function fundOutsider(f, bond) {
  const { outsider } = f;
  await f.token.transfer(outsider.address, S(20000));
  await f.token.connect(outsider).approve(await f.staking.getAddress(), ethers.MaxUint256);
  await f.token.connect(outsider).approve(await f.market.getAddress(), ethers.MaxUint256);
  await f.staking.connect(outsider).stake(S(10000));
  await f.market.connect(outsider).registerVerifierWithStake(bond);
}
function saltFor(id, who) {
  return ethers.id("cov-" + id.toString() + "-" + who.toLowerCase());
}
async function commitReveal(market, id, who, valid) {
  const signer = await ethers.getSigner(who);
  const salt = saltFor(id, who);
  const hash = ethers.keccak256(abi.encode(["bool", "bytes32", "address", "uint256"], [valid, salt, who, id]));
  await market.connect(signer).commitVote(id, hash);
}
async function reveal(market, id, who, valid) {
  await market.connect(await ethers.getSigner(who)).revealVote(id, valid, saltFor(id, who));
}
async function waitOutVoting(market, id) {
  const round = await market.rounds(id, 0);
  if (BigInt(await time.latest()) <= round.revealDeadline) await time.increaseTo(round.revealDeadline + 1n);
}
async function voteAllBut(market, id, committee, silent) {
  const skip = new Set(silent.map((a) => a.toLowerCase()));
  const speakers = committee.filter((a) => !skip.has(a.toLowerCase()));
  for (const seat of speakers) await commitReveal(market, id, seat, true);
  const round = await market.rounds(id, 0);
  if (speakers.length > 0) {
    await time.increaseTo(round.commitDeadline + 1n);
    for (const seat of speakers) await reveal(market, id, seat, true);
  }
  await waitOutVoting(market, id);
  return speakers;
}
async function openSeated(f, jurors) {
  await H.keep(f, jurors);
  const id = await H.completed(f);
  await H.fileChallenge(f, id);
  const committee = await H.draw(f, id);
  expect(committee.length).to.equal(3);
  return { id, committee };
}
function suspensions(fd, receipt) {
  return receipt.logs.flatMap((log) => {
    try {
      const ev = fd.interface.parseLog(log);
      return ev && ev.name === "VerifierSuspended" ? [ev] : [];
    } catch {
      return [];
    }
  });
}
async function advanceOneEpoch(fd) {
  const end = await fd.currentEnd();
  if (end > BigInt(await time.latest())) await time.setNextBlockTimestamp(end);
  await fd.poke();
}

describe("coverage gaps 2026-12-16 (local only)", function () {
  describe("LIVENESS no-commit suspension at the 14 Dec parameters", function () {
    it("a surplus-bond juror who never commits is slashed and suspended; a second miss in the same epoch does not extend it; check-in returns after inactivityEpochs", async function () {
      const f = await loadFixture(H.fixture);
      const terms = await applyDeployedParams(f);
      const fd = await fdOf(f.market);
      const rich = f.outsider;
      await fundOutsider(f, S(2000));
      const epoch = await fd.currentEpoch();
      const inactivity = await fd.inactivityEpochs();
      await fd.connect(rich).checkIn();
      expect(await fd.checkedIn(epoch, rich.address)).to.equal(S(2000));

      const jurors = [rich, f.vs[0], f.vs[1]];
      const first = await openSeated(f, jurors);
      expect(await terms.noCommitPenaltyBps(first.id)).to.equal(10000n);
      const penalty = (await f.market.disputes(first.id)).penalty;
      expect(penalty).to.equal(S(100)); // 5 % of 1000, clamped up to minPenalty
      await voteAllBut(f.market, first.id, first.committee, [rich.address]);
      await f.market.resolveDispute(first.id);
      await time.increaseTo((await f.market.effectiveProtectedDeadline(first.id)) + 1n);

      const tx = await f.market.finalizeDispute(first.id);
      await expect(tx).to.emit(f.market, "VerifierAbsent").withArgs(first.id, rich.address);
      await expect(tx).to.emit(f.market, "VerifierPenalized").withArgs(first.id, rich.address, penalty);
      await expect(tx).to.emit(fd, "VerifierSuspended").withArgs(rich.address, epoch, epoch + 1n + inactivity);

      const info = await f.market.verifiers(rich.address);
      expect(info.bond).to.equal(S(2000) - penalty);
      expect(info.indexPlus1).to.not.equal(0n);
      expect(await fd.suspendedUntil(rich.address)).to.equal(epoch + 1n + inactivity);
      expect(await fd.checkedIn(epoch, rich.address)).to.equal(S(2000)); // already recorded weight is kept
      expect(await f.staking.balanceOf(rich.address)).to.equal(S(10000) - penalty);
      await expect(fd.connect(rich).checkIn()).to.be.revertedWithCustomError(fd, "NotAllowed");

      const second = await openSeated(f, jurors);
      await voteAllBut(f.market, second.id, second.committee, [rich.address]);
      await f.market.resolveDispute(second.id);
      await time.increaseTo((await f.market.effectiveProtectedDeadline(second.id)) + 1n);
      const again = await (await f.market.finalizeDispute(second.id)).wait();
      expect(suspensions(fd, again)).to.deep.equal([]);
      expect(await fd.suspendedUntil(rich.address)).to.equal(epoch + 1n + inactivity);
      expect(await fd.checkedIn(epoch, rich.address)).to.equal(S(2000));
      expect((await f.market.verifiers(rich.address)).bond).to.equal(S(2000) - penalty * 2n);

      const until = await fd.suspendedUntil(rich.address);
      while ((await fd.currentEpoch()) + 1n < until) await advanceOneEpoch(fd);
      await expect(fd.connect(rich).checkIn()).to.be.revertedWithCustomError(fd, "NotAllowed");
      await advanceOneEpoch(fd);
      expect(await fd.currentEpoch()).to.equal(until);
      await fd.connect(rich).checkIn();
      expect(await fd.checkedIn(until, rich.address)).to.equal(S(2000) - penalty * 2n);
    });

    it("a minimum-bond juror who never commits is removed and reported inactive; the recorded weight is cleared", async function () {
      const f = await loadFixture(H.fixture);
      await applyDeployedParams(f);
      const fd = await fdOf(f.market);
      const poor = f.vs[0];
      const epoch = await fd.currentEpoch();
      await fd.connect(poor).checkIn();
      expect(await fd.checkedIn(epoch, poor.address)).to.equal(S(1000));
      const { id, committee } = await openSeated(f, [poor, f.vs[1], f.vs[2]]);
      await voteAllBut(f.market, id, committee, [poor.address]);
      await f.market.resolveDispute(id);
      await time.increaseTo((await f.market.effectiveProtectedDeadline(id)) + 1n);
      const tx = await f.market.finalizeDispute(id);
      await expect(tx).to.emit(f.market, "VerifierPenalized").withArgs(id, poor.address, S(100));
      await expect(tx).to.emit(fd, "VerifierSuspended").withArgs(poor.address, epoch, epoch + 1n + (await fd.inactivityEpochs()));
      const info = await f.market.verifiers(poor.address);
      expect(info.indexPlus1).to.equal(0n);
      expect(info.bond).to.equal(S(900));
      expect(await fd.checkedIn(epoch, poor.address)).to.equal(0n);
      expect(await f.staking.balanceOf(poor.address)).to.equal(S(9900));
      await expect(fd.connect(poor).checkIn()).to.be.revertedWithCustomError(fd, "NotAllowed");
    });

    it("round-0 emergencyRelease suspends a surplus-bond no-commit juror and removes a minimum-bond one", async function () {
      const f = await loadFixture(H.fixture);
      await applyDeployedParams(f);
      const fd = await fdOf(f.market);
      const rich = f.outsider;
      const poor = f.vs[0];
      await fundOutsider(f, S(2000));
      const epochBefore = await fd.currentEpoch();
      await fd.connect(rich).checkIn();
      await fd.connect(poor).checkIn();
      expect(await fd.checkedIn(epochBefore, rich.address)).to.equal(S(2000));
      expect(await fd.checkedIn(epochBefore, poor.address)).to.equal(S(1000));

      const { id, committee } = await openSeated(f, [rich, poor, f.vs[1]]);
      expect(committee.map((a) => a.toLowerCase())).to.include(rich.address.toLowerCase());
      await waitOutVoting(f.market, id);
      await expect(f.market.resolveDispute(id)).to.be.revertedWithCustomError(f.market, "NoMajority");
      await f.market.resolveStale(id);
      expect((await f.market.disputes(id)).phase).to.equal(5n); // Arbitration
      await time.increase(30 * DAY + 1);

      const providerBefore = await f.token.balanceOf(f.provider.address);
      const tx = await f.market.emergencyRelease(id);
      await expect(tx).to.emit(f.market, "VerifierPenalized").withArgs(id, rich.address, S(100));
      await expect(tx).to.emit(f.market, "VerifierPenalized").withArgs(id, poor.address, S(100));
      await expect(tx).to.emit(fd, "VerifierSuspended");

      expect((await f.market.jobs(id)).status).to.equal(5n); // Finalized: provider paid, creator not refunded
      // 10 % fee on 1000 leaves 900, and the untouched 100 bond also goes to the provider.
      expect((await f.token.balanceOf(f.provider.address)) - providerBefore).to.equal(S(1000));

      const richInfo = await f.market.verifiers(rich.address);
      expect(richInfo.indexPlus1).to.not.equal(0n);
      expect(richInfo.bond).to.equal(S(1900));
      expect(await fd.checkedIn(epochBefore, rich.address)).to.equal(S(2000));
      const e = await fd.currentEpoch();
      const inactivity = await fd.inactivityEpochs();
      expect(await fd.suspendedUntil(rich.address)).to.equal(e + 1n + inactivity);
      await expect(fd.connect(rich).checkIn()).to.be.revertedWithCustomError(fd, "NotAllowed");

      const poorInfo = await f.market.verifiers(poor.address);
      expect(poorInfo.indexPlus1).to.equal(0n);
      expect(poorInfo.bond).to.equal(S(900));
      // The 30-day wait crosses the fee epoch boundary. onVerifierInactive advances first, then
      // clears the new epoch (which has no weight). The epoch they actually checked in keeps its weight.
      // That interaction is pinned by the suspected-bug test below.
      if ((await fd.currentEpoch()) === epochBefore) {
        expect(await fd.checkedIn(epochBefore, poor.address)).to.equal(0n);
      } else {
        expect(await fd.checkedIn(epochBefore, poor.address)).to.equal(S(1000));
      }
    });

    it("SUSPECTED BUG: onVerifierInactive advances the epoch before clearing weight, so a removal that closes the epoch dilutes the verifier pool", async function () {
      const f = await loadFixture(H.fixture);
      const terms = await termsOf(f.market);
      // 10 % fee, 25 % of the fee to checked-in verifiers. A 1000 SUPER job puts 25 SUPER in the pool.
      await terms.setParams({ ...H.P, feeBps: 1000, treasuryShareBps: 5000, verifierShareBps: 2500, burnShareBps: 500 });
      const fd = await fdOf(f.market);
      const leaver = f.vs[0];
      const stayer = f.vs[1];
      const epoch = await fd.currentEpoch();
      await fd.connect(leaver).checkIn();
      await fd.connect(stayer).checkIn();
      expect(await fd.checkedIn(epoch, leaver.address)).to.equal(S(1000));
      expect(await fd.checkedIn(epoch, stayer.address)).to.equal(S(1000));

      const id = await H.completed(f);
      await time.increaseTo((await f.market.effectiveProtectedDeadline(id)) + 1n);
      await f.market.finalizeJob(id);
      const token = await f.token.getAddress();
      const pool = (await fd.pools(0, token, epoch)).amount;
      expect(pool).to.equal(S(25));

      // Sit on the epoch boundary without poking. The exit itself is what closes the epoch.
      await time.increaseTo(await fd.currentEnd());
      await f.market.connect(leaver).exitVerifier();
      expect(await fd.currentEpoch()).to.equal(epoch + 1n);
      // Notice on onVerifierInactive: current-epoch weight goes to 0. _advance runs first, so the epoch
      // that just closed keeps the leaver's weight. The leaver cannot claim (no longer registered), and
      // the stayer is paid half instead of the whole pool. Same-epoch exit does clear the weight; this
      // only happens when the call is also the epoch boundary.
      expect(await fd.checkedIn(epoch, leaver.address)).to.equal(S(1000));
      expect(await fd.verifierWeight(epoch)).to.equal(S(2000));
      expect(await fd.verifierClaimable(token, epoch, leaver.address)).to.equal(0n);
      expect(await fd.verifierClaimable(token, epoch, stayer.address)).to.equal(pool / 2n);
      await expect(fd.connect(leaver).claim(0, token, epoch)).to.be.revertedWithCustomError(fd, "NothingToClaim");
      await expect(fd.connect(stayer).claim(0, token, epoch)).to.emit(fd, "Claimed").withArgs(0, token, epoch, stayer.address, pool / 2n);
    });
  });

  describe("market and seats branches the suite never took", function () {
    async function base() {
      return H.fixture();
    }

    it("maxJobBudgetForToken returns the SUPER cap, and 0 for a token that is not allowed", async function () {
      const f = await loadFixture(base);
      const cap = await f.market.maxJobBudget();
      expect(cap).to.be.gt(0n);
      expect(await f.market.maxJobBudgetForToken(await f.token.getAddress())).to.equal(cap);
      expect(await f.market.maxJobBudgetForToken(f.outsider.address)).to.equal(0n);
      expect(await f.market.maxJobBudgetForToken(ethers.ZeroAddress)).to.equal(0n);
    });

    it("majorityOf on an empty committee is undecided, and drawRequestOpen is false outside a dispute", async function () {
      const f = await loadFixture(base);
      const id = await f.market.nextJobId();
      await f.market.connect(f.creator).createJob(S(1000), 3600, "empty-committee");
      expect(await f.market.majorityOf(id)).to.deep.equal([false, false]);
      expect(await f.market.majorityOf(999)).to.deep.equal([false, false]);
      expect(await f.market.drawRequestOpen(id, 0)).to.equal(false);
      expect(await f.market.drawRequestOpen(id, 1)).to.equal(false);
    });

    it("createJob rejects a zero budget, a zero or over-long duration, an empty URI, and a zero payment token", async function () {
      const f = await loadFixture(base);
      const year = 365n * BigInt(DAY) + 1n;
      await expect(f.market.connect(f.creator).createJob(0, 3600, "x")).to.be.revertedWithCustomError(f.market, "InvalidParams");
      await expect(f.market.connect(f.creator).createJob(S(1000), 0, "x")).to.be.revertedWithCustomError(f.market, "InvalidParams");
      await expect(f.market.connect(f.creator).createJob(S(1000), year, "x")).to.be.revertedWithCustomError(f.market, "InvalidParams");
      await expect(f.market.connect(f.creator).createJob(S(1000), 3600, "")).to.be.revertedWithCustomError(f.market, "InvalidParams");
      await expect(
        f.market.connect(f.creator).createJobWithToken(ethers.ZeroAddress, S(1000), 3600, "x")
      ).to.be.revertedWithCustomError(f.market, "InvalidParams");
    });

    it("submitResult rejects the wrong caller, an empty URI, a job that is not assigned, and one past its deadline", async function () {
      const f = await loadFixture(base);
      const openId = await f.market.nextJobId();
      await f.market.connect(f.creator).createJob(S(1000), 3600, "submit-guards");
      await expect(f.market.connect(f.provider).submitResult(openId, "early")).to.be.revertedWithCustomError(f.market, "NotAllowed");
      await f.market.connect(f.provider).assignJob(openId);
      await expect(f.market.connect(f.creator).submitResult(openId, "nope")).to.be.revertedWithCustomError(f.market, "NotAllowed");
      await expect(f.market.connect(f.provider).submitResult(openId, "")).to.be.revertedWithCustomError(f.market, "InvalidParams");

      const lateId = await f.market.nextJobId();
      await f.market.connect(f.creator).createJob(S(1000), 3600, "submit-late");
      await f.market.connect(f.provider).assignJob(lateId);
      await time.increase(3601);
      await expect(f.market.connect(f.provider).submitResult(lateId, "late")).to.be.revertedWithCustomError(f.market, "InvalidState");
      const done = await H.completed(f);
      await expect(f.market.connect(f.provider).submitResult(done, "again")).to.be.revertedWithCustomError(f.market, "InvalidState");
    });

    it("commitVote rejects a zero hash, and revealVote rejects a reveal before the commit window ends", async function () {
      const f = await loadFixture(base);
      const id = await H.completed(f);
      await H.fileChallenge(f, id);
      const committee = await H.draw(f, id);
      const juror = await ethers.getSigner(committee[0]);
      await expect(f.market.connect(juror).commitVote(id, ethers.ZeroHash)).to.be.revertedWithCustomError(f.market, "BadCommit");
      await commitReveal(f.market, id, committee[0], true);
      await expect(f.market.connect(juror).revealVote(id, true, saltFor(id, committee[0]))).to.be.revertedWithCustomError(
        f.market,
        "TooEarly"
      );
    });

    it("assignJob rejects an expired open job and a job that is no longer open; releaseUndelivered rejects a non-creator", async function () {
      const f = await loadFixture(base);
      const expired = await f.market.nextJobId();
      await f.market.connect(f.creator).createJob(S(1000), 3600, "assign-expired");
      await time.increase(3601);
      await expect(f.market.connect(f.provider).assignJob(expired)).to.be.revertedWithCustomError(f.market, "InvalidState");

      const id = await H.completed(f);
      await expect(f.market.connect(f.provider).assignJob(id)).to.be.revertedWithCustomError(f.market, "InvalidState");
      await expect(f.market.connect(f.creator).releaseUndelivered(id, true)).to.be.revertedWithCustomError(f.market, "InvalidState");

      const assigned = await f.market.nextJobId();
      await f.market.connect(f.creator).createJob(S(1000), 7 * DAY, "release-caller");
      await f.market.connect(f.provider).assignJob(assigned);
      await expect(f.market.connect(f.provider).releaseUndelivered(assigned, true)).to.be.revertedWithCustomError(
        f.market,
        "NotAllowed"
      );
    });

    it("a pause rejects the whenNotPaused entry points", async function () {
      const f = await loadFixture(base);
      await f.market.pause();
      const id = 0;
      const superToken = await f.token.getAddress();
      const calls = [
        () => f.market.connect(f.creator).createJob(S(1000), 3600, "paused"),
        () => f.market.connect(f.creator).createJobWithToken(superToken, S(1000), 3600, "paused"),
        () => f.market.connect(f.creator).cancelJob(id),
        () => f.market.connect(f.creator).releaseUndelivered(id, true),
        () => f.market.connect(f.challenger).challengeJob(id, ethers.id("paused")),
        () => f.market.connect(f.challenger).challengeJobInPaymentToken(id, ethers.id("paused")),
        () => f.market.resolveDispute(id),
        () => f.market.connect(f.creator).appeal(id),
        () => f.market.connect(f.outsider).arbitrate(id, true),
        () => f.market.connect(f.provider).assignJob(id),
        () => f.market.connect(f.creator).reclaimExpired(id),
      ];
      for (const call of calls) await expect(call()).to.be.revertedWithCustomError(f.market, "EnforcedPause");
      await f.market.unpause();
    });

    it("the marketplace constructor rejects a zero token, a zero staking contract, and a zero admin", async function () {
      const f = await loadFixture(base);
      const mock = await (await ethers.getContractFactory("LocalVrfCoordinatorMock")).deploy();
      const cfg = {
        coordinator: await mock.getAddress(),
        subscriptionId: 1n,
        keyHash: ethers.id("LOCAL_ONLY"),
        confirmations: 3,
        callbackGasLimit: 250000,
        nativePayment: false,
      };
      const Factory = await ethers.getContractFactory("SuperionJobMarketplaceV3");
      const token = await f.token.getAddress();
      const staking = await f.staking.getAddress();
      const admin = f.admin.address;
      const z = ethers.ZeroAddress;
      await expect(Factory.deploy(z, staking, admin, admin, admin, admin, P, cfg, z, z)).to.be.revertedWithCustomError(
        Factory,
        "InvalidParams"
      );
      await expect(Factory.deploy(token, z, admin, admin, admin, admin, P, cfg, z, z)).to.be.revertedWithCustomError(
        Factory,
        "InvalidParams"
      );
      await expect(Factory.deploy(token, staking, z, admin, admin, admin, P, cfg, z, z)).to.be.revertedWithCustomError(
        Factory,
        "InvalidParams"
      );
    });
  });

  describe("fee distributor and staking guards", function () {
    it("the fee distributor constructor rejects a zero address, and only the market may suspendForMissedDuty", async function () {
      const f = await loadFixture(H.fixture);
      const FD = await ethers.getContractFactory("SuperionFeeDistributor");
      const token = await f.token.getAddress();
      const staking = await f.staking.getAddress();
      const market = await f.market.getAddress();
      const z = ethers.ZeroAddress;
      await expect(FD.deploy(z, token, staking)).to.be.revertedWithCustomError(FD, "InvalidParams");
      await expect(FD.deploy(market, z, staking)).to.be.revertedWithCustomError(FD, "InvalidParams");
      await expect(FD.deploy(market, token, z)).to.be.revertedWithCustomError(FD, "InvalidParams");
      const fd = await fdOf(f.market);
      await expect(fd.connect(f.outsider).suspendForMissedDuty(f.vs[0].address)).to.be.revertedWithCustomError(fd, "OnlyMarket");
    });

    it("an epoch that opened with zero staked supply makes a later USDC staker share unclaimable, and rollover can move it", async function () {
      const [admin, creator, provider, v1, v2, v3] = await ethers.getSigners();
      const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
      const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
      const market = await (await legacyFactory()).deploy(
        await token.getAddress(),
        await staking.getAddress(),
        admin.address,
        admin.address,
        admin.address,
        admin.address,
        P
      );
      await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
      const fd = await fdOf(market);
      const openedAt = await fd.epochStart(0);
      await time.increase(5);
      expect(await staking.getPastTotalSupply(openedAt)).to.equal(0n);

      const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
      await market.setPaymentToken(await usdc.getAddress(), true, U(5000), 10n ** 12n);
      for (const a of [creator, provider, v1, v2, v3]) {
        await token.transfer(a.address, S(20000));
        await token.connect(a).approve(await staking.getAddress(), ethers.MaxUint256);
        await token.connect(a).approve(await market.getAddress(), ethers.MaxUint256);
        await usdc.mint(a.address, U(10000));
        await usdc.connect(a).approve(await market.getAddress(), ethers.MaxUint256);
      }
      await staking.connect(provider).stake(S(5000));
      for (const v of [v1, v2, v3]) {
        await staking.connect(v).stake(S(2000));
        await market.connect(v).registerVerifier();
      }
      const id = await market.nextJobId();
      await market.connect(creator).createJobWithToken(await usdc.getAddress(), U(1000), 3600, "zero-supply-epoch");
      await market.connect(provider).assignJob(id);
      await market.connect(provider).submitResult(id, "delivered");
      await time.increaseTo((await market.effectiveProtectedDeadline(id)) + 1n);
      await market.finalizeJob(id);

      await advanceOneEpoch(fd);
      const pool = (await fd.pools(1, await usdc.getAddress(), 0)).amount;
      expect(pool).to.be.gt(0n);
      expect(await fd.stakerClaimable(await usdc.getAddress(), 0, provider.address)).to.equal(0n);
      await expect(fd.rollover(1, await usdc.getAddress(), 0)).to.emit(fd, "RolledOver");
      expect((await fd.pools(1, await usdc.getAddress(), await fd.currentEpoch())).amount).to.equal(pool);
    });

    it("staking exposes CLOCK_MODE, refuses transfers, and rejects zero amounts", async function () {
      const f = await loadFixture(H.fixture);
      const staking = f.staking;
      const v = f.vs[4];
      expect(await staking.CLOCK_MODE()).to.equal("mode=timestamp");
      expect(await staking.clock()).to.equal(BigInt(await time.latest()));
      await expect(staking.connect(v).approve(f.outsider.address, 1)).to.be.revertedWithCustomError(staking, "NonTransferable");
      await expect(staking.connect(v).transfer(f.outsider.address, 1)).to.be.revertedWithCustomError(staking, "NonTransferable");
      // approve always reverts, so an allowance cannot be set and transferFrom stops in ERC20 before the hook.
      await expect(staking.connect(v).transferFrom(v.address, f.outsider.address, 1)).to.be.revertedWithCustomError(
        staking,
        "ERC20InsufficientAllowance"
      );
      await expect(staking.connect(v).stake(0)).to.be.revertedWithCustomError(staking, "ZeroAmount");
      await expect(staking.connect(v).requestUnstake(0)).to.be.revertedWithCustomError(staking, "ZeroAmount");
      await expect(staking.depositRewards(0)).to.be.revertedWithCustomError(staking, "ZeroAmount");
      await expect(staking.connect(f.outsider).completeUnstake()).to.be.revertedWithCustomError(staking, "NothingToUnstake");

      await f.market.connect(v).exitVerifier();
      await f.market.connect(v).registerVerifierWithStake(S(10000));
      expect(await staking.availableStake(v.address)).to.equal(0n);

      await staking.grantRole(await staking.OPERATOR_ROLE(), f.admin.address);
      const locked = await staking.lockedStake(v.address);
      await staking.connect(f.admin).slash(v.address, 0);
      expect(await staking.lockedStake(v.address)).to.equal(locked);

      const free = f.vs[5];
      const available = await staking.availableStake(free.address);
      await staking.connect(free).requestUnstake(available);
      await expect(staking.connect(free).completeUnstake()).to.be.revertedWithCustomError(staking, "UnbondingNotFinished");
    });
  });

  describe("timelock branches", function () {
    async function gov() {
      const g = await governedDeploy(ethers, P);
      g.TL = await g.timelock.getAddress();
      g.S = await g.safe.getAddress();
      return g;
    }
    async function asSafe(safeAddress) {
      await network.provider.send("hardhat_impersonateAccount", [safeAddress]);
      await network.provider.send("hardhat_setBalance", [safeAddress, "0xDE0B6B3A7640000"]);
      return ethers.getSigner(safeAddress);
    }
    async function scheduleAndWait(timelock, safeAddress, target, data) {
      const s = await asSafe(safeAddress);
      const salt = ethers.id("cov-tl-" + saltN++);
      await timelock.connect(s).schedule(target, 0, data, ethers.ZeroHash, salt, DELAY);
      await time.increase(DELAY);
      return () => timelock.connect(s).execute(target, 0, data, ethers.ZeroHash, salt);
    }

    it("updateSafe rejects the current safe, a guard with a different codehash, and a threshold below 2", async function () {
      const g = await loadFixture(gov);
      const same = await scheduleAndWait(g.timelock, g.S, g.TL, g.timelock.interface.encodeFunctionData("updateSafe", [g.S]));
      await expect(same()).to.be.revertedWithCustomError(g.timelock, "InvalidGovernanceSafe").withArgs(g.S);

      const signers = await ethers.getSigners();
      const owners = signers.slice(3, 6);
      const otherHash = await deployLocalSafe(ethers, owners, g.deployer, { guard: false });
      const otherAddr = await otherHash.safe.getAddress();
      // The only guard in this repo is SafeLocalGuard, so a second deployment has the same codehash.
      // A tiny runtime that answers supportsInterface(bytes4) with true lets the Safe store a guard
      // whose codehash is not the one the timelock pinned.
      const fakeGuard = ethers.getAddress("0x00000000000000000000000000000000000000a1");
      await network.provider.send("hardhat_setCode", [fakeGuard, "0x600160005260206000f3"]);
      await safeCall(
        ethers,
        otherHash.safe,
        otherAddr,
        otherHash.safe.interface.encodeFunctionData("setGuard", [fakeGuard]),
        owners,
        g.deployer
      );
      const wrongGuard = await scheduleAndWait(
        g.timelock,
        g.S,
        g.TL,
        g.timelock.interface.encodeFunctionData("updateSafe", [otherAddr])
      );
      await expect(wrongGuard()).to.be.revertedWithCustomError(g.timelock, "InvalidGovernanceSafe").withArgs(otherAddr);

      const low = await deployLocalSafe(ethers, signers.slice(8, 11), g.deployer, { guard: false });
      const lowAddr = await low.safe.getAddress();
      await safeCall(
        ethers,
        low.safe,
        lowAddr,
        low.safe.interface.encodeFunctionData("changeThreshold", [1]),
        signers.slice(8, 11),
        g.deployer
      );
      expect(await low.safe.getThreshold()).to.equal(1n);
      const lowExec = await scheduleAndWait(g.timelock, g.S, g.TL, g.timelock.interface.encodeFunctionData("updateSafe", [lowAddr]));
      await expect(lowExec()).to.be.revertedWithCustomError(g.timelock, "InvalidGovernanceSafe").withArgs(lowAddr);
      expect(await g.timelock.safe()).to.equal(g.S);
    });

    it("updateMarket rejects a different SUPER token and a market that does not name this timelock as admin", async function () {
      const g = await loadFixture(gov);
      const otherToken = await (await ethers.getContractFactory("SuperionToken")).deploy(g.deployer.address);
      const wrongToken = await (await legacyFactory()).deploy(
        await otherToken.getAddress(),
        await g.staking.getAddress(),
        g.TL,
        g.S,
        g.S,
        g.treasury.address,
        P
      );
      const tokenExec = await scheduleAndWait(g.timelock, g.S, g.TL, g.timelock.interface.encodeFunctionData("updateMarket", [await wrongToken.getAddress()]));
      await expect(tokenExec()).to.be.revertedWithCustomError(g.timelock, "InvalidOfficialMarket").withArgs(await wrongToken.getAddress());

      const notAdmin = await (await legacyFactory()).deploy(
        await g.token.getAddress(),
        await g.staking.getAddress(),
        g.deployer.address,
        g.S,
        g.S,
        g.treasury.address,
        P
      );
      const roleExec = await scheduleAndWait(g.timelock, g.S, g.TL, g.timelock.interface.encodeFunctionData("updateMarket", [await notAdmin.getAddress()]));
      await expect(roleExec()).to.be.revertedWithCustomError(g.timelock, "InvalidOfficialMarket").withArgs(await notAdmin.getAddress());
      expect(await g.timelock.officialMarket()).to.equal(await g.market.getAddress());
    });

    it("updateMarket leaves the previous operator in place when this timelock is not the staking admin", async function () {
      const [deployer, treasury] = await ethers.getSigners();
      const owners = (await ethers.getSigners()).slice(17, 20);
      const { safe } = await deployLocalSafe(ethers, owners, deployer);
      const S = await safe.getAddress();
      const n0 = await ethers.provider.getTransactionCount(deployer.address);
      const predicted = ethers.getCreateAddress({ from: deployer.address, nonce: n0 + 8 });
      const timelock = await (await ethers.getContractFactory("SuperionGovernanceTimelock")).deploy(
        DELAY,
        [S],
        [S],
        ethers.ZeroAddress,
        predicted
      );
      const TL = await timelock.getAddress();
      const token = await (await ethers.getContractFactory("SuperionToken")).deploy(deployer.address);
      const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), deployer.address, 60);
      const market = await (await legacyFactory()).deploy(await token.getAddress(), await staking.getAddress(), TL, S, S, treasury.address, P);
      expect(await market.getAddress()).to.equal(predicted);
      const op = await staking.OPERATOR_ROLE();
      await staking.grantRole(op, await market.getAddress());
      expect(await staking.hasRole(ethers.ZeroHash, TL)).to.equal(false);
      expect(await staking.totalSupply()).to.equal(0n);

      const market2 = await (await legacyFactory()).deploy(await token.getAddress(), await staking.getAddress(), TL, S, S, treasury.address, P);
      const exec = await scheduleAndWait(timelock, S, TL, timelock.interface.encodeFunctionData("updateMarket", [await market2.getAddress()]));
      await expect(exec()).to.emit(timelock, "OfficialMarketUpdated").withArgs(await market.getAddress(), await market2.getAddress());
      expect(await timelock.officialMarket()).to.equal(await market2.getAddress());
      expect(await staking.hasRole(op, await market.getAddress())).to.equal(true);
      expect(await staking.hasRole(op, await market2.getAddress())).to.equal(false);
    });

    it("the constructor rejects a proposer list or an executor list whose length is not 1", async function () {
      const g = await loadFixture(gov);
      const F = await ethers.getContractFactory("SuperionGovernanceTimelock");
      const M = await g.market.getAddress();
      await expect(F.deploy(DELAY, [], [], ethers.ZeroAddress, M)).to.be.revertedWithCustomError(F, "InvalidRoleSetup");
      await expect(F.deploy(DELAY, [g.S, g.S], [g.S], ethers.ZeroAddress, M)).to.be.revertedWithCustomError(F, "InvalidRoleSetup");
      await expect(F.deploy(DELAY, [g.S], [g.S, g.S], ethers.ZeroAddress, M)).to.be.revertedWithCustomError(F, "InvalidRoleSetup");
    });
  });
});
