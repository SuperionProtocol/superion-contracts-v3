// LOCAL ONLY (Hardhat 31337). Cursor audit hardenings of 2 Dec 2026, applied locally, nothing deployed:
//   H6 — SuperionGovernanceTimelock: revokeRole(OPERATOR_ROLE, officialMarket) via the Timelock reverts
//        ProtectedRoleRevocation (would freeze lock/unlock/slash). Revoke of a previous, no-longer-official
//        market remains allowed. DEFAULT_ADMIN_ROLE cannot be revoked from the timelock itself.
//   M1 — Same protection applied to renounceRole (was unfiltered): renounceRole(DEFAULT_ADMIN_ROLE, timelock)
//        via the Timelock reverts ProtectedRoleRevocation on staking / market / token / self. Harmless
//        renounces (e.g. PAUSER held by the Safe, called by the Safe directly) are out of scope.
//   M7 — updateMarket atomically revokes OPERATOR_ROLE from the previous official market on staking
//        (no bi-operator window). The new official market can still receive OPERATOR_ROLE afterwards.
//   H2 — SuperionMarketV3Seats.setPaymentToken: cannot allowlist an EOA / address with empty bytecode
//        (already enforced; no new storage variable, M5-safe). allowed==false still disables a real ERC-20.
const { expect } = require("chai");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { network, ethers } = require("hardhat");
const H = require("../helpers/filing-shortage-fixture.cjs");
const { P, time } = H;
const { governedDeploy, DELAY } = require("../helpers/governed-deploy.cjs");
const { legacyFactory } = require("../helpers/legacy-vrf-fixture.cjs");
const { MARKETPLACE_V3_PARAMS_FEES_2026_11_26: PF } = require("../scripts/v3/config.cjs");

const S = (x) => ethers.parseEther(String(x));
const U = (x) => ethers.parseUnits(String(x), 6);
const MAX = 10n ** 24n; // SuperionMarketV3Seats.MAX_SUPER_PER_UNIT

async function gov() {
  const g = await governedDeploy(ethers, P);
  g.TL = await g.timelock.getAddress();
  g.S = await g.safe.getAddress();
  return g;
}

let saltN = 0;
async function asSafe(g) {
  await network.provider.send("hardhat_impersonateAccount", [g.S]);
  await network.provider.send("hardhat_setBalance", [g.S, "0xDE0B6B3A7640000"]);
  return ethers.getSigner(g.S);
}
async function scheduleAndWait(g, target, data) {
  const s = await asSafe(g);
  const salt = ethers.id("h6m7" + (saltN++));
  await g.timelock.connect(s).schedule(target, 0, data, ethers.ZeroHash, salt, DELAY);
  await time.increase(DELAY);
  return () => g.timelock.connect(s).execute(target, 0, data, ethers.ZeroHash, salt);
}
const grant = (c, role, acct) => c.interface.encodeFunctionData("grantRole", [role, acct]);
const revoke = (c, role, acct) => c.interface.encodeFunctionData("revokeRole", [role, acct]);
const renounce = (c, role, acct) => c.interface.encodeFunctionData("renounceRole", [role, acct]);
const upd = (g, a) => g.timelock.interface.encodeFunctionData("updateMarket", [a]);
const newMarket = async (g, staking) =>
  (await legacyFactory()).deploy(
    await g.token.getAddress(),
    staking || await g.staking.getAddress(),
    g.TL, g.S, g.S, g.treasury.address, P
  );

