// LOCAL ONLY. Provider stake on non-SUPER jobs is escrowed in the job payment token (e.g. 6-decimal USDC).
// SUPER jobs still lock SUPER in SuperionStakingV2. Forfeited payment-token stake goes to the fee-distributor
// buyback reserve; MockUSDC has no burn().
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const { underCoverage } = require("../helpers/under-coverage.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");
const fs = require("fs");
const path = require("path");

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const SPU = 10n ** 12n;
const EIP170 = 24576;
const DAY = 86400;

async function fixture() {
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
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  await market.setPaymentToken(await usdc.getAddress(), true, U(1000000), SPU);
  const mAddr = await market.getAddress(), stAddr = await staking.getAddress();
  for (const a of [creator, provider, challenger, outsider, ...vs]) {
    await token.transfer(a.address, S(100000));
    await token.connect(a).approve(stAddr, ethers.MaxUint256);
    await token.connect(a).approve(mAddr, ethers.MaxUint256);
    await usdc.mint(a.address, U(1000000));
    await usdc.connect(a).approve(mAddr, ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S(20000));
  for (const v of vs) {
    await staking.connect(v).stake(S(10000));
    await market.connect(v).registerVerifier();
  }
  return { admin, creator, provider, challenger, treasury, outsider, vs, token, staking, market, fd, terms, usdc };
}

async function seat(f, id) {
  await mine(1);
  await legacyDraw(f.market, id);
  return Array.from(await f.market.committeeOf(id));
}
const commitOf = (v, sl, voter, id) =>
  ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [v, sl, voter, id]));
async function vote(f, id, answers) {
  const c = await f.market.committeeOf(id), d = await f.market.disputes(id), r = await f.market.rounds(id, d.round);
  for (let i = 0; i < c.length; i++) {
    const s = await ethers.getSigner(c[i]);
    await f.market.connect(s).commitVote(id, commitOf(answers[i], ethers.id("pts-" + id + "-" + i), c[i], id));
  }
  await time.increaseTo(r.commitDeadline + 1n);
  for (let i = 0; i < c.length; i++) {
    const s = await ethers.getSigner(c[i]);
    await f.market.connect(s).revealVote(id, answers[i], ethers.id("pts-" + id + "-" + i));
  }
}
async function pastWindow(f, id) {
  const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
  if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
}

