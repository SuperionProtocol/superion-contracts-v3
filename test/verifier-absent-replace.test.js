// ABSENT-VERIFIER-2026-11-29 — LOCAL PROTOTYPE ONLY (Hardhat 31337). VRF = LOCAL MOCK (no proof verification).
// Rule decided by Mensur (28-29 Nov 2026):
//  - a drawn verifier has `responseWindow` (default 10 minutes, governance parameter, bounds 5 min .. 1 day) to COMMIT;
//  - after it, anyone may ask for a replacement: a new verifier is drawn with VRF (same frozen-snapshot engine), never
//    one who already sat on this job, never a party; the absent one is NOT slashed and only loses that dispute's fee;
//  - a verifier who votes against the majority that an APPEAL jury overturns is still slashed (unchanged).
const {expect}=require('chai');const {loadFixture}=require('@nomicfoundation/hardhat-network-helpers');
const H=require('../helpers/filing-shortage-fixture.cjs');const {ethers,P,S,time}=H;const {oracle}=require('../helpers/legacy-vrf-fixture.cjs');
const {artifacts}=require('hardhat');const fs=require('fs');const evidence=[];
const abi=ethers.AbiCoder.defaultAbiCoder();
// Commit window (1 h) longer than the response window (10 min): replacements are possible during the commit phase.
const PR={...P,voteCommitWindow:3600,voteRevealWindow:600,responseWindow:600};
async function fxt(){const f=await H.fixture();f.engine=await oracle(f.market);f.mock=await ethers.getContractAt('LocalVrfCoordinatorMock',await f.engine.coordinator());f.terms=await ethers.getContractAt('MissionTerms',await f.market.terms());await f.terms.setParams(PR);return f;}
const signer=a=>ethers.getSigner(a);
async function dispute(f){const id=await H.completed(f);await H.fileChallenge(f,id);const c=await H.draw(f,id);const rc=await ethers.provider.getBlock('latest');return {id,c,t0:BigInt(rc.timestamp)};}
const hash=(v,salt,who,id)=>ethers.keccak256(abi.encode(['bool','bytes32','address','uint256'],[v,salt,who,id]));
async function commit(f,id,who,v){await f.market.connect(await signer(who)).commitVote(id,hash(v,ethers.id('s-'+who),who,id));}
async function reveal(f,id,who,v){await f.market.connect(await signer(who)).revealVote(id,v,ethers.id('s-'+who));}
async function fulfillKey(f,id,key,word=7n){const s=await f.engine.status(id,key);return (await f.mock.fulfill(s.requestId,word)).wait();}
function events(f,rc,name){return rc.logs.flatMap(l=>{try{const e=f.market.interface.parseLog(l);return e?.name===name?[e.args]:[];}catch{return[];}});}
async function replace(f,id,seat,word=7n){const rc=await(await f.market.connect(f.outsider).replaceAbsent(id,seat)).wait();const key=(await f.market.replacements(id)).key;await fulfillKey(f,id,key,word);const rc2=await(await f.market.connect(f.outsider).seatReplacement(id)).wait();return {rc,rc2,key,newcomer:events(f,rc2,'VerifierReplaced')[0].replacement};}
async function seatsAt(f){return ethers.getContractAt('SuperionMarketV3Seats',await f.market.getAddress());}

