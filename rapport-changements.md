# Superion V3 : nouveaux frais (décisions du 26 novembre 2026)

Rapport de travail, 26 novembre 2026. Copie locale : `/workspace/superion-v3-fees-local`. Les sources V3 d'origine et l'instantané d'audit n'ont pas été modifiés. Rien n'a été fait sur le mainnet ni sur le Safe mainnet. Le site n'a pas été modifié. Aucune clé n'a été affichée.

## 1. En bref

- Les six décisions sont codées, testées en local et déployées sur **Base Sepolia (testnet)** sous forme de **nouveaux** contrats.
- Tests : **382 réussis, 0 échec** (351 tests existants, dont 6 ajustés au nouveau partage, et 31 nouveaux tests).
- Analyse statique (Slither) : **1 seul résultat « High »**, déjà présent dans la V3 d'origine. C'est une fausse alerte vérifiée (voir section 5).
- Test réel sur Base Sepolia : une mission sans contestation et une mission avec contestation (tirage Chainlink VRF réel, jury de 3). Tous les contrôles sont bons.
- Ce code **n'est pas audité**. Il faut un audit externe avant tout mainnet.

## 2. Ce qui a changé

| Décision | Ce que fait le code |
|---|---|
| 1. Frais 10 % | feeBps = 1000 (plafond MAX_FEE_BPS = 1000). Partage des frais : 50 % entreprise, 25 % vérificateurs, 20 % stakers, 5 % brûlés, soit 5 / 2,5 / 2 / 0,5 % de la mission. Réglable par la gouvernance avec des bornes ; la part stakers est le reste, donc la somme fait toujours 100 %. Les parts sont figées pour chaque mission à sa création. |
| 2. Vérificateurs actifs | Un vérificateur « s'enregistre » (checkIn) une fois par période (7 jours par défaut). Son poids = sa caution. S'il ne répond pas à un tirage, ou s'il quitte le registre, son poids de la période passe à 0 et il est suspendu 4 périodes. Aucune boucle sans limite : chacun réclame sa part lui-même. |
| 3. Missions en USDC | Parts vérificateurs et stakers payées en USDC, à réclamer (claim). Seule la part brûlée (0,5 %) va dans une réserve, puis est échangée en SUPER et brûlée par un « keeper » via un routeur, avec prix plancher fixé par la gouvernance, minimum, délai et autorisation exacte. Missions en SUPER : parts en SUPER, part brûlée détruite tout de suite. |
| 4. Caution de contestation en USDC | Nouvelle fonction optionnelle challengeJobInPaymentToken. Le client peut déposer sa caution en USDC, au taux de la mission figé. La caution des vérificateurs reste en SUPER. Le chemin SUPER fonctionne comme avant. Remboursements et récompenses cohérents dans les deux monnaies. |
| 5. Caution prestataire 20 % | providerStakeBps = 2000 dans la configuration locale, avec un test. |
| 6. Client gagnant | Remboursement complet, sans frais de 10 %. Vérifié par des tests (SUPER et USDC). |

Fichiers principaux :

- `contracts/fees/SuperionFeeDistributor.sol` (nouveau) : reçoit les frais et les partage.
- `contracts/v3/SuperionJobMarketplaceV3.sol` (modifié) : envoie les frais au module, caution en USDC, signale les vérificateurs inactifs. Taille 24 546 octets, sous la limite de 24 576.
- `contracts/terms/MissionTerms.sol` (modifié) : nouvelle part vérificateurs, bornée à 50 %.
- `scripts/v3/config.cjs` : nouvelle configuration MARKETPLACE_V3_PARAMS_FEES_2026_11_26.
- Différences complètes : `changements-vs-v3-original.diff`.

## 3. Tests

| Série | Résultat |
|---|---|
| Suite complète (`npx hardhat test`) | 382 réussis, 0 échec (environ 1 min) |
| Tests existants | 351 réussis ; 6 ajustés car le partage des frais change volontairement (marqués « FEES-2026-11-26 adapted ») |
| Nouveaux tests | 31 réussis : paramètres et bornes, partage SUPER et USDC, arrondis, vérificateurs actifs et suspendus, stakers en USDC, rachat et brûlage (glissement, remplissage partiel, réentrance), caution USDC (perdue, gagnée, appel), client gagnant, réentrance par jeton piégé |
| Tests aléatoires (fuzz) | 400 partages aléatoires, puis 3 séries de 40 actions au hasard. À chaque étape : solde du module = ce qu'il doit, somme des réclamations ≤ pool, marché vide à la fin |

