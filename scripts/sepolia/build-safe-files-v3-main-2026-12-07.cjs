// Prepare les fichiers Safe Transaction Builder (AUCUNE signature, aucune transaction). Safe de TEST seulement.
const fs = require("fs"), path = require("path"); const { ethers } = require("ethers");
const D = JSON.parse(fs.readFileSync(path.join(__dirname, "../../deployments/v3-main-9dd5c20-2026-12-07.baseSepolia.json")));
const SAFE = "0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6", MAIN = "0xB633ae886bbb0939E0cB7130be0D367CED9f87D4";
if (D.contracts.testnetSafe !== SAFE || SAFE.toLowerCase() === MAIN.toLowerCase() || D.chainId !== 84532) throw new Error("refus");
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e", TL = D.contracts.governanceTimelock, M = D.contracts.marketplaceV3, COORD = D.vrf.coordinator, sub = D.vrf.subscriptionId;
const data = new ethers.Interface(["function setPaymentToken(address,bool,uint256,uint256)"]).encodeFunctionData("setPaymentToken", [USDC, true, 3000n * 10n ** 6n, 10n ** 12n]);
const salt = ethers.id("superion-v3-main-9dd5c20-2026-12-07-usdc-whitelist"), pred = ethers.ZeroHash, delay = "172800";
const opId = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256", "bytes", "bytes32", "bytes32"], [M, 0, data, pred, salt]));
const I = (n, t) => ({ internalType: t, name: n, type: t });
const meta = (name, desc) => ({ name, description: "Safe de TEST uniquement : " + SAFE + " sur Base Sepolia (chainId 84532). NE PAS utiliser le Safe principal " + MAIN + ". " + desc, txBuilderVersion: "1.16.5", createdFromSafeAddress: SAFE });
const file = (m, tx) => ({ version: "1.0", chainId: "84532", createdAt: Date.now(), meta: m, transactions: [tx] });
const dir = path.join(__dirname, "../../deployments/safe-v3-main-2026-12-07"); fs.mkdirSync(dir, { recursive: true });
const w = (n, o) => fs.writeFileSync(path.join(dir, n), JSON.stringify(o, null, 2) + "\n");
const ENG = D.contracts.drawEngine;
w("1_safe_vrf_addconsumer_v3main.json", file(meta("Superion V3 main 9dd5c20 (7 dec) : ajouter le nouveau moteur de tirage comme consommateur VRF", "Appel DIRECT au coordinateur Chainlink VRF 2.5 " + COORD + " (pas via le Timelock) : addConsumer(abonnement existant, nouveau moteur " + ENG + "). Une seule transaction (CALL). Effet immediat."),
  { to: COORD, value: "0", data: new ethers.Interface(["function addConsumer(uint256,address)"]).encodeFunctionData("addConsumer", [sub, ENG]), contractMethod: { name: "addConsumer", payable: false, inputs: [I("subId", "uint256"), I("consumer", "address")] }, contractInputsValues: { subId: sub, consumer: ENG } }));
w("2_safe_schedule_usdc_v3main.json", file(meta("Superion V3 main 9dd5c20 (7 dec) : planifier l'activation USDC (48 h)", "Planifie setPaymentToken(USDC Circle " + USDC + ", autorise, max 3000 USDC, 1 USDC = 1 SUPER) sur le marche " + M + " via son Timelock 48 h " + TL + ". Une seule transaction (CALL, pas de MultiSend)."),
  { to: TL, value: "0", data: null, contractMethod: { name: "schedule", payable: false, inputs: [I("target", "address"), I("value", "uint256"), I("data", "bytes"), I("predecessor", "bytes32"), I("salt", "bytes32"), I("delay", "uint256")] }, contractInputsValues: { target: M, value: "0", data, predecessor: pred, salt, delay } }));
w("3_safe_execute_usdc_v3main_APRES_48H.json", file(meta("Superion V3 main 9dd5c20 (7 dec) : executer l'activation USDC (APRES 48 h)", "A importer SEULEMENT 48 heures apres l'execution du fichier 2. Memes target, data, predecessor, salt."),
  { to: TL, value: "0", data: null, contractMethod: { name: "execute", payable: true, inputs: [I("target", "address"), I("value", "uint256"), I("data", "bytes"), I("predecessor", "bytes32"), I("salt", "bytes32")] }, contractInputsValues: { target: M, value: "0", data, predecessor: pred, salt } }));
fs.writeFileSync(path.join(dir, "calldata-record.json"), JSON.stringify({ safe: SAFE, timelock: TL, market: M, coordinator: COORD, subscriptionId: sub, drawEngine: ENG, setPaymentTokenData: data, salt, predecessor: pred, delay, operationId: opId }, null, 2) + "\n");
console.log(JSON.stringify({ TL, M, sub, opId }));
