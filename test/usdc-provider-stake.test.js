// LOCAL ONLY (Hardhat 31337). Provider stake on non-SUPER jobs is the job's payment token (USDC, 6 decimals).
// SUPER jobs still lock SuperionStakingV2. Forfeited USDC cannot be burned: it goes to the fee-module buyback reserve.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const { underCoverage } = require("../helpers/under-coverage.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");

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
  const seats = await ethers.getContractAt("SuperionMarketV3Seats", await market.seatModule());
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
  // Provider holds SUPER for SUPER jobs, but the USDC cases below also prove a zero-SUPER provider can accept.
  await staking.connect(provider).stake(S(20000));
  for (const v of vs) {
    await staking.connect(v).stake(S(10000));
    await market.connect(v).registerVerifier();
  }
  return { admin, creator, provider, challenger, treasury, outsider, vs, token, staking, market, fd, seats, usdc };
}

async function usdcJob(f, amount = U(1000), duration = 3600) {
  const id = await f.market.nextJobId();
  await f.market.connect(f.creator).createJobWithToken(await f.usdc.getAddress(), amount, duration, "ipfs://stake-" + id);
  return id;
}

async function assignedUsdc(f, amount = U(1000), duration = 3600) {
  const id = await usdcJob(f, amount, duration);
  await f.market.connect(f.provider).assignJob(id);
  return id;
}

async function completedUsdc(f, amount = U(1000)) {
  const id = await assignedUsdc(f, amount);
  await f.market.connect(f.provider).submitResult(id, "ipfs://res-" + id);
  return id;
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
    await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(answers[i], ethers.id("s" + id + "-" + d.round + "-" + i), c[i], id));
  }
  await time.increaseTo(r.commitDeadline + 1n);
  for (let i = 0; i < c.length; i++) {
    await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, answers[i], ethers.id("s" + id + "-" + d.round + "-" + i));
  }
}

async function pastWindow(f, id) {
  const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
  if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
}