Journaux : `test-results-full.log`, `logs/fees-2026-11-26-evidence.json`.

## 4. Revue de sécurité (ligne par ligne)

| Point | Constat |
|---|---|
| Contrôle d'accès | distribute, addBurnReserve et onVerifierInactive : seulement le marché. Réglages : seulement l'admin du marché (Timelock). Rachat : keeper ou admin. Le lien marché et module est immuable dans les deux sens. |
| Réentrance | nonReentrant sur toutes les fonctions qui paient. État mis à jour avant les transferts. Sortie d'un vérificateur : appel au module déplacé après les changements d'état. Test avec un jeton piégé. |
| Arrondis | Toujours arrondi vers le bas pour les paiements ; la poussière reste dans le pool puis est reportée. Caution USDC arrondie vers le haut (au plus 1 unité). |
| Débordement | Solidity 0.8 vérifie tout. Pire produit (montant × prix plancher) très loin de la limite. |
| Boucles | Aucune boucle sans limite. Les périodes avancent d'un pas à la fois. |
| Transfert qui échoue | Si la trésorerie refuse un paiement (liste noire USDC), le montant est crédité et retiré plus tard. Une mission n'est jamais bloquée. |
| Rachat et sandwich | Prix plancher de la gouvernance, minimum, délai, autorisation exacte remise à 0. Le montant reçu est mesuré par le solde. |
| Décimales | USDC 6, SUPER 18 : conversion par le taux figé de la mission. |
| Stockage | Contrats non évolutifs : pas de risque de disposition de stockage. |
| Événements | Un événement pour chaque mouvement d'argent et chaque réglage. |

## 5. Analyse statique (Slither 0.11.6)

| Gravité | V3 d'origine | Nouvelle version |
|---|---|---|
| High | 1 | 1 (le même) |
| Medium | 27 | 35 |
| Low | 37 | 48 |
| Info | 10 | 17 |

- Le seul « High » (`_committees` jamais initialisé) existe déjà dans la V3 d'origine. C'est une fausse alerte : le tableau est rempli par une référence de stockage (ligne 503). Le test réel a bien tiré un jury de 3.
- Deux « High » de réentrance sur le rachat ont été corrigés en réécrivant la fonction.
- Les nouveaux « Medium » ont été lus un par un : égalités strictes avec 0, variables locales à 0 voulues, valeurs de retour ignorées volontairement, appels au module de confiance. Aucun vrai problème trouvé.

## 6. Déploiement Base Sepolia (testnet)

Conditions remplies : 0 échec, pas de « High » réel, essai complet sur une copie locale du testnet. Nouveaux contrats seulement ; l'ancien déploiement utilisé par le site n'est pas touché. Le déployeur n'a plus aucun rôle. Le Timelock 48 h est contrôlé par le Safe testnet 2 sur 3.

| Contrat | Adresse | Bloc |
|---|---|---|
| StakingV3 | 0x81184cF6728Dc30a49806bb0910cd3570B739842 | 63665543 |
| SuperionFeeDistributor | 0x769d47C5428DDC50B3B06FD51715A8080D204168 | 63665545 |
| Timelock 48 h | 0x0b853CA97C741688e589344a95156711075c633E | 63665551 |
| Marché V3 (frais) | 0x5008803935b71E78F1b1dE154F4D5c85009995Ff | 63665553 |
| Moteur de tirage VRF | 0xc22A55903D7BC458714e0c2ebD79ba291A45A267 | 63665553 |
| MissionTerms | 0xB35866bc98FCBE342dC47b6382950E90B1EB2211 | 63665553 |

