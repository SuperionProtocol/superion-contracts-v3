// Instrumentation scope for `npx hardhat coverage`.
//
// "test" and "deploy" are mocks, historical staking copies, and the Safe guard
// setup helper. They are not the system under test.
//
// Legacy V2 contracts the V3 deployment does not construct or call are skipped
// so they do not dilute the report: SuperionGovernor, SuperionJobMarketplaceV2,
// and the thin SuperionTimelock wrapper. No test deploys them; only scripts/v2
// still names them.
//
// SuperionStakingV2 is NOT skipped. V3 uses that contract (the "V2" in the name
// is historical). v2/ISuperToken.sol stays as well: the market, the fee
// distributor, and staking import it. It is an interface and has no measurable code.
module.exports = {
  skipFiles: [
    "test",
    "deploy",
    "v2/SuperionGovernor.sol",
    "v2/SuperionJobMarketplaceV2.sol",
    "v2/SuperionTimelock.sol",
  ],
};