describe("USDC provider stake (payment-token escrow, LOCAL)", function () {
  it("assignJob pulls exactly 20% of the USDC budget; insufficient allowance reverts; SUPER lockedStake is unchanged", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress(), m = await f.market.getAddress();
    const id = await usdcJob(f);
    await f.usdc.connect(f.provider).approve(m, 0);
    await expect(f.market.connect(f.provider).assignJob(id)).to.be.revertedWithCustomError(f.usdc, "ERC20InsufficientAllowance");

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

  it("a provider with no SUPER stake and no SUPER balance can accept a USDC job", async function () {
    const f = await loadFixture(fixture);
    const worker = (await ethers.getSigners())[19]; // unused signer: no SUPER minted, no SUPER stake
    await f.usdc.mint(worker.address, U(500));
    await f.usdc.connect(worker).approve(await f.market.getAddress(), U(200));
    expect(await f.staking.balanceOf(worker.address)).to.equal(0n);
    expect(await f.token.balanceOf(worker.address)).to.equal(0n);
    const id = await usdcJob(f);
    await f.market.connect(worker).assignJob(id);
    expect((await f.market.jobs(id)).provider).to.equal(worker.address);
    expect((await f.market.jobs(id)).lockedStake).to.equal(U(200));
    expect(await f.staking.lockedStake(worker.address)).to.equal(0n);
  });

  it("happy path: provider receives payout minus fees and the full USDC stake back; market holds 0 USDC", async function () {
    const f = await loadFixture(fixture);
    const id = await completedUsdc(f);
    const p0 = await f.usdc.balanceOf(f.provider.address);
    await pastWindow(f, id);
    await f.market.finalizeJob(id);
    expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(U(1100)); // 900 + 200 stake
    expect((await f.market.jobs(id)).lockedStake).to.equal(0n);
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(0n);
  });

  it("reclaimExpired refunds the creator and routes the forfeited USDC stake to the buyback reserve (no burn)", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();
    const id = await assignedUsdc(f, U(400), 3600);
    const c0 = await f.usdc.balanceOf(f.creator.address);
    const supply0 = await f.usdc.totalSupply();
    const reserve0 = await f.fd.burnReserve(ua);
    expect(f.usdc.burn).to.equal(undefined);
    await time.increase(3601);
    await expect(f.market.connect(f.creator).reclaimExpired(id))
      .to.emit(f.market, "ProviderSlashed").withArgs(id, f.provider.address, U(80), U(80))
      .and.to.emit(f.fd, "BurnReserveAdded").withArgs(ua, U(80));
    expect((await f.usdc.balanceOf(f.creator.address)) - c0).to.equal(U(400));
    expect(await f.usdc.totalSupply()).to.equal(supply0);
    expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(80));
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect(await f.fd.liabilities(ua)).to.equal(await f.usdc.balanceOf(await f.fd.getAddress()));
  });

  it("releaseUndelivered (refund and reopen) forfeits the USDC stake to the buyback reserve", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();
    const grace = await f.seats.ASSIGN_GRACE();

    const id = await assignedUsdc(f, U(500));
    await time.increase(grace);
    const c0 = await f.usdc.balanceOf(f.creator.address);
    await f.market.connect(f.creator).releaseUndelivered(id, true);
    expect((await f.usdc.balanceOf(f.creator.address)) - c0).to.equal(U(500));
    expect(await f.fd.burnReserve(ua)).to.equal(U(100));
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);

    const id2 = await assignedUsdc(f, U(500));
    await time.increase(grace);
    await f.market.connect(f.creator).releaseUndelivered(id2, false);
    expect((await f.market.jobs(id2)).status).to.equal(1n); // Open
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(U(500)); // budget stays escrowed
    expect(await f.fd.burnReserve(ua)).to.equal(U(200));
  });

  it("dispute: provider wins -> USDC stake returned; challenger wins -> stake split in USDC, remainder to reserve", async function () {
    const f = await loadFixture(fixture);
    const ua = await f.usdc.getAddress();

    const win = await completedUsdc(f);
    await f.market.connect(f.challenger).challengeJobInPaymentToken(win, ethers.id("win"));
    await seat(f, win);
    await vote(f, win, [true, true, true]);
    await f.market.resolveDispute(win);
    await pastWindow(f, win);
    const p0 = await f.usdc.balanceOf(f.provider.address);
    await f.market.finalizeDispute(win);
    expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(U(1100));
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);

    const lose = await completedUsdc(f);
    await f.market.connect(f.challenger).challengeJobInPaymentToken(lose, ethers.id("lose"));
    const c = await seat(f, lose);
    await vote(f, lose, [false, false, false]);
    await f.market.resolveDispute(lose);
    await pastWindow(f, lose);
    const ch0 = await f.usdc.balanceOf(f.challenger.address);
    const v0 = await f.usdc.balanceOf(c[0]);
    const supply0 = await f.usdc.totalSupply();
    const reserve0 = await f.fd.burnReserve(ua);
    await f.market.finalizeDispute(lose);
    // bond 100, fees 90, bondLeft 10; stake 200; reimb 90; rest 110; 10% challenger 11; 10% verifiers 11
    expect((await f.usdc.balanceOf(f.challenger.address)) - ch0).to.equal(U(10) + U(90) + U(11));
    expect((await f.usdc.balanceOf(c[0])) - v0).to.equal(U(30) + U(11) / 3n);
    expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(88) + (U(11) - (U(11) / 3n) * 3n));
    expect(await f.usdc.totalSupply()).to.equal(supply0);
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    expect(await f.staking.balanceOf(f.provider.address)).to.equal(S(20000));
  });

  it("appeal overturn: provider USDC stake is slashed and split; SUPER verifier penalties stay SUPER", async function () {
    const f = await loadFixture(fixture);
    const id = await completedUsdc(f);
    await f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("ap"));
    const c0 = await seat(f, id);
    await vote(f, id, [false, false, true]);
    await f.market.resolveDispute(id);
    await f.market.connect(f.provider).appeal(id);
    await seat(f, id);
    await vote(f, id, [true, true, true, true, true]);
    const p0 = await f.usdc.balanceOf(f.provider.address);
    const b0 = await Promise.all(c0.map(async (v) => (await f.market.verifiers(v)).bond));
    const penalty = (await f.market.disputes(id)).penalty;
    await f.market.resolveDispute(id);
    expect((await f.market.jobs(id)).status).to.equal(5n); // Finalized, provider valid
    expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(U(50) + U(900) + U(200)); // appeal remainder already accounted? appeal bond 200 paid earlier
    expect((await f.market.jobs(id)).lockedStake).to.equal(0n);
    expect(await f.usdc.balanceOf(await f.market.getAddress())).to.equal(0n);
    // Round-0 majority voted invalid and was overturned: each loses the duty penalty in SUPER.
    expect(penalty).to.equal(S(100));
    for (let i = 0; i < 3; i++) {
      expect((await f.market.verifiers(c0[i])).bond).to.equal(i < 2 ? b0[i] - penalty : b0[i]);
    }
  });

  it("SUPER jobs still lock and unlock SuperionStakingV2; SUPER non-delivery still burns SUPER", async function () {
    const f = await loadFixture(fixture);
    const id = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(S(1000), 3600, "super-job");
    const locked0 = await f.staking.lockedStake(f.provider.address);
    await f.market.connect(f.provider).assignJob(id);
    expect((await f.staking.lockedStake(f.provider.address)) - locked0).to.equal(S(200));
    expect((await f.market.jobs(id)).lockedStake).to.equal(S(200));
    await f.market.connect(f.provider).submitResult(id, "super-res");
    await pastWindow(f, id);
    await f.market.finalizeJob(id);
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(locked0);

    const id2 = await f.market.nextJobId();
    await f.market.connect(f.creator).createJob(S(1000), 3600, "super-expire");
    await f.market.connect(f.provider).assignJob(id2);
    const supply0 = await f.token.totalSupply();
    await time.increase(3601);
    await f.market.connect(f.creator).reclaimExpired(id2);
    expect(supply0 - (await f.token.totalSupply())).to.equal(S(200));
    expect(await f.staking.lockedStake(f.provider.address)).to.equal(0n);
  });

  it("seats stake helpers cannot be called directly; every production runtime stays under EIP-170", async function () {
    const f = await loadFixture(fixture);
    await expect(f.seats.returnProviderStake(1)).to.be.revertedWithCustomError(f.seats, "NotAllowed");
    await expect(f.seats.slashAndReimburse(1, 0, 0, 0, 3, await f.token.getAddress())).to.be.revertedWithCustomError(f.seats, "NotAllowed");

    const names = [
      "contracts/v3/SuperionJobMarketplaceV3.sol/SuperionJobMarketplaceV3.json",
      "contracts/v3/SuperionMarketV3Seats.sol/SuperionMarketV3Seats.json",
      "contracts/fees/SuperionFeeDistributor.sol/SuperionFeeDistributor.json",
      "contracts/terms/MissionTerms.sol/MissionTerms.json",
      "contracts/vrf/FrozenVrfDraw.sol/FrozenVrfDraw.json",
      "contracts/v2/SuperionStakingV2.sol/SuperionStakingV2.json",
      "contracts/governance/SuperionGovernanceTimelock.sol/SuperionGovernanceTimelock.json",
    ];
    for (const n of names) {
      const art = require("../artifacts/" + n);
      const size = (art.deployedBytecode.length - 2) / 2;
      if (!underCoverage()) expect(size, n).to.be.lessThan(EIP170);
    }
    const marketArt = require("../artifacts/contracts/v3/SuperionJobMarketplaceV3.sol/SuperionJobMarketplaceV3.json");
    if (!underCoverage()) expect((marketArt.deployedBytecode.length - 2) / 2).to.be.lessThan(EIP170);
  });
});