describe("Audit Cursor 2026-12-02 H6: revokeRole of official operator / timelock admin blocked (LOCAL)", function () {
  it("revokeRole(OPERATOR_ROLE, officialMarket) via the Timelock reverts ProtectedRoleRevocation and the role is kept", async function () {
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    const R = await g.staking.OPERATOR_ROLE();
    const M = await g.market.getAddress();
    expect(await g.timelock.officialMarket()).to.equal(M);
    expect(await g.staking.hasRole(R, M)).to.equal(true);
    expect(await g.timelock.isProtectedRoleRevocation(R, M)).to.equal(true);
    const exec = await scheduleAndWait(g, SA, revoke(g.staking, R, M));
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(R, M);
    expect(await g.staking.hasRole(R, M)).to.equal(true);
  });

  it("revokeRole(DEFAULT_ADMIN_ROLE, timelock) via the Timelock reverts (would brick governance)", async function () {
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    expect(await g.staking.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
    expect(await g.timelock.isProtectedRoleRevocation(ethers.ZeroHash, g.TL)).to.equal(true);
    const exec = await scheduleAndWait(g, SA, revoke(g.staking, ethers.ZeroHash, g.TL));
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(ethers.ZeroHash, g.TL);
    expect(await g.staking.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
  });

  it("after updateMarket, revokeRole(OPERATOR_ROLE, oldMarket) remains allowed (old market is no longer official)", async function () {
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    const R = await g.staking.OPERATOR_ROLE();
    const M = await g.market.getAddress();
    const n = await newMarket(g);
    const N = await n.getAddress();
    // Switch official market (M7 also drops M's OPERATOR_ROLE immediately).
    await (await scheduleAndWait(g, g.TL, upd(g, N)))();
    expect(await g.timelock.officialMarket()).to.equal(N);
    expect(await g.staking.hasRole(R, M)).to.equal(false);
    expect(await g.timelock.isProtectedRoleRevocation(R, M)).to.equal(false);
    expect(await g.timelock.isProtectedRoleRevocation(R, N)).to.equal(true);
    // A later revoke of the previous official market is still accepted (idempotent no-op if already revoked).
    await expect((await scheduleAndWait(g, SA, revoke(g.staking, R, M)))()).to.not.be.reverted;
    expect(await g.staking.hasRole(R, M)).to.equal(false);
    // The new official market still cannot have its OPERATOR_ROLE revoked while official.
    await expect((await scheduleAndWait(g, SA, grant(g.staking, R, N)))()).to.not.be.reverted;
    await expect((await scheduleAndWait(g, SA, revoke(g.staking, R, N)))())
      .to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(R, N);
    expect(await g.staking.hasRole(R, N)).to.equal(true);
  });
});

describe("Audit Cursor 2026-12-02 M1: renounceRole of protected holders blocked (LOCAL)", function () {
  it("renounceRole(DEFAULT_ADMIN_ROLE, timelock) on staking via the Timelock reverts and admin is kept", async function () {
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    expect(await g.staking.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
    expect(await g.timelock.isProtectedRoleRevocation(ethers.ZeroHash, g.TL)).to.equal(true);
    const exec = await scheduleAndWait(g, SA, renounce(g.staking, ethers.ZeroHash, g.TL));
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(ethers.ZeroHash, g.TL);
    expect(await g.staking.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
  });

  it("renounceRole(DEFAULT_ADMIN_ROLE, timelock) on market / token / self via the Timelock reverts", async function () {
    const g = await loadFixture(gov);
    const M = await g.market.getAddress();
    const TK = await g.token.getAddress();
    expect(await g.market.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
    expect(await g.token.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
    expect(await g.timelock.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);

    await expect((await scheduleAndWait(g, M, renounce(g.market, ethers.ZeroHash, g.TL)))())
      .to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(ethers.ZeroHash, g.TL);
    await expect((await scheduleAndWait(g, TK, renounce(g.token, ethers.ZeroHash, g.TL)))())
      .to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(ethers.ZeroHash, g.TL);
    await expect((await scheduleAndWait(g, g.TL, renounce(g.timelock, ethers.ZeroHash, g.TL)))())
      .to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(ethers.ZeroHash, g.TL);

    expect(await g.market.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
    expect(await g.token.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
    expect(await g.timelock.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
  });

  it("renounceRole(OPERATOR_ROLE, officialMarket) via the Timelock is also refused (same H6 set)", async function () {
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    const R = await g.staking.OPERATOR_ROLE();
    const M = await g.market.getAddress();
    expect(await g.staking.hasRole(R, M)).to.equal(true);
    // Would fail AccessControlBadConfirmation if it reached staking (callerConfirmation != msg.sender),
    // but the Timelock filter rejects first with ProtectedRoleRevocation.
    const exec = await scheduleAndWait(g, SA, renounce(g.staking, R, M));
    await expect(exec()).to.be.revertedWithCustomError(g.timelock, "ProtectedRoleRevocation").withArgs(R, M);
    expect(await g.staking.hasRole(R, M)).to.equal(true);
  });

  it("renounceRole(DEFAULT_ADMIN_ROLE, outsider) is not Timelock-protected and fails at AccessControlBadConfirmation", async function () {
    // Governed wiring: the only role the Timelock holds on staking/market/token is DEFAULT_ADMIN_ROLE,
    // so there is no successful non-protected renounceRole path through _execute. Complementary case:
    // a mismatched callerConfirmation is not in the H6 set and reaches AccessControl.
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    expect(await g.timelock.isProtectedRoleRevocation(ethers.ZeroHash, g.outsider.address)).to.equal(false);
    const exec = await scheduleAndWait(g, SA, renounce(g.staking, ethers.ZeroHash, g.outsider.address));
    await expect(exec()).to.be.revertedWithCustomError(g.staking, "AccessControlBadConfirmation");
    expect(await g.staking.hasRole(ethers.ZeroHash, g.TL)).to.equal(true);
  });
});

describe("Audit Cursor 2026-12-02 M7: updateMarket revokes the previous OPERATOR atomically (LOCAL)", function () {
  it("updateMarket(newMarket): oldMarket loses OPERATOR_ROLE immediately; newMarket can receive it in the same batch; no bi-operator window", async function () {
    const g = await loadFixture(gov);
    const s = await asSafe(g);
    const SA = await g.staking.getAddress();
    const R = await g.staking.OPERATOR_ROLE();
    const M = await g.market.getAddress();
    const n = await newMarket(g);
    const N = await n.getAddress();
    expect(await g.staking.hasRole(R, M)).to.equal(true);
    expect(await g.staking.hasRole(R, N)).to.equal(false);

    const tg = [g.TL, SA];
    const ds = [upd(g, N), grant(g.staking, R, N)];
    const vals = [0, 0];
    const salt = ethers.id("m7-batch" + (saltN++));
    await g.timelock.connect(s).scheduleBatch(tg, vals, ds, ethers.ZeroHash, salt, DELAY);
    await time.increase(DELAY);
    const tx = await g.timelock.connect(s).executeBatch(tg, vals, ds, ethers.ZeroHash, salt);
    await expect(tx).to.emit(g.timelock, "OfficialMarketUpdated").withArgs(M, N);
    await expect(tx).to.emit(g.staking, "RoleRevoked").withArgs(R, M, g.TL);
    await expect(tx).to.emit(g.staking, "RoleGranted").withArgs(R, N, g.TL);

    expect(await g.timelock.officialMarket()).to.equal(N);
    expect(await g.staking.hasRole(R, M)).to.equal(false);
    expect(await g.staking.hasRole(R, N)).to.equal(true);
  });

  it("updateMarket alone (no grant in the same batch) still drops the old OPERATOR immediately; the new market can be granted afterwards", async function () {
    const g = await loadFixture(gov);
    const SA = await g.staking.getAddress();
    const R = await g.staking.OPERATOR_ROLE();
    const M = await g.market.getAddress();
    const n = await newMarket(g);
    const N = await n.getAddress();
    await (await scheduleAndWait(g, g.TL, upd(g, N)))();
    expect(await g.timelock.officialMarket()).to.equal(N);
    expect(await g.staking.hasRole(R, M)).to.equal(false);
    expect(await g.staking.hasRole(R, N)).to.equal(false); // not yet granted
    await expect((await scheduleAndWait(g, SA, grant(g.staking, R, N)))()).to.not.be.reverted;
    expect(await g.staking.hasRole(R, N)).to.equal(true);
    expect(await g.staking.hasRole(R, M)).to.equal(false);
  });
});

describe("Audit Cursor 2026-12-02 H2: setPaymentToken rejects EOAs, accepts ERC-20 (LOCAL, no storage change)", function () {
  async function deployMarket() {
    const all = await ethers.getSigners();
    const [admin, creator, treasury, outsider] = all;
    const token = await (await ethers.getContractFactory("SuperionToken")).deploy(admin.address);
    const staking = await (await ethers.getContractFactory("SuperionStakingV2")).deploy(await token.getAddress(), admin.address, 60);
    const market = await (await legacyFactory()).deploy(await token.getAddress(), await staking.getAddress(), admin.address, admin.address, admin.address, treasury.address, PF);
    await staking.grantRole(await staking.OPERATOR_ROLE(), await market.getAddress());
    const seats = await ethers.getContractAt("SuperionMarketV3Seats", await market.seatModule());
    const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
    return { admin, creator, treasury, outsider, token, staking, market, seats, usdc };
  }

  it("setPaymentToken(eoa, true, ...) reverts InvalidParams; a real ERC-20 is accepted; allowed==false still disables it", async function () {
    const f = await deployMarket();
    const eoa = f.outsider.address;
    expect(await ethers.provider.getCode(eoa)).to.equal("0x");
    await expect(f.market.setPaymentToken(eoa, true, U(1_000_000), 10n ** 12n))
      .to.be.revertedWithCustomError(f.market, "InvalidParams");
    // address(0) is also refused
    await expect(f.market.setPaymentToken(ethers.ZeroAddress, true, U(1_000_000), 10n ** 12n))
      .to.be.revertedWithCustomError(f.market, "InvalidParams");

    const u = await f.usdc.getAddress();
    expect((await ethers.provider.getCode(u)).length).to.be.greaterThan(2);
    await expect(f.market.setPaymentToken(u, true, U(1_000_000), 10n ** 12n))
      .to.emit(f.market, "PaymentTokenUpdated").withArgs(u, true, U(1_000_000), 10n ** 12n);
    expect((await f.market.paymentTokens(u)).allowed).to.equal(true);
    expect((await f.market.paymentTokens(u)).superPerUnit).to.equal(10n ** 12n);

    // Cleanup / disable of a previously allowed ERC-20 still works (allowed==false).
    await expect(f.market.setPaymentToken(u, false, 0, 0))
      .to.emit(f.market, "PaymentTokenUpdated").withArgs(u, false, 0, 0);
    expect((await f.market.paymentTokens(u)).allowed).to.equal(false);

    // An EOA still cannot be written even with allowed==false (existing stricter bytecode check).
    await expect(f.market.setPaymentToken(eoa, false, 0, 0))
      .to.be.revertedWithCustomError(f.market, "InvalidParams");

    // Cap from H3 is unchanged: rate at MAX is accepted, MAX+1 is not.
    await expect(f.market.setPaymentToken(u, true, U(1_000_000), MAX + 1n))
      .to.be.revertedWithCustomError(f.market, "InvalidParams");
    await expect(f.market.setPaymentToken(u, true, U(1_000_000), MAX))
      .to.emit(f.market, "PaymentTokenUpdated").withArgs(u, true, U(1_000_000), MAX);
  });
});