| Transaction | Hash | Bloc |
|---|---|---|
| Déploiement du module de frais | 0xa12f652fc34e36003ccc29f7e475a0ed716fb98e8f23715898d7c0ae3dc1d39b | 63665545 |
| Déploiement du marché | 0x87167417ffd1309ad7fc3ee34f819ada84535b5e5306c05241e9d0582aa38b0c | 63665553 |
| Mission A (sans contestation) : clôture | 0x7857443c23aef8f3017dfb1a07abac4273bf755db2b45b58ec33118d46aba17d | 63666601 |
| Mission B : contestation et demande VRF | 0x7e73bcf808c842b9998bd4458b09eeb966256a60d64df05084602258d2a0a732 | 63666621 |
| Recharge de l'abonnement VRF | 0x4b891e32bb9c4f85f6bbd8b2ac7b05150d747cab710cda6a04e2d39638c759f3 | 63669479 |
| Mission B : tirage du jury | 0xd5c015d385bd6751b03c4b3432a3dc289d496375d7e6124d83b09dd4e483e3d7 | 63669531 |
| Mission B : décision | 0xaf194fc66f46484494a77f6a91f65134248c7b902be2c2c367e7ec52d98f216c | 63670311 |
| Mission B : clôture | 0x002447f12cd89b8b1b72de8cc9c2c8c2b139d3e20fd4d15d8b56a222acdc779f | 63670957 |

Relecture sur la chaîne : frais 1000, entreprise 5000, vérificateurs 2500, brûlage 500, caution prestataire 2000, période 7 jours, fenêtre 12 périodes, suspension 4 périodes. Routeur et keeper vides (rachat désactivé tant que la gouvernance ne les règle pas).

Résultats des deux missions de 100 SUPER : prestataire 90, entreprise 5, vérificateurs 2,5 (en réserve), stakers 2, brûlés 0,5. Le solde du module est égal à ce qu'il doit (5 SUPER pour les vérificateurs).

Remarques honnêtes :

- Le premier versement VRF (0,003 ETH, comme pour le déploiement USDC) était trop faible : le tirage restait en attente. Après une recharge à 0,1 ETH, le tirage est arrivé. Le déploiement USDC du 21 novembre a reçu le même montant de 0,003 ETH : à vérifier.
- La mission en USDC n'a pas été jouée sur le vrai testnet : il faut d'abord autoriser l'USDC via le Safe 2 sur 3 et attendre 48 h. Elle a été jouée avec succès sur une copie locale du testnet.
- Coût : environ 0,107 ETH de test, dont 0,1 ETH reste dans l'abonnement VRF (transfert vers le Safe testnet demandé ; le Safe doit l'accepter).

## 7. Questions ouvertes pour Mensur

1. Stakers en USDC : la part suit la délégation des votes. Une personne qui a délégué à quelqu'un d'autre ne touche rien ; le délégué touche. Est-ce voulu ?
2. Un vérificateur qui s'enregistre tard dans la période touche une part complète. Faut-il une part au prorata du temps ?
3. Si un vérificateur perd une partie de sa caution dans la période, son poids n'est pas réduit. À garder ?
4. Il faut rester inscrit pour réclamer. Un vérificateur qui part sans réclamer perd sa part. À garder ?
5. Quand le client contestataire gagne avec une caution en USDC, les frais de vote lui sont remboursés en SUPER. À garder ou passer en USDC ?
6. Le vrai routeur d'échange (DEX) n'existe pas encore : seul un faux routeur de test existe. Quel DEX choisir ?
7. Qui sera le keeper, et qui met à jour le prix plancher ?

## 8. À faire vérifier par l'audit

- Tout le module de frais et les changements du marché (non audités).
- Le routeur d'échange réel et le risque de prix plancher périmé.
- Le cas d'un USDC qui prendrait des frais sur les transferts (risque d'insolvabilité).
- Tout SUPER envoyé au module par erreur est brûlé au prochain rachat.
- Les getters BLOCKHASH_WINDOW et MIN_BOND_FLOOR ont été retirés (place limitée). Le site les lit seulement pour l'ancien déploiement.
- Les anciennes missions gardent leurs parts figées.
- Une période peut durer plus longtemps si personne n'agit.

## 9. Fichiers

- Dossier : `/workspace/superion-v3-fees-local`
- Différences : `changements-vs-v3-original.diff`
- Tests : `test-results-full.log`, `test/fees-2026-11-26.test.js`
- Slither : `slither-new.txt`, `slither-new.json`
- Déploiement : `deployments/v3-fees.baseSepolia.json`, `deploy-sepolia.log`, `smoke-resumeB.log`
- Essai local du testnet : `deployments/v3-fees.baseSepolia.DRYRUN.json`
- Suivi : `PROGRESS.md`
