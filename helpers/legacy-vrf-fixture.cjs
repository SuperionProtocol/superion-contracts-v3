// EXPLICIT LEGACY TEST ADAPTER: supplies a deterministic MOCK result before old draw calls.
// This is NOT production behavior and proves no VRF cryptographic verification.
const {ethers,network}=require('hardhat');
async function legacyFactory(){
 if(network.name!=='hardhat'||(await ethers.provider.getNetwork()).chainId!==31337n)throw Error('LOCAL ONLY');
 const factory=await ethers.getContractFactory('SuperionJobMarketplaceV3');
 return {deploy:async(...args)=>{
  const mock=await(await ethers.getContractFactory('LocalVrfCoordinatorMock')).deploy();const sub=await mock.nextSubscription();await mock.createSubscription();await mock.fundSubscription(sub,10000);
  const config={coordinator:await mock.getAddress(),subscriptionId:sub,keyHash:ethers.id('LOCAL_ONLY_NOT_A_NETWORK_KEYHASH'),confirmations:3,callbackGasLimit:Number(require('./vrf-config.cjs').BASE_SEPOLIA_PLANNED.callbackGasLimit),nativePayment:false};
  // FEES-2026-11-26: the fee module is deployed first, bound to the market's predicted CREATE address.
  // ABSENT-VERIFIER-2026-11-29: the delegatecall seating module is deployed before (no constructor argument).
  const seats=await(await ethers.getContractFactory('SuperionMarketV3Seats')).deploy();
  const [dep]=await ethers.getSigners();const n=await ethers.provider.getTransactionCount(dep.address);
  const fd=await(await ethers.getContractFactory('SuperionFeeDistributor')).deploy(ethers.getCreateAddress({from:dep.address,nonce:n+1}),args[0],args[1]);
  const market=await factory.deploy(...args,config,await fd.getAddress(),await seats.getAddress());await mock.addConsumer(sub,await market.drawEngine());return market;
 }};
}
async function oracle(market){return ethers.getContractAt('FrozenVrfDraw',await market.drawEngine());}
async function fulfillMock(market,id,word=42n){
 const engine=await oracle(market),d=await market.disputes(id),s=await engine.status(id,d.round);
 if(s.state===1n){const mock=await ethers.getContractAt('LocalVrfCoordinatorMock',await engine.coordinator());await mock.fulfill(s.requestId,word);}
}
async function legacyDraw(market,id,...args){await fulfillMock(market,id);return market.drawCommittee(id,...args);}
module.exports={legacyFactory,legacyDraw,fulfillMock,oracle};
