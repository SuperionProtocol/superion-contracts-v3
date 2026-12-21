// LOCAL ONLY (Hardhat 31337). Decisions of 26 Nov 2026: 10 % fee = 5 % company + 2.5 % ACTIVE verifiers
// + 2 % stakers + 0.5 % burn; USDC shares paid in USDC (pull), only the burn share is bought back as SUPER;
// optional USDC contest bond; provider stake 20 %. VRF simulated by the existing local mock. NOT an audit.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, time, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { legacyFactory, legacyDraw } = require("../helpers/legacy-vrf-fixture.cjs");
const { underCoverage } = require("../helpers/under-coverage.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");
const fs = require("fs");

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const SPU = 10n ** 12n; // 1 USDC = 1 SUPER for the rules (superPerUnit)
const VER = 0, STK = 1;
const BONDS = [2000, 3000, 4000, 2000, 3000, 4000, 2000, 3000, 4000, 2000].map(S);
const evidence = [];
const REENTRANT = ethers.id("ReentrancyGuardReentrantCall()").slice(0, 10);

async function baseFixture() {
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
  const mAddr = await market.getAddress(), stAddr = await staking.getAddress();
  for (const a of [creator, provider, challenger, outsider, ...vs]) {
    await token.transfer(a.address, S(100000));
    await token.connect(a).approve(stAddr, ethers.MaxUint256);
    await token.connect(a).approve(mAddr, ethers.MaxUint256);
    await usdc.mint(a.address, U(1000000));
    await usdc.connect(a).approve(mAddr, ethers.MaxUint256);
  }
  await staking.connect(provider).stake(S(20000));
  for (let i = 0; i < vs.length; i++) {
    await staking.connect(vs[i]).stake(S(10000));
    await market.connect(vs[i]).registerVerifierWithStake(BONDS[i]);
  }
  // short epochs for tests (governance call by the market admin); switch now to a 1 h epoch
  await fd.setParams(3600, 2, 1);
  const f = { admin, creator, provider, challenger, treasury, relayer, outsider, vs, token, staking, market, fd, terms, usdc };
  await nextEpoch(f);
  return f;
}

async function nextEpoch(f) {
  const end = await f.fd.currentEnd();
  if (BigInt(await time.latest()) < end) await time.increaseTo(end);
  await f.fd.poke();
  return f.fd.currentEpoch();
}
async function job(f, tok, amount, who) {
  const id = await f.market.nextJobId();
  if (tok === "SUPER") await f.market.connect(f.creator).createJob(amount, 3600, "ipfs://fees-" + id);
  else await f.market.connect(f.creator).createJobWithToken(await tok.getAddress(), amount, 3600, "ipfs://fees-" + id);
  await f.market.connect(who || f.provider).assignJob(id);
  await f.market.connect(who || f.provider).submitResult(id, "ipfs://result-" + id);
  return id;
}
async function pastWindow(f, id) {
  const dl = (await f.market.effectiveProtectedDeadline(id)) + 1n;
  if (BigInt(await time.latest()) < dl) await time.increaseTo(dl);
}
async function finalize(f, id) { await pastWindow(f, id); return f.market.finalizeJob(id); }
async function seat(f, id) { await mine(1); await legacyDraw(f.market, id); return Array.from(await f.market.committeeOf(id)); }
const commitOf = (v, sl, voter, id) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [v, sl, voter, id]));
async function vote(f, id, answers) { // null = juror does nothing (missed draw)
  const c = await f.market.committeeOf(id), d = await f.market.disputes(id), r = await f.market.rounds(id, d.round);
  for (let i = 0; i < c.length; i++) if (answers[i] !== null)
    await f.market.connect(await ethers.getSigner(c[i])).commitVote(id, commitOf(answers[i], ethers.id("s" + id + "-" + d.round + "-" + i), c[i], id));
  await time.increaseTo(r.commitDeadline + 1n);
  for (let i = 0; i < c.length; i++) if (answers[i] !== null)
    await f.market.connect(await ethers.getSigner(c[i])).revealVote(id, answers[i], ethers.id("s" + id + "-" + d.round + "-" + i));
  if (answers.includes(null)) await time.increaseTo(r.revealDeadline + 1n);
  return Array.from(c);
}
async function invariant(f, extraTokens = []) {
  const fdA = await f.fd.getAddress();
  for (const t of [f.token, f.usdc, ...extraTokens]) {
    const a = await t.getAddress();
    expect(await t.balanceOf(fdA), "fee module balance == liabilities").to.equal(await f.fd.liabilities(a));
  }
}
async function marketEmpty(f) {
  const m = await f.market.getAddress();
  expect(await f.usdc.balanceOf(m), "market holds no USDC once every mission is settled").to.equal(0n);
  expect(await f.token.balanceOf(m), "market holds no SUPER once every mission is settled").to.equal(0n);
}
const bals = async (t, addrs) => Promise.all(addrs.map((a) => t.balanceOf(a.address || a)));
async function asSigner(addr) {
  await network.provider.send("hardhat_impersonateAccount", [addr]);
  await network.provider.send("hardhat_setBalance", [addr, "0x56BC75E2D63100000"]);
  return ethers.getSigner(addr);
}

