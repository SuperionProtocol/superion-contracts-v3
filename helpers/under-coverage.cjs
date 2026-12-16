// solidity-coverage sets this on the Hardhat environment for the coverage task only
// (plugins/hardhat.plugin.js). Normal `hardhat test` leaves it unset.
function underCoverage() {
  return require("hardhat").__SOLIDITY_COVERAGE_RUNNING === true;
}

module.exports = { underCoverage };
