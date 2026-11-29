# Activer l'USDC sur le nouveau marché V3-fees (Base Sepolia)

Date de préparation : jeudi 26 novembre 2026, 12:17 (heure de Zurich, CET / UTC+1)

Rien n'a encore été signé ni envoyé sur la blockchain. Ce guide est pour Mensur.

## Important

- Uniquement le réseau de test **Base Sepolia** (`chainId 84532`). Ce n'est pas le réseau principal.
- Le Safe à utiliser est uniquement le **Safe de test** : `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`.
- **Ne jamais ouvrir ni signer** avec le Safe principal `0xB633ae886bbb0939E0cB7130be0D367CED9f87D4`.
- N'importe pas deux opérations dans le même lot du Transaction Builder. La garde du Safe de test refuse le DELEGATECALL, donc un lot MultiSend serait rejeté. Il faut **deux transactions séparées**.

Lien direct du Safe de test :
https://app.safe.global/home?safe=basesep:0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6

Contrôle avant toute signature : le réseau affiché est bien **Base Sepolia**, le Safe est bien `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`, et il indique **2 sur 3** signatures.

Les 3 propriétaires, lus sur la blockchain le 26 novembre 2026 à 12:11 (heure de Zurich), sont :
- `0x4EF06c58694A4DDaa6d1aa3F8F2F18856070993b` (0 ETH de test)
- `0xCbbe3094345D4aB47dD6e23bcD893927566B6938` (0 ETH de test)
- `0xE60322A5543C2bAD26115053B586d9679F4A939f` (environ 0,149 ETH de test)

Seul `0xE603…939f` a de l'ETH de test pour cliquer sur **Execute**. Les signatures (Sign) peuvent venir de n'importe quels 2 propriétaires sur 3.

Nonce Safe actuel : **3**.

## Fichier 1 (à faire en premier) : planifier l'USDC

Fichier à importer :
`/workspace/superion-v3-fees-local/deployments/safe-usdc-whitelist/safe_batch_schedule_usdc_v3fees.json`

Dans l'application Safe : New transaction > Transaction Builder > importer le fichier.

Si un seul de ces points ne correspond pas, **ne signe pas** :

- Réseau : **Base Sepolia**
- Safe : `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`
- Destination (`to`) : `0x0b853CA97C741688e589344a95156711075c633E` (Timelock du **nouveau** marché V3-fees, pas l'ancien `0x2Ea0…`)
- Montant d'ETH envoyé : **0**
- Fonction : **schedule**
- `target` : `0x5008803935b71E78F1b1dE154F4D5c85009995Ff` (nouveau marché)
- `value` : `0`
- `predecessor` : `0x0000000000000000000000000000000000000000000000000000000000000000`
- `salt` : `0x83279793a471011e27169080f08f749468d96d4cf257550b9d06527feac2690a`
- `delay` : `172800` (48 heures)
- Le champ `data` commence par `0xe2795f51` et contient l'adresse USDC officielle de Circle `036CbD53842c5426634e7929541eC2318f3dCF7e`

Cela autorisera l'USDC avec un plafond de 3 000 USDC et le taux 1 USDC = 1 SUPER.

Ensuite : propriétaire 1 signe, propriétaire 2 signe, puis **Execute** (avec le portefeuille `0xE603…939f`, qui a l'ETH de test).

Dès que l'exécution a réussi, note l'heure exacte (heure de Zurich). L'étape `execute` ne sera possible que **48 heures après cet instant**. Exemple : si le `schedule` est exécuté le jeudi 26 novembre 2026 à 13:00 (heure de Zurich), l'`execute` sera possible à partir du samedi 28 novembre 2026 à 13:00 (heure de Zurich).

Identifiant de l'opération (déjà calculé, à vérifier après le schedule) :
`0x76e116a6fc0f7688d7fcee1bdc4056f4d3c446796e8fbb34ccc8038e7fcac736`

Après le schedule, sur le Timelock https://sepolia.basescan.org/address/0x0b853CA97C741688e589344a95156711075c633E#readContract :
- `isOperationPending` avec cet identifiant doit répondre **true**
- `isOperationDone` doit encore répondre **false**

## Fichier 2 (séparé, peut être fait juste après) : accepter l'abonnement VRF

Ce n'est pas nécessaire pour planifier l'USDC, mais le transfert de propriété est déjà demandé et encore valable (prouvé sur une copie locale du réseau). Il faut un appel **direct** au coordinateur, pas via le Timelock.

Fichier :
`/workspace/superion-v3-fees-local/deployments/safe-usdc-whitelist/safe_batch_vrf_accept_v3fees.json`

À importer **à part**, après avoir créé (ou exécuté) la transaction du fichier 1, pour qu'elle prenne le nonce suivant (4).

Contrôle à l'écran :

- Destination (`to`) : `0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`
- Fonction : **acceptSubscriptionOwnerTransfer**
- `subId` : `3790719523823304257939090255427224475723300577660448320862863492428949830909`
- Montant d'ETH envoyé : **0**

Même règle : 2 signatures, puis Execute avec `0xE603…939f`. Cette opération prend effet tout de suite (pas d'attente de 48 heures).

## Fichier 3 (seulement après 48 heures) : activer réellement l'USDC

N'ouvre pas ce fichier avant la fin des 48 heures. S'il est lancé trop tôt, la transaction échouera (c'est normal).

Fichier :
`/workspace/superion-v3-fees-local/deployments/safe-usdc-whitelist/safe_batch_execute_usdc_v3fees.json`

Contrôle à l'écran :

- Destination (`to`) : `0x0b853CA97C741688e589344a95156711075c633E`
- Fonction : **execute**
- `target`, `value`, `predecessor`, `salt` et `data` : **exactement les mêmes** que pour le schedule
- Montant d'ETH envoyé : **0**

Après succès, sur le marché https://sepolia.basescan.org/address/0x5008803935b71E78F1b1dE154F4D5c85009995Ff#readContract, appelle `paymentTokens` avec `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. Résultat attendu :

- `allowed` : **true**
- `maxBudget` : **3000000000** (3 000 USDC)
- `superPerUnit` : **1000000000000** (1 USDC = 1 SUPER)

Note : avec les cautions actuelles des vérificateurs, le plafond effectif lu par `maxJobBudgetForToken` était de 1 500 USDC sur la copie locale, donc inférieur au plafond du jeton (3 000). C'est normal.

Pour lancer ensuite un vrai petit job USDC sur le testnet, il faudra encore de l'USDC de test (faucet Circle, réseau Base Sepolia : https://faucet.circle.com).

## Ce qui a déjà été vérifié (sans rien envoyer sur le réseau réel)

- Sur Base Sepolia réel, au bloc 63848041 (26 novembre 2026, 12:11 heure de Zurich) : l'USDC n'est pas autorisé, seul le Timelock `0x0b853…633E` a le rôle d'admin du marché, le délai du Timelock est bien 48 heures, le déployeur n'a aucun rôle de proposition ni d'exécution.
- Sur une copie locale (fork) de Base Sepolia : le `schedule`, l'attente de 48 heures, l'`execute`, puis une mission USDC de 100 (sans litige) ont tous réussi. Les frais de 10 USDC se répartissent bien en 5 / 2,5 / 2 / 0,5. L'acceptation VRF depuis le Safe a aussi réussi sur cette copie.
- Aucune de ces transactions de copie n'existe sur le réseau réel. L'opération n'est **pas encore planifiée** on-chain.