describe("FEES 2026-11-26: 10 % fee split, active verifiers, USDC shares, burn reserve, USDC contest bond (LOCAL)", function () {
  after(() => {
    fs.mkdirSync("logs", { recursive: true });
    fs.writeFileSync("logs/fees-2026-11-26-evidence.json", JSON.stringify({ warning: "LOCAL Hardhat 31337 only; nothing deployed; VRF simulated", cases: evidence }, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  });

  describe("A. Parameters, bounds and wiring", function () {
    it("A1 local config = decisions: fee 10 %, company 50 %, verifiers 25 %, burn 5 % of the fee (stakers = remainder 20 %), provider stake 20 %", async function () {
      const f = await loadFixture(baseFixture);
      const c = await f.terms.current();
      expect([c.feeBps, c.treasuryShareBps, c.verifierShareBps, c.burnShareBps, c.providerStakeBps]).to.deep.equal([1000n, 5000n, 2500n, 500n, 2000n]);
      expect(10000n - c.treasuryShareBps - c.verifierShareBps - c.burnShareBps).to.equal(2000n);
      expect(await f.fd.market()).to.equal(await f.market.getAddress());
      expect(await f.fd.superToken()).to.equal(await f.token.getAddress());
      expect(await f.fd.staking()).to.equal(await f.staking.getAddress());
      const sz = (n) => ethers.getContractFactory(n).then((cf) => (cf.bytecode.length - 2) / 2);
      const art = require("../artifacts/contracts/v3/SuperionJobMarketplaceV3.sol/SuperionJobMarketplaceV3.json");
      const runtime = (art.deployedBytecode.length - 2) / 2, init = (art.bytecode.length - 2) / 2;
      if (!underCoverage()) { expect(runtime).to.be.at.most(24576); expect(init).to.be.at.most(49152); }
      evidence.push({ case: "A1 sizes", marketRuntime: runtime, marketInitcode: init, feeModuleInitcode: await sz("SuperionFeeDistributor") });
    });

    it("A2 fee cap and split bounds: fee <= 10 %, company <= 50 %, verifiers <= 50 %, company+verifiers+burn <= 100 % (sum always 100 % with stakers)", async function () {
      const f = await loadFixture(baseFixture);
      const bad = [{ feeBps: 1001 }, { treasuryShareBps: 5001 }, { verifierShareBps: 5001 }, { treasuryShareBps: 5000, verifierShareBps: 5000, burnShareBps: 1 }];
      for (const b of bad) await expect(f.terms.setParams({ ...PF, ...b })).to.be.revertedWithCustomError(f.terms, "InvalidParams");
      await f.terms.setParams({ ...PF, treasuryShareBps: 5000, verifierShareBps: 4000, burnShareBps: 1000 }); // exactly 100 %, stakers 0
      await f.terms.setParams({ ...PF, feeBps: 1000 });
      await expect(f.terms.connect(f.outsider).setParams(PF)).to.be.revertedWithCustomError(f.terms, "AccessControlUnauthorizedAccount");
    });

    it("A3 fee module: only the market feeds it; only market admin sets bounded params; buyback config checks", async function () {
      const f = await loadFixture(baseFixture);
      await expect(f.fd.connect(f.outsider).distribute(1, await f.usdc.getAddress(), 1, f.treasury.address)).to.be.revertedWithCustomError(f.fd, "OnlyMarket");
      await expect(f.fd.connect(f.outsider).addBurnReserve(await f.usdc.getAddress(), 1)).to.be.revertedWithCustomError(f.fd, "OnlyMarket");
      await expect(f.fd.connect(f.outsider).onVerifierInactive(f.vs[0].address)).to.be.revertedWithCustomError(f.fd, "OnlyMarket");
      await expect(f.fd.connect(f.outsider).setParams(3600, 2, 1)).to.be.revertedWithCustomError(f.fd, "NotAllowed");
      await expect(f.fd.connect(f.outsider).setBuyback(f.outsider.address, ethers.ZeroAddress)).to.be.revertedWithCustomError(f.fd, "NotAllowed");
      await expect(f.fd.connect(f.outsider).setMinSuperPerUnit(await f.usdc.getAddress(), 1)).to.be.revertedWithCustomError(f.fd, "NotAllowed");
      for (const [l, w, i] of [[3599, 2, 1], [30 * 86400 + 1, 2, 1], [3600, 1, 1], [3600, 105, 1], [3600, 2, 0], [3600, 2, 53]])
        await expect(f.fd.setParams(l, w, i)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
      await expect(f.fd.setBuyback(f.outsider.address, f.outsider.address)).to.be.revertedWithCustomError(f.fd, "InvalidParams"); // router must be a contract
      await expect(f.fd.setMinSuperPerUnit(await f.token.getAddress(), 1)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
      await expect(f.fd.connect(f.outsider).claim(2, await f.usdc.getAddress(), 0)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
      await expect(f.fd.connect(f.outsider).claim(STK, await f.token.getAddress(), 0)).to.be.revertedWithCustomError(f.fd, "InvalidParams"); // SUPER stakers use staking
    });

    it("A4 market constructor refuses a fee module bound to another address / token / staking", async function () {
      const f = await loadFixture(baseFixture);
      const mock = await (await ethers.getContractFactory("LocalVrfCoordinatorMock")).deploy();
      const sub = await mock.nextSubscription(); await mock.createSubscription(); await mock.fundSubscription(sub, 10000);
      const cfg = { coordinator: await mock.getAddress(), subscriptionId: sub, keyHash: ethers.id("LOCAL_ONLY"), confirmations: 3, callbackGasLimit: 2500000, nativePayment: false };
      const F = await ethers.getContractFactory("SuperionJobMarketplaceV3");
      const seatsA = await (await (await ethers.getContractFactory("SuperionMarketV3Seats")).deploy()).getAddress(); // ABSENT-VERIFIER-2026-11-29
      const tA = await f.token.getAddress(), sA = await f.staking.getAddress();
      const wrongMarket = await (await ethers.getContractFactory("SuperionFeeDistributor")).deploy(f.outsider.address, tA, sA);
      await expect(F.deploy(tA, sA, f.admin.address, f.admin.address, f.admin.address, f.treasury.address, PF, cfg, await wrongMarket.getAddress(), seatsA)).to.be.revertedWithCustomError(F, "InvalidParams");
      const n = await ethers.provider.getTransactionCount(f.admin.address);
      const wrongToken = await (await ethers.getContractFactory("SuperionFeeDistributor")).deploy(ethers.getCreateAddress({ from: f.admin.address, nonce: n + 1 }), await f.usdc.getAddress(), sA);
      await expect(F.deploy(tA, sA, f.admin.address, f.admin.address, f.admin.address, f.treasury.address, PF, cfg, await wrongToken.getAddress(), seatsA)).to.be.revertedWithCustomError(F, "InvalidParams");
      await expect((await ethers.getContractFactory("SuperionFeeDistributor")).deploy(ethers.ZeroAddress, tA, sA)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
    });

    it("A5 provider stake 20 % (governance parameter, no code change): 1000 SUPER locks 200 SUPER; 1000 USDC escrows 200 USDC", async function () {
      const f = await loadFixture(baseFixture);
      const l0 = await f.staking.lockedStake(f.provider.address);
      const id1 = await f.market.nextJobId(); await f.market.connect(f.creator).createJob(S(1000), 3600, "a5");
      await expect(f.market.connect(f.provider).assignJob(id1)).to.emit(f.market, "JobAssigned").withArgs(id1, f.provider.address, S(200));
      const u0 = await f.usdc.balanceOf(f.provider.address);
      const id2 = await f.market.nextJobId(); await f.market.connect(f.creator).createJobWithToken(await f.usdc.getAddress(), U(1000), 3600, "a5u");
      await expect(f.market.connect(f.provider).assignJob(id2)).to.emit(f.market, "JobAssigned").withArgs(id2, f.provider.address, U(200));
      expect((await f.staking.lockedStake(f.provider.address)) - l0).to.equal(S(200));
      expect(u0 - (await f.usdc.balanceOf(f.provider.address))).to.equal(U(200));
      expect((await f.market.jobs(id2)).lockedStake).to.equal(U(200));
      // the previous 100 % value is still what an un-updated config would give (shows it is only a parameter)
      await f.terms.setParams({ ...PF, providerStakeBps: 10000 });
      const id3 = await f.market.nextJobId(); await f.market.connect(f.creator).createJob(S(1000), 3600, "a5b");
      await expect(f.market.connect(f.provider).assignJob(id3)).to.emit(f.market, "JobAssigned").withArgs(id3, f.provider.address, S(1000));
    });
  });

  describe("B. Split of the fee on missions paid to the provider (no dispute)", function () {
    it("B1 SUPER mission 1000: provider 900, company 50 (paid now), verifiers 25 (epoch pool), stakers 20 (staking rewards), 5 burned", async function () {
      const f = await loadFixture(baseFixture);
      const e = await f.fd.currentEpoch(), id = await job(f, "SUPER", S(1000));
      const [p0, t0] = await bals(f.token, [f.provider, f.treasury]);
      const sup0 = await f.token.totalSupply(), rw0 = (await f.staking.totalRewardsOwed()) + (await f.staking.queuedRewards());
      await pastWindow(f, id);
      await expect(f.market.finalizeJob(id)).to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, S(900), S(100), S(5), S(20))
        .and.to.emit(f.fd, "FeeDistributed").withArgs(id, await f.token.getAddress(), S(100), S(50), S(25), S(20), S(5), e);
      const [p1, t1] = await bals(f.token, [f.provider, f.treasury]);
      expect(p1 - p0).to.equal(S(900)); expect(t1 - t0).to.equal(S(50));
      expect(sup0 - (await f.token.totalSupply())).to.equal(S(5));
      expect((await f.staking.totalRewardsOwed()) + (await f.staking.queuedRewards()) - rw0).to.equal(S(20));
      expect((await f.fd.pools(VER, await f.token.getAddress(), e)).amount).to.equal(S(25));
      await invariant(f); await marketEmpty(f);
      evidence.push({ case: "B1 SUPER 1000", provider: "900", company: "50", verifiersPool: "25", stakers: "20", burned: "5" });
    });

    it("B2 USDC mission 1000: provider 900 USDC, company 50 USDC, verifiers 25 USDC pool, stakers 20 USDC pool, 5 USDC buyback reserve", async function () {
      const f = await loadFixture(baseFixture);
      const ua = await f.usdc.getAddress(), e = await f.fd.currentEpoch(), id = await job(f, f.usdc, U(1000));
      const [p0, t0] = await bals(f.usdc, [f.provider, f.treasury]); const sup0 = await f.token.totalSupply();
      await pastWindow(f, id);
      await expect(f.market.finalizeJob(id)).to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, U(900), U(100), 0n, U(20));
      const [p1, t1] = await bals(f.usdc, [f.provider, f.treasury]);
      expect(p1 - p0).to.equal(U(1100)); expect(t1 - t0).to.equal(U(50)); // 900 payout + 200 USDC stake returned
      expect((await f.fd.pools(VER, ua, e)).amount).to.equal(U(25));
      expect((await f.fd.pools(STK, ua, e)).amount).to.equal(U(20));
      expect(await f.fd.burnReserve(ua)).to.equal(U(5));
      expect(await f.fd.liabilities(ua)).to.equal(U(50));
      expect(await f.token.totalSupply()).to.equal(sup0); // no SUPER moved for a USDC mission
      await invariant(f); await marketEmpty(f);
    });

    it("B3 rounding: odd amounts; every split part is floor(fee x share), stakers take the remainder; nothing lost or created", async function () {
      const f = await loadFixture(baseFixture);
      const ua = await f.usdc.getAddress(), e = await f.fd.currentEpoch();
      const id = await job(f, f.usdc, 3333n); // 0.003333 USDC -> fee 333 units
      await pastWindow(f, id);
      await expect(f.market.finalizeJob(id)).to.emit(f.fd, "FeeDistributed").withArgs(id, ua, 333n, 166n, 83n, 68n, 16n, e);
      expect(166n + 83n + 68n + 16n).to.equal(333n);
      const id2 = await job(f, "SUPER", S(1000) + 7n); // fee = 100e18 + 0 (floor of 0.7 wei)
      await pastWindow(f, id2);
      const fee = ((S(1000) + 7n) * 1000n) / 10000n;
      await expect(f.market.finalizeJob(id2)).to.emit(f.fd, "FeeDistributed").withArgs(id2, await f.token.getAddress(), fee, fee * 5000n / 10000n, fee * 2500n / 10000n, fee - fee * 5000n / 10000n - fee * 2500n / 10000n - fee * 500n / 10000n, fee * 500n / 10000n, e);
      await invariant(f); await marketEmpty(f);
    });

    it("B4 property fuzz (400 random fees, SUPER and USDC, with/without treasury) on distribute(): parts sum to the fee and balance == liabilities", async function () {
      const f = await loadFixture(baseFixture);
      const id = await job(f, "SUPER", S(10)); // a bound mission (rules version) for termsOf
      const m = await asSigner(await f.market.getAddress()), fdA = await f.fd.getAddress();
      const ua = await f.usdc.getAddress(), ta = await f.token.getAddress();
      let seed = ethers.id("fees-fuzz-seed-1"), n = 0;
      for (let i = 0; i < 400; i++) {
        seed = ethers.keccak256(seed); const r = BigInt(seed);
        const isU = (r & 1n) === 0n, noT = (r & 6n) === 0n;
        const mag = Number((r >> 8n) % (isU ? 30n : 25n)); // 10^0 .. 10^29 (USDC) / 10^24 (SUPER) magnitude
        const fee = ((r >> 64n) % (10n ** BigInt(mag) + 1n));
        const tok = isU ? f.usdc : f.token, tA = isU ? ua : ta, tre = noT ? ethers.ZeroAddress : f.treasury.address;
        if (isU) await f.usdc.mint(fdA, fee); else await f.token.connect(f.admin).transfer(fdA, fee);
        const rc = await (await f.fd.connect(m).distribute(id, tA, fee, tre)).wait();
        const ev = rc.logs.map((l) => { try { return f.fd.interface.parseLog(l); } catch { return null; } }).find((x) => x && x.name === "FeeDistributed");
        const { toTreasury, toVerifiers, toStakers, toBurn } = ev.args;
        expect(toTreasury + toVerifiers + toStakers + toBurn).to.equal(fee);
        const effT = (noT && !isU) ? 0n : fee * 5000n / 10000n; // zero treasury: SUPER -> stakers; USDC -> fallbackTreasury
        expect(toTreasury).to.equal(effT);
        expect(toVerifiers).to.equal(fee * 2500n / 10000n);
        expect(toBurn).to.equal(fee * 500n / 10000n);
        expect(await tok.balanceOf(fdA)).to.equal(await f.fd.liabilities(tA));
        n++;
      }
      evidence.push({ case: "B4 fuzz distribute()", iterations: n, result: "all parts sum to fee; balance == liabilities" });
    });

    it("B5 zero treasury: SUPER -> its share goes to stakers (previous rule); USDC -> fallback treasury (admin)", async function () {
      const f = await loadFixture(baseFixture);
      await f.market.setTreasury(ethers.ZeroAddress);
      const id = await job(f, "SUPER", S(1000)), id2 = await job(f, f.usdc, U(1000));
      await pastWindow(f, id2);
      await expect(f.market.finalizeJob(id)).to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, S(900), S(100), S(5), S(70));
      const a0 = await f.usdc.balanceOf(f.admin.address);
      await f.market.finalizeJob(id2);
      expect((await f.usdc.balanceOf(f.admin.address)) - a0).to.equal(U(50));
      await invariant(f); await marketEmpty(f);
    });

    it("B6 a reverting (blacklisted) company address can NOT block a payment: share is credited, withdrawable later by anyone to that address", async function () {
      const f = await loadFixture(baseFixture);
      const bl = await (await ethers.getContractFactory("MockBlacklistUSDC")).deploy(); const ba = await bl.getAddress();
      await f.market.setPaymentToken(ba, true, U(1000000), SPU);
      await bl.mint(f.creator.address, U(5000)); await bl.connect(f.creator).approve(await f.market.getAddress(), ethers.MaxUint256);
      await bl.mint(f.provider.address, U(5000)); await bl.connect(f.provider).approve(await f.market.getAddress(), ethers.MaxUint256);
      const id = await job(f, bl, U(1000));
      await bl.setBlacklisted(f.treasury.address, true);
      await pastWindow(f, id);
      await expect(f.market.finalizeJob(id)).to.emit(f.fd, "TreasuryCredited").withArgs(id, f.treasury.address, U(50));
      expect(await bl.balanceOf(f.provider.address)).to.equal(U(5900)); // minted 5000, paid 200 stake, received 900 + 200 stake
      expect(await f.fd.treasuryOwed(ba, f.treasury.address)).to.equal(U(50));
      await invariant(f, [bl]);
      await expect(f.fd.connect(f.outsider).withdrawTreasury(ba, f.treasury.address)).to.be.revertedWith("blacklisted");
      await bl.setBlacklisted(f.treasury.address, false);
      await expect(f.fd.connect(f.outsider).withdrawTreasury(ba, f.treasury.address)).to.emit(f.fd, "TreasuryWithdrawn").withArgs(ba, f.treasury.address, U(50));
      expect(await bl.balanceOf(f.treasury.address)).to.equal(U(50));
      await expect(f.fd.withdrawTreasury(ba, f.treasury.address)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
      await invariant(f, [bl]);
    });

    it("B7 fee 0 % still works (no-op split)", async function () {
      const f = await loadFixture(baseFixture);
      await f.terms.setParams({ ...PF, feeBps: 0 });
      const id = await job(f, f.usdc, U(1000)); await pastWindow(f, id);
      const p0 = await f.usdc.balanceOf(f.provider.address);
      await expect(f.market.finalizeJob(id)).to.emit(f.market, "JobFinalized").withArgs(id, f.provider.address, U(1000), 0n, 0n, 0n);
      expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(U(1200)); // 1000 payout + 200 stake
      await invariant(f); await marketEmpty(f);
    });
  });

  describe("C. Verifiers' 2.5 %: only ACTIVE verifiers", function () {
    it("C1 only checked-in verifiers share the epoch pool, by bond; a registered verifier who did not check in gets nothing; no double claim; no claim of the running epoch", async function () {
      const f = await loadFixture(baseFixture);
      const [a, b, c] = f.vs; const ta = await f.token.getAddress();
      const e = await f.fd.currentEpoch();
      await f.fd.connect(a).checkIn(); await f.fd.connect(a).checkIn(); // repeated check-in: no double count
      await f.fd.connect(b).checkIn();
      expect(await f.fd.verifierWeight(e)).to.equal(BONDS[0] + BONDS[1]);
      await expect(f.fd.connect(f.outsider).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
      const id = await job(f, "SUPER", S(1000)); await finalize(f, id);
      await expect(f.fd.connect(a).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim"); // running epoch
      await nextEpoch(f);
      expect(await f.fd.verifierClaimable(ta, e, a.address)).to.equal(S(10)); // 25 x 2000 / 5000
      await expect(f.fd.connect(a).claim(VER, ta, e)).to.emit(f.fd, "Claimed").withArgs(VER, ta, e, a.address, S(10));
      await expect(f.fd.connect(b).claim(VER, ta, e)).to.emit(f.fd, "Claimed").withArgs(VER, ta, e, b.address, S(15));
      await expect(f.fd.connect(c).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
      await expect(f.fd.connect(a).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
      await invariant(f);
      evidence.push({ case: "C1 active vs dormant", poolSUPER: "25", activeA_bond2000: "10", activeB_bond3000: "15", registeredNoCheckIn: "0" });
    });

    it("C2 [ABSENT-VERIFIER-2026-11-29, was: suspended + SUPER penalty] a juror who misses a vote is NOT suspended and NOT slashed: keeps its bond and this epoch's share; it only loses that dispute's vote fee", async function () {
      const f = await loadFixture(baseFixture);
      const ua = await f.usdc.getAddress(), e = await f.fd.currentEpoch();
      for (const v of f.vs) await f.fd.connect(v).checkIn();
      const totalW = await f.fd.verifierWeight(e);
      const id = await job(f, f.usdc, U(1000));
      await f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("c2"));
      const c = await seat(f, id);
      const missed = c[2], missedBond = (await f.market.verifiers(missed)).bond;
      const usdc0 = await f.usdc.balanceOf(missed), usdc1 = await f.usdc.balanceOf(c[1]);
      await vote(f, id, [true, true, null]);
      await f.market.resolveDispute(id); await pastWindow(f, id);
      const sup0 = await f.token.totalSupply();
      const tx = f.market.finalizeDispute(id);
      await expect(tx).to.emit(f.market, "VerifierAbsent").withArgs(id, missed);
      await expect(tx).to.not.emit(f.fd, "VerifierSuspended");
      await expect(tx).to.not.emit(f.market, "VerifierPenalized");
      expect((await f.market.verifiers(missed)).bond).to.equal(missedBond); // no SUPER penalty any more
      expect(sup0 - (await f.token.totalSupply())).to.equal(0n);            // nothing burned (USDC dispute: no SUPER fee burn)
      expect(await f.usdc.balanceOf(missed)).to.equal(usdc0);               // no vote fee for the absent juror
      expect(await f.usdc.balanceOf(c[1])).to.be.greaterThan(usdc1);        // voters are paid
      expect(await f.fd.checkedIn(e, missed)).to.equal(missedBond);
      expect(await f.fd.verifierWeight(e)).to.equal(totalW);
      await nextEpoch(f);
      let sum = 0n;
      for (const v of f.vs) {
        const w = await f.fd.checkedIn(e, v.address), exp = (U(25) * w) / totalW;
        expect(await f.fd.verifierClaimable(ua, e, v.address)).to.equal(exp);
        await f.fd.connect(v).claim(VER, ua, e); sum += exp;
      }
      expect(sum).to.be.at.most(U(25)); expect(U(25) - sum).to.be.lessThan(10n); // only floor dust stays
      await f.fd.connect(await ethers.getSigner(missed)).checkIn(); // never suspended
      await invariant(f); await marketEmpty(f);
      evidence.push({ case: "C2 missed vote (2026-11-29 rule)", suspended: false, slashed: false, distributedToAllUSDCunits: sum.toString() });
    });

    it("C3 leaving the registry forfeits the running epoch and suspends check-in; claim requires being registered", async function () {
      const f = await loadFixture(baseFixture);
      const ta = await f.token.getAddress(), v = f.vs[3], e = await f.fd.currentEpoch();
      await f.fd.connect(v).checkIn(); await f.fd.connect(f.vs[4]).checkIn();
      const id = await job(f, "SUPER", S(1000)); await finalize(f, id);
      await expect(f.market.connect(v).exitVerifier()).to.emit(f.fd, "VerifierSuspended").withArgs(v.address, e, e + 2n);
      expect(await f.fd.verifierWeight(e)).to.equal(BONDS[4]);
      await f.market.connect(v).registerVerifierWithStake(S(2000)); // comes back immediately
      await nextEpoch(f);
      await expect(f.fd.connect(v).claim(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
      await expect(f.fd.connect(v).checkIn()).to.be.revertedWithCustomError(f.fd, "NotAllowed");
      await expect(f.fd.connect(f.vs[4]).claim(VER, ta, e)).to.emit(f.fd, "Claimed").withArgs(VER, ta, e, f.vs[4].address, S(25));
      // claim requires registration at claim time
      const e2 = await f.fd.currentEpoch(); await f.fd.connect(f.vs[5]).checkIn();
      await finalize(f, await job(f, "SUPER", S(1000)));
      await nextEpoch(f);
      await f.market.connect(f.vs[5]).exitVerifier();
      expect(await f.fd.verifierClaimable(ta, e2, f.vs[5].address)).to.equal(0n);
      await invariant(f);
    });

    it("C4 rollover: an epoch with no active verifier rolls at once; otherwise only after the claim window; claims stop after rollover", async function () {
      const f = await loadFixture(baseFixture);
      const ta = await f.token.getAddress(), e = await f.fd.currentEpoch();
      await finalize(f, await job(f, "SUPER", S(1000)));
      await expect(f.fd.rollover(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "TooEarly"); // running epoch
      const e1 = await nextEpoch(f);
      await expect(f.fd.rollover(VER, ta, e)).to.emit(f.fd, "RolledOver").withArgs(VER, ta, e, e1, S(25));
      expect((await f.fd.pools(VER, ta, e1)).amount).to.equal(S(25));
      await expect(f.fd.rollover(VER, ta, e)).to.be.revertedWithCustomError(f.fd, "TooEarly");
      await f.fd.connect(f.vs[0]).checkIn(); await f.fd.connect(f.vs[1]).checkIn();
      await nextEpoch(f);
      await f.fd.connect(f.vs[0]).claim(VER, ta, e1); // 10 of 25
      await expect(f.fd.rollover(VER, ta, e1)).to.be.revertedWithCustomError(f.fd, "TooEarly"); // within claim window (2)
      await nextEpoch(f); await expect(f.fd.rollover(VER, ta, e1)).to.be.revertedWithCustomError(f.fd, "TooEarly");
      const cur = await nextEpoch(f);
      await expect(f.fd.rollover(VER, ta, e1)).to.emit(f.fd, "RolledOver").withArgs(VER, ta, e1, cur, S(15));
      await expect(f.fd.connect(f.vs[1]).claim(VER, ta, e1)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
      await invariant(f);
    });
  });

  describe("D. Stakers' 2 % on USDC missions (paid in USDC)", function () {
    it("D1 claim by stake held during the WHOLE epoch (min of start/end), denominator = total stake at start; late staker gets 0; leftovers roll", async function () {
      const f = await loadFixture(baseFixture);
      const ua = await f.usdc.getAddress();
      await time.increase(5); const e = await nextEpoch(f); await time.increase(5);
      await f.staking.connect(f.outsider).stake(S(50000)); // joins mid-epoch
      await f.staking.connect(f.vs[9]).requestUnstake(S(5000)); // 10000 -> 5000 during the epoch
      await finalize(f, await job(f, f.usdc, U(1000)));
      await nextEpoch(f);
      const tS = await f.fd.epochStart(e), total = await f.staking.getPastTotalSupply(tS);
      expect(total).to.equal(S(20000) + S(100000));
      let sum = 0n;
      for (const a of [f.provider, ...f.vs]) {
        const exp = (U(20) * (a === f.vs[9] ? S(5000) : await f.staking.getPastVotes(a.address, tS))) / total;
        expect(await f.fd.stakerClaimable(ua, e, a.address)).to.equal(exp);
        await expect(f.fd.connect(a).claim(STK, ua, e)).to.emit(f.fd, "Claimed").withArgs(STK, ua, e, a.address, exp);
        sum += exp;
      }
      await expect(f.fd.connect(f.outsider).claim(STK, ua, e)).to.be.revertedWithCustomError(f.fd, "NothingToClaim");
      expect(sum).to.be.at.most(U(20));
      expect((await f.fd.pools(STK, ua, e)).claimed).to.equal(sum);
      await nextEpoch(f); await nextEpoch(f); const cur = await nextEpoch(f);
      await expect(f.fd.rollover(STK, ua, e)).to.emit(f.fd, "RolledOver").withArgs(STK, ua, e, cur, U(20) - sum);
      await invariant(f);
      evidence.push({ case: "D1 stakers USDC", poolUnits: U(20), claimedUnits: sum, lateStaker: "0", partialUnstaker: "min(start,end)" });
    });
  });

  describe("E. Buyback-and-burn reserve (USDC 0.5 % -> SUPER -> burned)", function () {
    async function withReserve() {
      const f = await baseFixture();
      await finalize(f, await job(f, f.usdc, U(1000))); // reserve = 5 USDC
      const router = await (await ethers.getContractFactory("MockBuybackRouter")).deploy(await f.token.getAddress(), 10n ** 30n); // 1 USDC -> 1 SUPER
      await f.token.transfer(await router.getAddress(), S(1000));
      return { ...f, router };
    }
    it("E1 disabled by default (no router, no price floor), keeper/governance only, amount and deadline checked", async function () {
      const f = await loadFixture(withReserve);
      const ua = await f.usdc.getAddress(), dl = BigInt(await time.latest()) + 600n;
      await expect(f.fd.swapAndBurn(ua, U(5), 0, dl)).to.be.revertedWithCustomError(f.fd, "InvalidParams"); // no router
      await f.fd.setBuyback(f.relayer.address, await f.router.getAddress());
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(5), 0, dl)).to.be.revertedWithCustomError(f.fd, "InvalidParams"); // no floor
      await f.fd.setMinSuperPerUnit(ua, 8n * 10n ** 29n); // floor 0.8 SUPER per USDC
      await expect(f.fd.connect(f.outsider).swapAndBurn(ua, U(5), 0, dl)).to.be.revertedWithCustomError(f.fd, "NotAllowed");
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(6), 0, dl)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, 0, 0, dl)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(5), 0, BigInt(await time.latest()) - 1n)).to.be.revertedWithCustomError(f.fd, "Expired");
      await expect(f.fd.connect(f.relayer).swapAndBurn(await f.token.getAddress(), 1, 0, dl)).to.be.revertedWithCustomError(f.fd, "InvalidParams");
    });
    it("E2 good swap: exactly the SUPER received is burned, reserve and liabilities drop, router allowance reset to 0", async function () {
      const f = await loadFixture(withReserve);
      const ua = await f.usdc.getAddress(), dl = BigInt(await time.latest()) + 600n;
      await f.fd.setBuyback(f.relayer.address, await f.router.getAddress()); await f.fd.setMinSuperPerUnit(ua, 8n * 10n ** 29n);
      const sup0 = await f.token.totalSupply();
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(5), S(4), dl)).to.emit(f.fd, "BoughtBackAndBurned").withArgs(ua, U(5), S(5));
      expect(sup0 - (await f.token.totalSupply())).to.equal(S(5));
      expect(await f.fd.burnReserve(ua)).to.equal(0n);
      expect(await f.usdc.allowance(await f.fd.getAddress(), await f.router.getAddress())).to.equal(0n);
      await invariant(f);
    });
    it("E3 slippage / sandwich protection: governance floor overrides a 0 minimum; bad price, over-pull and reentrancy all revert; partial fill keeps the rest", async function () {
      const f = await loadFixture(withReserve);
      const ua = await f.usdc.getAddress(), dl = BigInt(await time.latest()) + 600n;
      await f.fd.setBuyback(f.relayer.address, await f.router.getAddress()); await f.fd.setMinSuperPerUnit(ua, 8n * 10n ** 29n);
      await f.router.setRate(5n * 10n ** 29n); await f.router.setIgnoreMinOut(true); // manipulated price, broken router
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(5), 0, dl)).to.be.revertedWithCustomError(f.fd, "Slippage"); // floor 4 SUPER > 2.5
      await f.router.setRate(9n * 10n ** 29n);
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(5), S(5), dl)).to.be.revertedWithCustomError(f.fd, "Slippage"); // caller min 5 > 4.5
      await f.router.setRate(10n ** 30n); await f.router.setIgnoreMinOut(false);
      await f.router.setTryPullMore(true);
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(5), 0, dl)).to.be.revertedWithCustomError(f.usdc, "ERC20InsufficientAllowance");
      await f.router.setTryPullMore(false); await f.router.setReenter(true);
      await f.fd.connect(f.relayer).swapAndBurn(ua, U(1), 0, dl); // router requires its reentrant call to FAIL
      expect(await f.router.lastReenterOk()).to.equal(false);
      await f.router.setReenter(false); await f.router.setPullBps(5000); await f.fd.setMinSuperPerUnit(ua, 4n * 10n ** 29n); // floor checked on the FULL amountIn
      await expect(f.fd.connect(f.relayer).swapAndBurn(ua, U(2), 0, dl)).to.emit(f.fd, "BoughtBackAndBurned").withArgs(ua, U(1), S(1));
      expect(await f.fd.burnReserve(ua)).to.equal(U(3)); // 5 - 1 - 1(spent of 2), the unspent 1 went back
      await invariant(f);
    });
  });

  describe("F. Client contest bond in USDC (verifier deposits stay SUPER)", function () {
    it("F1 client contests in USDC and LOSES: bond 100 USDC, 3 jurors x 30 USDC, 10 USDC to majority (dust -> reserve), provider paid 900 + split", async function () {
      const f = await loadFixture(baseFixture);
      const ua = await f.usdc.getAddress(), id = await job(f, f.usdc, U(1000));
      const c0 = await f.usdc.balanceOf(f.creator.address), p0 = await f.usdc.balanceOf(f.provider.address);
      await expect(f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("f1"))).to.emit(f.market, "JobChallenged");
      const d = await f.market.disputes(id);
      expect([d.bond, d.voteFee, d.penalty, await f.market.bondRate(id)]).to.deep.equal([U(100), U(30), S(100), SPU]);
      expect(c0 - (await f.usdc.balanceOf(f.creator.address))).to.equal(U(100));
      const c = await seat(f, id); const j0 = await bals(f.usdc, c), js0 = await bals(f.token, c);
      await vote(f, id, [true, true, true]); await f.market.resolveDispute(id); await pastWindow(f, id);
      await f.market.finalizeDispute(id);
      const j1 = await bals(f.usdc, c), js1 = await bals(f.token, c);
      for (let i = 0; i < 3; i++) { expect(j1[i] - j0[i]).to.equal(U(30) + 3333333n); expect(js1[i]).to.equal(js0[i]); }
      expect(await f.usdc.balanceOf(f.provider.address) - p0).to.equal(U(1100)); // 900 payout + 200 stake
      expect(await f.fd.burnReserve(ua)).to.equal(U(5) + 1n); // 0.5 % + 1 unit of bond dust
      expect(c0 - (await f.usdc.balanceOf(f.creator.address))).to.equal(U(100));
      await invariant(f); await marketEmpty(f);
      evidence.push({ case: "F1 USDC bond, client loses", bond: "100 USDC", perJuror: "30 USDC + 3.333333 USDC", dustToReserve: "0.000001 USDC" });
    });

    it("F2 client contests in USDC and WINS: full 1000 USDC refund, NO fee, 10 USDC bond back + 90 USDC reimbursed from the 200 USDC stake + 11 USDC", async function () {
      const f = await loadFixture(baseFixture);
      const id = await job(f, f.usdc, U(1000));
      const ua = await f.usdc.getAddress();
      const c0 = await f.usdc.balanceOf(f.creator.address), cs0 = await f.token.balanceOf(f.creator.address), ps0 = await f.staking.balanceOf(f.provider.address);
      const reserve0 = await f.fd.burnReserve(ua);
      await f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("f2"));
      const c = await seat(f, id); const j0 = await bals(f.usdc, c), js0 = await bals(f.token, c);
      await vote(f, id, [false, false, false]); await f.market.resolveDispute(id); await pastWindow(f, id);
      const sup0 = await f.token.totalSupply(), blk = await ethers.provider.getBlockNumber();
      await f.market.finalizeDispute(id);
      expect((await f.fd.queryFilter(f.fd.filters.FeeDistributed(), blk + 1)).length).to.equal(0); // no 10 %
      expect((await f.usdc.balanceOf(f.creator.address)) - c0).to.equal(U(1000) - U(100) + U(10) + U(90) + U(11));
      expect((await f.token.balanceOf(f.creator.address)) - cs0).to.equal(0n);
      expect(ps0 - (await f.staking.balanceOf(f.provider.address))).to.equal(0n);
      const j1 = await bals(f.usdc, c), js1 = await bals(f.token, c), share = U(11) / 3n;
      for (let i = 0; i < 3; i++) { expect(j1[i] - j0[i]).to.equal(U(30) + share); expect(js1[i] - js0[i]).to.equal(0n); }
      expect(await f.token.totalSupply()).to.equal(sup0);
      expect((await f.fd.burnReserve(ua)) - reserve0).to.equal(U(88) + (U(11) - share * 3n));
      await invariant(f); await marketEmpty(f);
      evidence.push({ case: "F2 USDC bond, client wins", refundUSDC: "1000", feeTaken: "0", bondBackUSDC: "10", reimbursedUSDC: "90 + 11" });
    });

    it("F3 USDC appeal by the provider (reversal): appeal bond 200 USDC, 5 appeal jurors x 30 USDC, 50 USDC back to appellant, round-0 majority penalized in SUPER", async function () {
      const f = await loadFixture(baseFixture);
      const id = await job(f, f.usdc, U(1000));
      await f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("f3"));
      const c0 = await seat(f, id);
      await vote(f, id, [false, false, true]); await f.market.resolveDispute(id);
      const p0 = await f.usdc.balanceOf(f.provider.address), b0 = await Promise.all(c0.map(async (v) => (await f.market.verifiers(v)).bond));
      await expect(f.market.connect(f.provider).appeal(id)).to.emit(f.market, "Appealed").withArgs(id, f.provider.address, U(200), anyUint());
      expect(p0 - (await f.usdc.balanceOf(f.provider.address))).to.equal(U(200));
      const c1 = await seat(f, id); expect(c1.length).to.equal(5);
      const a0 = await bals(f.usdc, c1);
      await vote(f, id, [true, true, true, true, true]); await f.market.resolveDispute(id);
      const a1 = await bals(f.usdc, c1);
      for (let i = 0; i < 5; i++) expect(a1[i] - a0[i]).to.equal(U(30) + U(2)); // vote fee + 10 USDC bond remainder / 5
      expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(-U(200) + U(50) + U(900) + U(200)); // appeal + remainder + payout + stake
      for (let i = 0; i < 3; i++) expect((await f.market.verifiers(c0[i])).bond).to.equal(i < 2 ? b0[i] - S(100) : b0[i]);
      await invariant(f); await marketEmpty(f);
    });

    it("F4 USDC appeal upheld: appeal bond remainder 50 USDC to the appeal majority; client refunded in full", async function () {
      const f = await loadFixture(baseFixture);
      const id = await job(f, f.usdc, U(1000));
      const cr0 = await f.usdc.balanceOf(f.creator.address);
      await f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("f4"));
      await seat(f, id); await vote(f, id, [false, false, true]); await f.market.resolveDispute(id);
      await f.market.connect(f.provider).appeal(id);
      const c1 = await seat(f, id); const a0 = await bals(f.usdc, c1);
      await vote(f, id, [false, false, false, false, false]); await f.market.resolveDispute(id);
      const a1 = await bals(f.usdc, c1);
      // vote fee 30 + appeal remainder 10 + slash verifier share: round-0 fees 90, stake 200, rest 110, 10% = 11, 11/5 = 2.2
      for (let i = 0; i < 5; i++) expect(a1[i] - a0[i]).to.equal(U(30) + U(10) + U(11) / 5n);
      expect((await f.usdc.balanceOf(f.creator.address)) - cr0).to.equal(U(910) + U(90) + U(11)); // bond remainder + USDC stake reimbursement
      await invariant(f); await marketEmpty(f);
    });

    it("F5 SUPER bond path unchanged on a USDC mission (challengeJob), and challengeJobInPaymentToken on a SUPER mission == challengeJob", async function () {
      const f = await loadFixture(baseFixture);
      const id = await job(f, f.usdc, U(1000));
      await f.market.connect(f.challenger).challengeJob(id, ethers.id("f5"));
      const d = await f.market.disputes(id);
      expect([d.bond, d.voteFee, await f.market.bondRate(id)]).to.deep.equal([S(100), S(30), 0n]);
      const c = await seat(f, id); const js0 = await bals(f.token, c);
      await vote(f, id, [true, true, true]); await f.market.resolveDispute(id); await pastWindow(f, id); await f.market.finalizeDispute(id);
      const js1 = await bals(f.token, c); for (let i = 0; i < 3; i++) expect(js1[i] - js0[i]).to.equal(S(30) + S(10) / 3n);
      const id2 = await job(f, "SUPER", S(1000));
      await f.market.connect(f.challenger).challengeJobInPaymentToken(id2, ethers.id("f5b"));
      const d2 = await f.market.disputes(id2);
      expect([d2.bond, d2.voteFee, await f.market.bondRate(id2)]).to.deep.equal([S(100), S(30), 1n]);
      const c2 = await seat(f, id2); await vote(f, id2, [false, false, false]); await f.market.resolveDispute(id2); await pastWindow(f, id2);
      const ch0 = await f.token.balanceOf(f.challenger.address);
      await f.market.finalizeDispute(id2);
      expect((await f.token.balanceOf(f.challenger.address)) - ch0).to.equal(S(10) + S(90) + S(11));
      await invariant(f); await marketEmpty(f);
    });

    it("F6 client wins on a SUPER mission too: full refund, no fee to the module", async function () {
      const f = await loadFixture(baseFixture);
      const id = await job(f, "SUPER", S(1000)); const c0 = await f.token.balanceOf(f.creator.address);
      await f.market.connect(f.creator).challengeJob(id, ethers.id("f6"));
      await seat(f, id); await vote(f, id, [false, false, true]); await f.market.resolveDispute(id); await pastWindow(f, id);
      const blk = await ethers.provider.getBlockNumber();
      await expect(f.market.finalizeDispute(id)).to.emit(f.market, "JobRefunded").withArgs(id, f.creator.address, S(1000));
      expect((await f.fd.queryFilter(f.fd.filters.FeeDistributed(), blk + 1)).length).to.equal(0);
      expect((await f.token.balanceOf(f.creator.address)) - c0).to.be.greaterThan(S(1000) - S(100)); // refund + bond back + reimbursements
      await invariant(f); await marketEmpty(f);
    });
    it("F7 USDC bond and NO jury (failed Draw -> arbitration): provider-valid gives the 100 USDC bond to the provider; client-valid returns it to the client", async function () {
      const f = await loadFixture(baseFixture);
      const ids = [await job(f, f.usdc, U(1000)), await job(f, f.usdc, U(1000))];
      for (const id of ids) await f.market.connect(f.creator).challengeJobInPaymentToken(id, ethers.id("f7-" + id));
      const dl = (await f.market.effectiveProtectedDeadline(ids[1])) + 1n; await time.increaseTo(dl);
      for (const id of ids) await f.market.connect(f.outsider).resolveStale(id);
      const p0 = await f.usdc.balanceOf(f.provider.address), c0 = await f.usdc.balanceOf(f.creator.address), cs0 = await f.token.balanceOf(f.creator.address);
      await f.market.arbitrate(ids[0], true);
      expect((await f.usdc.balanceOf(f.provider.address)) - p0).to.equal(U(100) + U(900) + U(200));
      await f.market.arbitrate(ids[1], false);
      expect((await f.usdc.balanceOf(f.creator.address)) - c0).to.equal(U(100) + U(1000) + U(20)); // +10 % of the 200 USDC stake
      expect((await f.token.balanceOf(f.creator.address)) - cs0).to.equal(0n);
      await invariant(f); await marketEmpty(f);
    });
  });

  describe("G. Reentrancy", function () {
    it("G1 a token calling back during the fee split cannot re-enter the fee module nor the marketplace", async function () {
      const f = await loadFixture(baseFixture);
      const hook = await (await ethers.getContractFactory("MockHookToken")).deploy(); const ha = await hook.getAddress();
      await f.market.setPaymentToken(ha, true, U(1000000), SPU);
      await hook.mint(f.creator.address, U(10000)); await hook.connect(f.creator).approve(await f.market.getAddress(), ethers.MaxUint256);
      await hook.mint(f.provider.address, U(400)); await hook.connect(f.provider).approve(await f.market.getAddress(), ethers.MaxUint256);
      const id = await job(f, hook, U(1000)), id2 = await job(f, hook, U(1000));
      await pastWindow(f, id2);
      await hook.setHook(await f.fd.getAddress(), f.fd.interface.encodeFunctionData("withdrawTreasury", [ha, f.treasury.address]));
      await f.market.finalizeJob(id);
      expect(await hook.lastHookOk()).to.equal(false); expect((await hook.lastHookRet()).slice(0, 10)).to.equal(REENTRANT);
      await hook.setHook(await f.market.getAddress(), f.market.interface.encodeFunctionData("finalizeJob", [id2]));
      await f.market.finalizeJob(id2); // id2 itself finalizes normally; the hook's re-entry attempt fails
      expect((await f.market.jobs(id2)).status).to.equal(5n); // Finalized exactly once
      expect(await hook.balanceOf(f.provider.address)).to.equal(U(2200)); // minted 400 for two 200 stakes, then 2x (900 payout + 200 stake)
      expect(await hook.lastHookOk()).to.equal(false); expect((await hook.lastHookRet()).slice(0, 10)).to.equal(REENTRANT);
      await invariant(f, [hook]);
    });
  });

  describe("H. Randomized invariant run (seeded, reproducible)", function () {
    for (const seedName of ["seed-A", "seed-B", "seed-C"]) {
      it(`H ${seedName}: random missions (SUPER/USDC, odd budgets), check-ins, epochs, claims, rollovers -> balance == liabilities, claimed <= pool, dust bound`, async function () {
        const f = await loadFixture(baseFixture);
        const ta = await f.token.getAddress(), ua = await f.usdc.getAddress();
        let seed = ethers.id(seedName); const rnd = (n) => { seed = ethers.keccak256(seed); return Number(BigInt(seed) % BigInt(n)); };
        const stakers = [f.provider, ...f.vs]; let missions = 0, claims = 0;
        for (let step = 0; step < 40; step++) {
          const op = rnd(7);
          if (op <= 1) {
            const usd = rnd(2) === 0, amt = usd ? U(1 + rnd(3000)) + BigInt(rnd(999999)) : S(1 + rnd(3000)) + BigInt(rnd(1e9));
            await finalize(f, await job(f, usd ? f.usdc : "SUPER", amt)); missions++;
          } else if (op === 2) { await f.fd.connect(f.vs[rnd(10)]).checkIn().catch(() => {}); }
          else if (op === 3) { await nextEpoch(f); }
          else if (op === 4) { const cur = Number(await f.fd.currentEpoch()); if (cur > 0) { await f.fd.connect(f.vs[rnd(10)]).claim(VER, rnd(2) ? ta : ua, rnd(cur)).then(() => claims++).catch(() => {}); } }
          else if (op === 5) { const cur = Number(await f.fd.currentEpoch()); if (cur > 0) { await f.fd.connect(stakers[rnd(11)]).claim(STK, ua, rnd(cur)).then(() => claims++).catch(() => {}); } }
          else { const cur = Number(await f.fd.currentEpoch()); if (cur > 0) await f.fd.rollover(rnd(2), rnd(2) ? ta : ua, rnd(cur)).catch(() => {}); }
          await invariant(f);
        }
        // drain: claim everything claimable for every past epoch, then check pools
        const cur = Number(await nextEpoch(f));
        for (let e = 0; e < cur; e++) {
          for (const [kind, tok] of [[VER, ta], [VER, ua], [STK, ua]]) {
            const who = kind === VER ? f.vs : stakers;
            for (const a of who) await f.fd.connect(a).claim(kind, tok, e).then(() => claims++).catch(() => {});
            const p = await f.fd.pools(kind, tok, e);
            expect(p.claimed).to.be.at.most(p.amount);
            if (kind === VER && !p.rolled && (await f.fd.verifierWeight(e)) > 0n) expect(p.amount - p.claimed).to.be.lessThan(11n); // floor dust only
          }
        }
        await invariant(f); await marketEmpty(f);
        evidence.push({ case: "H " + seedName, steps: 40, missions, claims, result: "invariants held" });
      });
    }
  });
});

function anyUint() { return require("@nomicfoundation/hardhat-chai-matchers/withArgs").anyUint; }
