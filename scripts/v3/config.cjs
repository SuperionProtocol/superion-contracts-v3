// Paramètres V3 — PROPOSITIONS. Testnet = fenêtres courtes pour tester ; mainnet = jours.
const { S, DAY } = require("../v2/config.cjs");

const MARKETPLACE_V3_PARAMS_TESTNET = {
  // Partage approuvé (nouvelles missions) : 5 % de frais = 2,5 % trésorerie + 1,5 % stakers + 1 % brûlé.
  // Ex. mission 1 000 SUPER : frais 50 = trésorerie 25 + stakers 15 + brûlé 10.
  feeBps: 500,
  burnShareBps: 2000,          // 20 % des frais brûlés
  treasuryShareBps: 5000,      // 50 % des frais à la trésorerie (= plafond dur 50 %) ; le reste (30 %) aux stakers
  challengePeriod: 180,
  voteCommitWindow: 150,
  voteRevealWindow: 150,
  appealWindow: 120,
  arbitrationWindow: 3600,
  committeeSize: 3,
  appealCommitteeSize: 5,
  providerStakeBps: 10000,
  slashVerifierBps: 1000,
  slashChallengerBps: 1000,
  bondBps: 1000,               // caution = 10 % de la valeur
  penaltyBps: 500,             // pénalité non-révélation = 5 % de la valeur
  voteFeeBps: 300,             // forfait par vote = 3 % de la valeur
  appealBondMultBps: 20000,    // appel = 2x la caution
  maxJobStakeBps: 5000,        // job <= 50 % du stake total des vérificateurs
  minVerifierStake: S(1000),
  minBond: S(25),
  maxBond: S(100000),
  minPenalty: S(100),
  maxPenalty: S(1000),
  minVoteFee: S(10),
  maxVoteFee: S(5000),
  verifierShareBps: 0,         // FEES-2026-11-26 : nouveau champ (part des vérificateurs actifs) ; 0 = ancien partage inchangé
  // VERIFICATEUR-ABSENT-2026-11-29 (Mensur, 29 nov 14:40) : 2 heures pour engager son vote, sinon remplacement
  // (bornes 5 min .. 1 jour). Pour des essais rapides sur testnet on peut mettre 600 (10 min).
  // IMPORTANT : un remplacement n'est possible qu'avant la fin de la fenêtre d'engagement du tour
  // (voteCommitWindow). Il faut donc voteCommitWindow > responseWindow ; recommandé : >= 2 x responseWindow
  // (ex. 4 h pour 2 h, 1 h pour 10 min). Avec 150 s ci-dessus, le remplacement ne se déclenche jamais.
  responseWindow: 7200,
  noRevealPenaltyBps: 1000,    // PENALITE-NON-REVELATION-2026-11-29 : engagé mais pas révélé = 10 % de la pénalité de la mission (max 25 %)
};

// Mainnet : fenêtres réalistes (jours) ; arbitrationWindow (14 j) > chemin Governor+Timelock (~8 j).
const MARKETPLACE_V3_PARAMS_MAINNET_PROPOSAL = {
  ...MARKETPLACE_V3_PARAMS_TESTNET,
  // Proposition mainnet NON modifiée par cette étape : anciennes valeurs épinglées explicitement (question ouverte).
  feeBps: 250,
  burnShareBps: 4000,
  treasuryShareBps: 0,          // fixé après les pilotes (gouvernance, plafond 50 % des frais)
  // Montants réglés par la simulation V3 (mechanism/sim/dispute_sim_v3.py, section RECOMMENDED)
  bondBps: 2000,
  penaltyBps: 5000,
  slashVerifierBps: 3000,
  challengePeriod: 3 * DAY,
  voteCommitWindow: 3 * DAY,
  voteRevealWindow: 2 * DAY,
  appealWindow: 3 * DAY,
  arbitrationWindow: 14 * DAY,
  committeeSize: 5,
  appealCommitteeSize: 9,
  minVerifierStake: S(10000),
  minBond: S(250),
  maxBond: S(1000000),
  minPenalty: S(1000),
  maxPenalty: S(10000),
  minVoteFee: S(50),
  maxVoteFee: S(10000),
};

// Décisions de Mensur du 26 novembre 2026 (COPIE LOCALE, testnet seulement) :
// frais 10 % = 5 % entreprise + 2,5 % vérificateurs actifs + 2 % stakers (reste) + 0,5 % brûlé ; caution prestataire 20 %.
// Ex. mission 1 000 : frais 100 = entreprise 50 + vérificateurs 25 + stakers 20 + brûlé 5 ; prestataire 900.
const MARKETPLACE_V3_PARAMS_FEES_2026_11_26 = {
  ...MARKETPLACE_V3_PARAMS_TESTNET,
  feeBps: 1000,                // 10 % (= plafond MAX_FEE_BPS)
  treasuryShareBps: 5000,      // 50 % des frais = 5 % de la mission (plafond dur 50 %)
  verifierShareBps: 2500,      // 25 % des frais = 2,5 % de la mission
  burnShareBps: 500,           // 5 % des frais = 0,5 % de la mission
  // stakers = reste = 20 % des frais = 2 % de la mission
  providerStakeBps: 2000,      // caution du prestataire 20 % (paramètre de gouvernance, pas de code)
};

// PILE COMPLETE 2026-11-29 (testnet seulement) : partage frais 26 nov + vérificateur absent + staking corrigé.
// Pour que le remplacement se déclenche vraiment sur testnet : responseWindow 10 min, voteCommitWindow 20 min (2x).
// Valeur décidée par Mensur pour la vraie vie : 2 h (avec voteCommitWindow >= 4 h), réglable plus tard par le Timelock.
const MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29 = {
  ...MARKETPLACE_V3_PARAMS_FEES_2026_11_26,
  responseWindow: 600,
  voteCommitWindow: 1200,
};

const PARAM_ORDER = Object.keys(MARKETPLACE_V3_PARAMS_TESTNET);
module.exports = { MARKETPLACE_V3_PARAMS_TESTNET, MARKETPLACE_V3_PARAMS_MAINNET_PROPOSAL, MARKETPLACE_V3_PARAMS_FEES_2026_11_26, MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29, PARAM_ORDER };