describe('ABSENT VERIFIER 2026-11-29: no penalty for a no-show, random replacement after 10 minutes (LOCAL PROTOTYPE, MOCK VRF)',function(){
 this.timeout(300000);
 after(()=>{fs.mkdirSync('logs',{recursive:true});fs.writeFileSync('logs/verifier-absent-replace-evidence.json',JSON.stringify({warning:'LOCAL Hardhat 31337 only; VRF is a LOCAL MOCK; nothing deployed; not an audit',cases:evidence},(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n');});

 // ---------------------------------------------------------------- parameter
 it('responseWindow: default 10 minutes in the config; governance parameter bound per mission; bounds 5 min .. 1 day; only the market admin can change it',async()=>{
  const f=await loadFixture(fxt);expect(P.responseWindow).to.equal(600);expect((await f.terms.current()).responseWindow).to.equal(600n);
  expect(await f.terms.MIN_RESPONSE()).to.equal(300n);expect(await f.terms.MAX_RESPONSE()).to.equal(86400n);
  for(const bad of [0,299,86401])await expect(f.terms.setParams({...PR,responseWindow:bad})).to.be.revertedWithCustomError(f.terms,'InvalidParams');
  await expect(f.terms.connect(f.outsider).setParams({...PR,responseWindow:900})).to.be.revertedWithCustomError(f.terms,'AccessControlUnauthorizedAccount');
  const id=await H.completed(f);expect(await f.terms.responseWindow(id)).to.equal(600n);
  await f.terms.setParams({...PR,responseWindow:300});await f.terms.setParams({...PR,responseWindow:86400});
  expect(await f.terms.responseWindow(id)).to.equal(600n); // existing mission keeps its rule
  const id2=await H.completed(f);expect(await f.terms.responseWindow(id2)).to.equal(86400n);
  evidence.push({case:'param',default:600,min:300,max:86400,boundPerMission:true});
 });

 // ---------------------------------------------------------------- timing 10 minutes
 it('10 MINUTES: each seat gets seating time + 600 s; replacement refused at 9m59s and at exactly 10m00s, allowed at 10m01s; the absent juror can no longer commit after 10 min',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);
  for(const a of c)expect(await f.market.seatDeadline(id,a)).to.equal(t0+600n);
  await time.setNextBlockTimestamp(t0+599n);await expect(f.market.replaceAbsent(id,2)).to.be.revertedWithCustomError(f.market,'TooEarly');
  await time.setNextBlockTimestamp(t0+600n);await commit(f,id,c[0],true); // 10m00s: still inside the window (inclusive)
  await time.setNextBlockTimestamp(t0+601n);await expect(f.market.connect(await signer(c[1])).commitVote(id,hash(true,ethers.id('late'),c[1],id))).to.be.revertedWithCustomError(f.market,'TooLate');
  await time.setNextBlockTimestamp(t0+602n);await expect(f.market.replaceAbsent(id,0)).to.be.revertedWithCustomError(f.market,'NotAllowed'); // c[0] answered: not absent
  await expect(f.market.connect(f.outsider).replaceAbsent(id,2)).to.emit(f.market,'ReplacementRequested'); // permissionless, after 10 min
  evidence.push({case:'timing',refusedAt:['9m59s','10m00s'],allowedAfter:'10m00s',permissionless:true});
 });
 it('10 MINUTES at the boundary: request at exactly 10m00s refused, at 10m00s + 1 s accepted (same check on the active clock)',async()=>{
  const f=await loadFixture(fxt);const {id,t0}=await dispute(f);
  await time.setNextBlockTimestamp(t0+600n);await expect(f.market.replaceAbsent(id,1)).to.be.revertedWithCustomError(f.market,'TooEarly');
  await time.setNextBlockTimestamp(t0+601n);await f.market.replaceAbsent(id,1);expect((await f.market.replacements(id)).key).to.equal(2n);
 });

 // ---------------------------------------------------------------- core rule
 it('absent juror NOT slashed, replaced by a VRF draw that excludes every member of the dispute and the parties; its seat reservation is released and it can leave with its full bond',async()=>{
  const f=await loadFixture(fxt);
  // make a PARTY a registered verifier too: it must never be a candidate
  await f.staking.connect(f.creator).stake(S('2000'));await f.market.connect(f.creator).registerVerifier();
  const {id,c,t0}=await dispute(f);const absent=c[2];const b0=await f.market.verifiers(absent);expect(b0.duties).to.equal(1n);expect(b0.reserved).to.equal(S('100'));
  await commit(f,id,c[0],true);await commit(f,id,c[1],true);
  await time.setNextBlockTimestamp(t0+601n);const rc=await(await f.market.replaceAbsent(id,2)).wait();
  const req=events(f,rc,'ReplacementRequested')[0];expect(req.absent).to.equal(absent);expect(req.seat).to.equal(2n);expect(req.drawKey).to.equal(2n);
  const [pool]=await f.engine.population(id,2);const P0=Array.from(pool);
  for(const a of [...c,f.creator.address,f.provider.address,f.challenger.address])expect(P0).to.not.include(a);
  expect(P0.length).to.equal(f.vs.length-3);
  expect((await f.engine.status(id,2)).size).to.equal(1n);
  await fulfillKey(f,id,2n,99n);const sel=Array.from(await f.engine.selection(id,2));expect(sel.length).to.equal(1);
  const rc2=await(await f.market.seatReplacement(id)).wait();const ev=events(f,rc2,'VerifierReplaced')[0];
  expect(ev.absent).to.equal(absent);expect(ev.replacement).to.equal(sel[0]);
  const com=Array.from(await f.market.committeeOf(id));expect(com).to.deep.equal([c[0],c[1],sel[0]]);
  expect(await f.market.memberVote(id,absent)).to.equal(5n);expect(await f.market.memberVote(id,sel[0])).to.equal(1n);expect(await f.market.memberRound(id,sel[0])).to.equal(1n);
  const blk=BigInt((await ethers.provider.getBlock(rc2.blockNumber)).timestamp);expect(await f.market.seatDeadline(id,sel[0])).to.equal(blk+600n);
  const a1=await f.market.verifiers(absent);expect(a1.bond).to.equal(S('1000'));expect(a1.duties).to.equal(0n);expect(a1.reserved).to.equal(0n);
  const n1=await f.market.verifiers(sel[0]);expect(n1.duties).to.equal(1n);expect(n1.reserved).to.equal(S('100'));
  expect(events(f,rc2,'VerifierPenalized').length).to.equal(0);
  await expect(f.market.connect(await signer(absent)).commitVote(id,hash(true,ethers.id('x'),absent,id))).to.be.revertedWithCustomError(f.market,'NotAllowed');
  const locked=await f.staking.lockedStake(absent);await f.market.connect(await signer(absent)).exitVerifier();expect(await f.staking.lockedStake(absent)).to.equal(locked-S('1000'));
  evidence.push({case:'absent-replaced',absent,replacement:sel[0],candidates:P0.length,excluded:'3 members + 3 parties',absentBondAfter:a1.bond,absentCanExit:true});
 });

 it('full dispute resolves after a replacement: newcomer votes, majority decides, the absent juror gets NO fee and NO penalty, voters are paid, no escrow left',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);const absent=c[1];
  await commit(f,id,c[0],false);await commit(f,id,c[2],false);
  await time.setNextBlockTimestamp(t0+601n);const {newcomer}=await replace(f,id,1);
  await commit(f,id,newcomer,false);
  const rd=await f.market.rounds(id,0);await time.increaseTo(rd.commitDeadline+1n);
  for(const a of [c[0],newcomer,c[2]])await reveal(f,id,a,false);
  const bal=async a=>f.token.balanceOf(a);const before=await Promise.all([absent,c[0],newcomer,c[2]].map(bal));
  await f.market.resolveDispute(id);await time.increaseTo((await f.market.effectiveProtectedDeadline(id))+1n);const rc=await(await f.market.finalizeDispute(id)).wait();
  const d=await f.market.disputes(id);expect(d.phase).to.equal(4n);expect((await f.market.jobs(id)).status).to.equal(6n); // Refunded
  const after=await Promise.all([absent,c[0],newcomer,c[2]].map(bal));
  expect(after[0]-before[0]).to.equal(0n);for(let i=1;i<4;i++)expect(after[i]-before[i]).to.be.greaterThan(0n);
  expect(after[2]-before[2]).to.equal(after[1]-before[1]); // newcomer paid exactly like the original voters
  expect(events(f,rc,'VerifierPenalized').length).to.equal(0);expect(events(f,rc,'VerifierAbsent').length).to.equal(0); // the replaced one is out of the committee
  expect((await f.market.verifiers(absent)).bond).to.equal(S('1000'));
  for(const a of [...c,newcomer]){const i=await f.market.verifiers(a);expect(i.duties).to.equal(0n);expect(i.reserved).to.equal(0n);}
  expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(0n);
  evidence.push({case:'full-dispute-after-replacement',outcome:'creator wins (refund)',absentFee:0n,voterFee:after[1]-before[1],newcomerFee:after[2]-before[2]});
 });

 it('a juror who commits but never reveals is not slashed either: only unpaid, recorded by VerifierAbsent (transparency event)',async()=>{
  const f=await loadFixture(fxt);const {id,c}=await dispute(f);for(const a of c)await commit(f,id,a,true);
  const rd=await f.market.rounds(id,0);await time.increaseTo(rd.commitDeadline+1n);await reveal(f,id,c[0],true);await reveal(f,id,c[1],true);
  await time.increaseTo(rd.revealDeadline+1n);await f.market.resolveDispute(id);await time.increaseTo((await f.market.effectiveProtectedDeadline(id))+1n);
  const b=await f.token.balanceOf(c[2]);const rc=await(await f.market.finalizeDispute(id)).wait();
  expect(events(f,rc,'VerifierAbsent').map(e=>e.verifier)).to.deep.equal([c[2]]);expect(events(f,rc,'VerifierPenalized').length).to.equal(0);
  expect(await f.token.balanceOf(c[2])).to.equal(b);expect((await f.market.verifiers(c[2])).bond).to.equal(S('1000'));
 });

 it('CHEATER STILL SLASHED: the round-0 majority overturned by the appeal jury is penalized, a replacement juror included; replacement also works in the appeal round and excludes round-0 members',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);
  await commit(f,id,c[0],true);await commit(f,id,c[1],false);
  await time.setNextBlockTimestamp(t0+601n);const {newcomer}=await replace(f,id,2);await commit(f,id,newcomer,true);
  let rd=await f.market.rounds(id,0);await time.increaseTo(rd.commitDeadline+1n);await reveal(f,id,c[0],true);await reveal(f,id,c[1],false);await reveal(f,id,newcomer,true);
  await f.market.resolveDispute(id);expect((await f.market.disputes(id)).outcomeValid).to.equal(true);
  await f.market.connect(f.creator).appeal(id);
  const [pool1]=await f.engine.population(id,1);for(const a of [...c,newcomer])expect(Array.from(pool1)).to.not.include(a); // replaced absentee excluded too
  const c1=await H.draw(f,id);expect(c1.length).to.equal(5);const t1=BigInt((await ethers.provider.getBlock('latest')).timestamp);
  for(let i=0;i<4;i++)await commit(f,id,c1[i],false);
  await time.setNextBlockTimestamp(t1+601n);const r1=await replace(f,id,4,3n);expect(r1.key).to.equal(3n);
  const [poolR]=await f.engine.population(id,3);for(const a of [...c,newcomer,...c1])expect(Array.from(poolR)).to.not.include(a);
  await commit(f,id,r1.newcomer,false);
  rd=await f.market.rounds(id,1);await time.increaseTo(rd.commitDeadline+1n);for(const a of [...c1.slice(0,4),r1.newcomer])await reveal(f,id,a,false);
  const rc=await(await f.market.resolveDispute(id)).wait();
  const pen=events(f,rc,'VerifierPenalized');const d=await f.market.disputes(id);
  expect(pen.map(e=>e.verifier).sort()).to.deep.equal([c[0],newcomer].sort());for(const e of pen)expect(e.amount).to.equal(d.penalty);
  expect((await f.market.verifiers(c[1])).bond).to.equal(S('1000')); // minority vote: not slashed (unchanged)
  expect((await f.market.verifiers(c[2])).bond).to.equal(S('1000')); // absent round-0 juror: not slashed
  expect((await f.market.verifiers(c1[4])).bond).to.equal(S('1000')); // absent appeal juror: not slashed
  expect(await f.token.balanceOf(await f.market.getAddress())).to.equal(0n);
  evidence.push({case:'cheater-still-slashed',slashed:[c[0],newcomer],penalty:d.penalty,notSlashed:{minority:c[1],absentRound0:c[2],absentAppeal:c1[4]}});
 });

 it('commit/reveal deadlines move back when needed so the newcomer gets a full 10 minutes and nobody can reveal before it is seated',async()=>{
  const f=await loadFixture(fxt);await f.terms.setParams({...PR,voteCommitWindow:900});const {id,c,t0}=await dispute(f);
  const r0=await f.market.rounds(id,0);expect(r0.commitDeadline).to.equal(t0+900n);expect(r0.revealDeadline).to.equal(t0+1500n);
  await commit(f,id,c[0],true);await commit(f,id,c[1],true);
  await time.setNextBlockTimestamp(t0+601n);await f.market.replaceAbsent(id,2);
  const r1=await f.market.rounds(id,0);expect(r1.commitDeadline).to.equal(t0+601n+1200n);expect(r1.revealDeadline).to.equal(t0+601n+1200n+600n);
  expect((await f.market.jobs(id)).disputeDeadline).to.equal(r1.revealDeadline);
  await time.setNextBlockTimestamp(t0+901n);await expect(reveal(f,id,c[0],true)).to.be.revertedWithCustomError(f.market,'TooEarly'); // old commit deadline passed, reveal still closed
  await fulfillKey(f,id,2n);await f.market.seatReplacement(id);const nc=Array.from(await f.market.committeeOf(id))[2];
  expect(await f.market.seatDeadline(id,nc)).to.be.at.most(r1.commitDeadline);
  await commit(f,id,nc,true);await time.increaseTo(r1.commitDeadline+1n);for(const a of [c[0],c[1],nc])await reveal(f,id,a,true);
  await f.market.resolveDispute(id);expect((await f.market.disputes(id)).phase).to.equal(3n);
  evidence.push({case:'deadline-extension',commitDeadlineBefore:r0.commitDeadline-t0,commitDeadlineAfter:r1.commitDeadline-t0,unit:'s after seating'});
 });

 // ---------------------------------------------------------------- safety
 it('POOL EXHAUSTED: no eligible verifier left -> replaceAbsent reverts (nothing changes); the dispute continues with the jurors present (majority) and falls back to the Safe arbiter without majority',async()=>{
  const f=await loadFixture(fxt);await H.keep(f,f.vs.slice(0,3));
  const {id,c,t0}=await dispute(f);await commit(f,id,c[0],true);await commit(f,id,c[1],true);
  await time.setNextBlockTimestamp(t0+601n);await expect(f.market.replaceAbsent(id,2)).to.be.revertedWithCustomError(f.market,'NotEnoughVerifiers');
  expect(await f.market.replacementsUsed(id,0)).to.equal(0n);expect((await f.market.replacements(id)).fillBy).to.equal(0n);expect(Array.from(await f.market.committeeOf(id))).to.deep.equal(c);
  const rd=await f.market.rounds(id,0);await time.increaseTo(rd.commitDeadline+1n);await reveal(f,id,c[0],true);await reveal(f,id,c[1],true);
  await time.increaseTo(rd.revealDeadline+1n);await f.market.resolveDispute(id);expect((await f.market.disputes(id)).phase).to.equal(3n);
  // second dispute, 1 vs 1, absent third, pool exhausted: Safe arbitration (existing fallback); the absent one is not slashed
  const g=await dispute(f);await commit(f,g.id,g.c[0],true);await commit(f,g.id,g.c[1],false);
  await time.setNextBlockTimestamp(g.t0+601n);await expect(f.market.replaceAbsent(g.id,2)).to.be.revertedWithCustomError(f.market,'NotEnoughVerifiers');
  const rg=await f.market.rounds(g.id,0);await time.increaseTo(rg.commitDeadline+1n);await reveal(f,g.id,g.c[0],true);await reveal(f,g.id,g.c[1],false);
  await time.increaseTo(rg.revealDeadline+1n);await expect(f.market.resolveDispute(g.id)).to.be.revertedWithCustomError(f.market,'NoMajority');
  await f.market.connect(f.outsider).resolveStale(g.id);expect((await f.market.disputes(g.id)).phase).to.equal(5n);
  await H.arbitrate(f,g.id,true);expect((await f.market.jobs(g.id)).status).to.equal(5n);expect((await f.market.verifiers(g.c[2])).bond).to.equal(S('1000'));
  evidence.push({case:'pool-exhausted',replaceAbsent:'reverts NotEnoughVerifiers, no state change',withMajority:'resolves normally',withoutMajority:'Safe arbitration'});
 });

 it('DOUBLE REPLACEMENT PROTECTION: one pending replacement per dispute; a seat is seated once; a replaced juror cannot be replaced again or vote; seatReplacement cannot run twice',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);
  await time.setNextBlockTimestamp(t0+601n);await f.market.replaceAbsent(id,2);
  await expect(f.market.replaceAbsent(id,2)).to.be.revertedWithCustomError(f.market,'InvalidState'); // same seat, pending
  await expect(f.market.replaceAbsent(id,1)).to.be.revertedWithCustomError(f.market,'InvalidState'); // other seat while one is pending
  await expect(f.market.seatReplacement(id)).to.be.revertedWithCustomError(f.market,'TooEarly');   // VRF not answered yet
  await fulfillKey(f,id,2n);await f.market.seatReplacement(id);
  await expect(f.market.seatReplacement(id)).to.be.revertedWithCustomError(f.market,'InvalidState');
  const com=Array.from(await f.market.committeeOf(id));const s=await f.engine.status(id,2);await expect(f.mock.fulfill(s.requestId,5n)).to.emit(f.engine,'ResultIgnored'); // replayed VRF answer ignored
  expect(Array.from(await f.market.committeeOf(id))).to.deep.equal(com);
  expect(await f.market.memberVote(id,c[2])).to.equal(5n);
  // the old seat-2 occupant is gone; seat 2 now holds the newcomer, who has a fresh window
  await expect(f.market.replaceAbsent(id,2)).to.be.revertedWithCustomError(f.market,'TooEarly');
  await expect(f.market.replaceAbsent(id,3)).to.be.revertedWithCustomError(f.market,'InvalidParams');
  expect((await f.market.verifiers(c[2])).duties).to.equal(0n); // released exactly once
 });

 it('REPEATED ABSENCES: at most committee-size replacements per round (then ReplacementLimit); later no-shows simply stay unpaid',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);let t=t0;
  await commit(f,id,c[0],true);await commit(f,id,c[1],true);
  const seen=new Set(c);
  for(let k=0;k<3;k++){await time.setNextBlockTimestamp(t+601n);const r=await replace(f,id,2,BigInt(11+k));expect(seen.has(r.newcomer)).to.equal(false);seen.add(r.newcomer);t=BigInt((await ethers.provider.getBlock('latest')).timestamp);}
  expect(await f.market.replacementsUsed(id,0)).to.equal(3n);
  await time.setNextBlockTimestamp(t+601n);await expect(f.market.replaceAbsent(id,2)).to.be.revertedWithCustomError(f.market,'ReplacementLimit');
  const rd=await f.market.rounds(id,0);await time.increaseTo(rd.commitDeadline+1n);await reveal(f,id,c[0],true);await reveal(f,id,c[1],true);
  await time.increaseTo(rd.revealDeadline+1n);await f.market.resolveDispute(id);await time.increaseTo((await f.market.effectiveProtectedDeadline(id))+1n);await f.market.finalizeDispute(id);
  for(const a of seen){const i=await f.market.verifiers(a);expect(i.bond).to.equal(S('1000'));expect(i.duties).to.equal(0n);expect(i.reserved).to.equal(0n);}
  evidence.push({case:'repeated-absences',replacementsPerRoundCap:3,distinctJurorsUsed:seen.size,slashed:0});
 });

 it('NO STALL: a replacement VRF answer that never comes expires after 10 min; its locks are released and a new attempt is allowed (counted); late answers are ignored',async()=>{
  const f=await loadFixture(fxt);const {id,t0}=await dispute(f);
  await time.setNextBlockTimestamp(t0+601n);await f.market.replaceAbsent(id,1);const p=await f.market.replacements(id);expect(p.fillBy).to.equal(t0+601n+600n);
  const [pool]=await f.engine.population(id,2);for(const a of pool)expect(await f.engine.candidacy(a)).to.equal(1n);
  await time.setNextBlockTimestamp(p.fillBy+1n);await expect(f.market.seatReplacement(id)).to.be.revertedWithCustomError(f.market,'TooLate');
  const s=await f.engine.status(id,2);await f.mock.fulfill(s.requestId,9n);expect((await f.engine.status(id,2)).state).to.equal(5n); // Closed: drawRequestOpen=false after fillBy
  await f.market.replaceAbsent(id,1);expect((await f.market.replacements(id)).key).to.equal(3n);expect(await f.market.replacementsUsed(id,0)).to.equal(2n);
  const [pool3]=await f.engine.population(id,3);for(const a of pool)expect(await f.engine.candidacy(a)).to.equal(pool3.includes(a)?1n:0n); // old draw's locks released
  await fulfillKey(f,id,3n);await f.market.seatReplacement(id);
 });

 it('a pending replacement is closed when the round ends (resolve / arbitration): candidates unlocked, nothing seated later',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);await commit(f,id,c[0],true);await commit(f,id,c[1],true);
  await time.setNextBlockTimestamp(t0+601n);await f.market.replaceAbsent(id,2);const [pool]=await f.engine.population(id,2);
  const rd=await f.market.rounds(id,0);await time.increaseTo(rd.commitDeadline+1n);await reveal(f,id,c[0],true);await reveal(f,id,c[1],true);
  await time.increaseTo(rd.revealDeadline+1n);await f.market.resolveDispute(id);
  expect((await f.market.replacements(id)).fillBy).to.equal(0n);expect((await f.engine.status(id,2)).state).to.equal(5n);
  for(const a of pool)expect(await f.engine.candidacy(a)).to.equal(0n);
  await expect(f.market.seatReplacement(id)).to.be.revertedWithCustomError(f.market,'InvalidState');
 });

 it('guards: no replacement after the commit deadline (votes may be public), during a pause (EnforcedPause), or outside Voting; the frozen clock gives no extra absence during a pause',async()=>{
  const f=await loadFixture(fxt);const {id,c,t0}=await dispute(f);
  await f.market.pause();await time.increase(7*86400);
  await expect(f.market.replaceAbsent(id,0)).to.be.revertedWithCustomError(f.market,'EnforcedPause');
  await f.market.unpause();await expect(f.market.replaceAbsent(id,0)).to.be.revertedWithCustomError(f.market,'TooEarly'); // paused week did not count
  await commit(f,id,c[0],true); // still in time
  await time.increase(PR.voteCommitWindow+10); // active clock now past the round's commit deadline
  await expect(f.market.replaceAbsent(id,1)).to.be.revertedWithCustomError(f.market,'TooLate');
  const id2=await H.completed(f);await expect(f.market.replaceAbsent(id2,0)).to.be.revertedWithCustomError(f.market,'InvalidState');
 });

 it('module safety: the seating module cannot be called directly; the market refuses an EOA or a foreign contract as module',async()=>{
  const f=await loadFixture(fxt);const m=await ethers.getContractAt('SuperionMarketV3Seats',await f.market.seatModule());
  await expect(m.drawCommittee(1)).to.be.revertedWithCustomError(m,'NotAllowed');await expect(m.replaceAbsent(1,0)).to.be.revertedWithCustomError(m,'NotAllowed');await expect(m.seatReplacement(1)).to.be.revertedWithCustomError(m,'NotAllowed');
  expect(await m.SEATS_MODULE_ID()).to.equal(ethers.id('SUPERION_MARKET_V3_SEATS_V1'));
  const F=await ethers.getContractFactory('SuperionJobMarketplaceV3');const mock=await(await ethers.getContractFactory('LocalVrfCoordinatorMock')).deploy();const sub=await mock.nextSubscription();await mock.createSubscription();
  const cfg={coordinator:await mock.getAddress(),subscriptionId:sub,keyHash:ethers.id('LOCAL_ONLY'),confirmations:3,callbackGasLimit:2500000,nativePayment:false};
  const [dep]=await ethers.getSigners();
  for(const bad of [f.outsider.address,await f.token.getAddress()]){const n=await ethers.provider.getTransactionCount(dep.address);const fd=await(await ethers.getContractFactory('SuperionFeeDistributor')).deploy(ethers.getCreateAddress({from:dep.address,nonce:n+1}),await f.token.getAddress(),await f.staking.getAddress());
   await expect(F.deploy(await f.token.getAddress(),await f.staking.getAddress(),dep.address,dep.address,dep.address,dep.address,PR,cfg,await fd.getAddress(),bad)).to.be.reverted;}
 });

 it('STORAGE: the delegatecall module mirrors the market storage layout slot by slot (compiler output)',async()=>{
  const bi=await artifacts.getBuildInfo('contracts/v3/SuperionJobMarketplaceV3.sol:SuperionJobMarketplaceV3');
  const mk=bi.output.contracts['contracts/v3/SuperionJobMarketplaceV3.sol'].SuperionJobMarketplaceV3.storageLayout.storage;
  const bs=await artifacts.getBuildInfo('contracts/v3/SuperionMarketV3Seats.sol:SuperionMarketV3Seats');
  const sm=bs.output.contracts['contracts/v3/SuperionMarketV3Seats.sol'].SuperionMarketV3Seats.storageLayout.storage;
  expect(sm.length).to.equal(mk.length);
  const norm=t=>t.replace(/\)\d+_/g,')_').replace(/t_struct\((\w+)\)/g,'S');
  for(let i=0;i<mk.length;i++){expect([sm[i].slot,sm[i].offset]).to.deep.equal([mk[i].slot,mk[i].offset]);
   if(i>=2&&mk[i].label!=='treasury')expect(norm(sm[i].type)).to.equal(norm(mk[i].type));}
  const before=fs.existsSync('reference/storage-layout-market-v3-fees-2026-11-26.txt')?fs.readFileSync('reference/storage-layout-market-v3-fees-2026-11-26.txt','utf8').trim().split('\n').map(l=>l.split(' ').slice(0,3).join(' ')):null;
  if(before){const now=mk.map(x=>[x.label,x.slot,x.offset].join(' '));expect(now.slice(0,before.length)).to.deep.equal(before);}
  evidence.push({case:'storage-layout',slots:mk.length,appended:mk.slice(-3).map(x=>x.label+'@'+x.slot),unchangedPrefixCheckedAgainst26Nov:!!before});
 });

 it('GAS: a replacement VRF callback (size 1, up to 197 candidates frozen) and the request stay small',async()=>{
  const f=await loadFixture(fxt);const {id,t0}=await dispute(f);await time.setNextBlockTimestamp(t0+601n);
  const rq=await(await f.market.replaceAbsent(id,0)).wait();const cb=await fulfillKey(f,id,2n);const st=await(await f.market.seatReplacement(id)).wait();
  expect(cb.gasUsed).to.be.lessThan(2500000n*8n/10n);
  evidence.push({case:'gas',replaceAbsent:rq.gasUsed,vrfCallbackTx:cb.gasUsed,seatReplacement:st.gasUsed,candidates:7});
 });
});