describe("Payment-token provider stake for non-SUPER jobs (LOCAL)", function () {
  it("assignJob on a USDC job pulls 20% of the USDC budget, reverts on short allowance, and does not lock SUPER", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress(), m = await f.market.getAddress();
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(1000), 3600, "usdc-stake");
    await f.usdc.connect(f.provider).approve(m, 0);
    await expect(f.market.connect(f.provider).assignJob(id)).to.be.reverted;
    await f.usdc.connect(f.provider).approve(m, U(199));
    await expect(f.market.connect(f.provider).assignJob(id)).to.be.reverted;
    await f.usdc.connect(f.provider).approve(m, U(200));
    const p0 = await f.usdc.balanceOf(f.provider.address);
    const m0 = await f.usdc.balanceOf(m);
    const locked0 = await f.staking.lockedStake(f.provider.address);
    await expect(f.market.connect(f.provider).assignJob(id))
      .to.emit(f.market, "JobAssigned").withArgs(id, f.provider.address, U(200));
    expect(p0 - (await f.usdc.balanceOf(f.provider.address))).to.equal(U(200));
    expect((await f.usdc.balanceOf(m)) - m0).to.equal(U(200));
    expect((await f.market.jobs(id)).lockedStake).to.equal(U(200));
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(locked0);
  });

  it("a provider with zero SUPER can accept a USDC job", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();
    expect(await f.staking.balanceOf(f.outsider.address)).to.equal(0n);
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(500), 3600, "no-super");
    await f.market.connect(f.outsider).assignJob(id);
    expect((await f.market.jobs(id)).provider).to.equal(f.outsider.address);
    expect((await f.market.jobs(id)).lockedStake).to.equal(U(100));
    expect(await f.staking.lockedStake(f.outsider.address)).to.equal(0n);
  });

  it("happy path: provider receives payout and the full USDC stake back; SUPER jobs still lock SuperionStakingV2", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(1000), 3600, "happy");
    const p0 = await f.usdc.balanceOf(f.provider.address);
    await f.market.connect(f.provider).assignJob(id);
    await f.market.connect(f.provider).submitResult(id, "ok");
    await time.increase(PF.challengePeriod + 1);
    await f.market.finalizeJob(id);
    expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(U(900)); // -200 stake +900 payout +200 stake
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect((await f.market.jobs(id)).lockedStake).to.equal(0n);

    const sid = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(S(1000), 3600, "super-still");
    const l0 = await f.staking.lockedStake(f.provider.address);
    await f.market.connect(f.provider).assignJob(sid);
    expect((await f.staking.lockedStake(f.provider.address)) - l0).to.equal(S(200));
    expect((await f.market.jobs(sid)).lockedStake).to.equal(S(200));
    await f.market.connect(f.provider).submitResult(sid, "ok");
    await time.increase(PF.challengePeriod + 1);
    await f.market.finalizeJob(sid);
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(l0);
  });

  it("reclaimExpired and releaseUndelivered forfeit USDC stake to the buyback reserve without calling burn()", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();
    expect(f.usdc.interface.fragments.some((x) => x.name === "burn")).to.equal(false);
    const supply0 = await f.usdc.totalSupply();
    const reserve0 = await f.fd.burnReserve(ua);

    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(1000), 3600, "expire");
    const c0 = await f.usdc.balanceOf(f.creator.address);
    const p0 = await f.usdc.balanceOf(f.provider.address);
    await f.market.connect(f.provider).assignJob(id);
    await time.increase(3601);
    await expect(f.market.connect(f.creator).reclaimExpired(id))
      .to.emit(f.market, "ProviderSlashed").withArgs(id, f.provider.address, U(200), U(200))
      .and.to.emit(f.fd, "BurnReserveAdded").withArgs(ua, U(200));
    expect((await f.usdc.balanceOf(f.creator.address)) - c0).to.equal(U(1000));
    expect(p0 - (await f.usdc.balanceOf(f.provider.address))).to.equal(U(200));
    expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(200));
    expect(await f.usdc.totalSupply()).to.equal(supply0);
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect(await f.fd.liabilities(ua)).to.equal(await f.usdc.balanceOf(await f.fd.getAddress()));

    const id2 = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(400), 30 * DAY, "undelivered");
    await f.market.connect(f.provider).assignJob(id2);
    await time.increase(DAY);
    const c1 = await f.usdc.balanceOf(f.creator.address);
    await f.market.connect(f.creator).releaseUndelivered(id2, true);
    expect((await f.usdc.balanceOf(f.creator.address)) - c1).to.equal(U(400));
    expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(280)); // 200 + 20% of 400
    expect(await f.usdc.totalSupply()).to.equal(supply0);

    const id3 = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(400), 30 * DAY, "reopen");
    await f.market.connect(f.provider).assignJob(id3);
    await time.increase(DAY);
    await f.market.connect(f.creator).releaseUndelivered(id3, false);
    expect((await f.market.jobs(id3)).status).to.equal(1n);
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(U(400)); // budget stays escrowed
    expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(360));
  });

  it("SUPER reclaimExpired still slashes and burns SUPER", async function () {
    const f = await loadFixture(fixture);
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(S(1000), 3600, "super-expire");
    await f.market.connect(f.provider).assignJob(id);
    const supply0 = await f.token.totalSupply();
    await time.increase(3601);
    await f.market.connect(f.creator).reclaimExpired(id);
    expect(supply0 - (await f.token.totalSupply())).to.equal(S(200));
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(0n);
  });

  it("USDC dispute: provider wins returns the USDC stake; challenger wins splits the USDC stake; appeal reversal returns it", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();

    const winId = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(1000), 3600, "win");
    const pWin0 = await f.usdc.balanceOf(f.provider.address);
    await f.market.connect(f.provider).assignJob(winId);
    await f.market.connect(f.provider).submitResult(winId, "good");
    await f.market.connect(f.challenger).challengeJobInPaymentToken(winId, ethers.id("win"));
    await seat(f, winId);
    await vote(f, winId, [true, true, true]);
    await f.market.resolveDispute(winId);
    await pastWindow(f, winId);
    await f.market.finalizeDispute(winId);
    expect((await f.usdc.balanceOf(f.provider.address)) - pWin0).to.equal(U(900));
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(0n);

    const loseId = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(1000), 3600, "lose");
    await f.market.connect(f.provider).assignJob(loseId);
    await f.market.connect(f.provider).submitResult(loseId, "bad");
    const ch0 = await f.usdc.balanceOf(f.challenger.address);
    const c0 = await f.usdc.balanceOf(f.creator.address);
    const reserve0 = await f.fd.burnReserve(ua);
    const supply0 = await f.usdc.totalSupply();
    await f.market.connect(f.challenger).challengeJobInPaymentToken(loseId, ethers.id("lose"));
    const comm = await seat(f, loseId);
    await vote(f, loseId, [false, false, false]);
    await f.market.resolveDispute(loseId);
    await pastWindow(f, loseId);
    await f.market.finalizeDispute(loseId);
    // bond 100, fees 90, remainder 10; stake 200: reimb 90, rest 110, 10% challenger 11, 10% verifiers 11, reserve 88
    expect((await f.usdc.balanceOf(f.creator.address)) - c0).to.equal(U(1000));
    expect((await f.usdc.balanceOf(f.challenger.address)) - ch0).to.equal(-U(100) + U(10) + U(90) + U(11));
    expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(88) + (U(11) - (U(11) / 3n) * 3n));
    expect(await f.usdc.totalSupply()).to.equal(supply0);
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect(await f.token.balanceOf(comm[0])).to.be.gte(0n);

    const apId = await f.market.nextJobId();
    await f.market.connect(f.creator).createJobWithToken(ua, U(1000), 3600, "appeal");
    const pAp0 = await f.usdc.balanceOf(f.provider.address);
    await f.market.connect(f.provider).assignJob(apId);
    await f.market.connect(f.provider).submitResult(apId, "appeal-res");
    await f.market.connect(f.challenger).challengeJobInPaymentToken(apId, ethers.id("ap"));
    await seat(f, apId);
    await vote(f, apId, [false, false, false]);
    await f.market.resolveDispute(apId);
    await f.market.connect(f.provider).appeal(apId);
    await seat(f, apId);
    await vote(f, apId, [true, true, true, true, true]);
    await f.market.resolveDispute(apId);
    // stake 200 returned; appeal bond 200 posted then 50 remainder back; payout 900
    expect((await f.usdc.balanceOf(f.provider.address)) - pAp0).to.equal(U(750)); // -200 stake -200 appeal +50 remainder +900 payout +200 stake
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
  });

  it("every compiled runtime stays strictly under EIP-170 (24,576 bytes)", async function () {
    if (underCoverage()) this.skip();
    const roots = [
      "artifacts/contracts/v3/SuperionJobMarketplaceV3.sol/SuperionJobMarketplaceV3.json",
      "artifacts/contracts/v3/SuperionMarketV3Seats.sol/SuperionMarketV3Seats.json",
      "artifacts/contracts/v2/SuperionStakingV2.sol/SuperionStakingV2.json",
      "artifacts/contracts/fees/SuperionFeeDistributor.sol/SuperionFeeDistributor.json",
      "artifacts/contracts/governance/SuperionGovernanceTimelock.sol/SuperionGovernanceTimelock.json",
      "artifacts/contracts/vrf/FrozenVrfDraw.sol/FrozenVrfDraw.json",
      "artifacts/contracts/terms/MissionTerms.sol/MissionTerms.json",
      "artifacts/contracts/SuperionToken.sol/SuperionToken.json",
    ];
    for (const rel of roots) {
      const art = JSON.parse(fs.readFileSync(path.join(__dirname, "..", rel)));
      const size = (art.deployedBytecode.length - 2) / 2;
      expect(size, rel).to.be.lt(EIP170);
    }
    const market = JSON.parse(fs.readFileSync(path.join(__dirname, "..", roots[0])));
    const seats = JSON.parse(fs.readFileSync(path.join(__dirname, "..", roots[1])));
    expect((market.deployedBytecode.length - 2) / 2).to.be.lt(EIP170);
    expect((seats.deployedBytecode.length - 2) / 2).to.be.lt(EIP170);
  });
});
