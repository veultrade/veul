/**
 * Checks for Veul Send's shared module (src/lib/send/core.ts). Node runs this TypeScript directly (type stripping).
 *
 *   node scripts/send-check.mts                         offline checks only
 *   ANVIL_URL=http://127.0.0.1:8546 node scripts/send-check.mts
 *                                                      plus the full flow on an anvil fork of Robinhood Chain:
 *                                                      deploys VeulSend (contracts/out), funds a sender with real NVDA,
 *                                                      signs with the app's typed data, relays with the app's relayer code.
 *
 * The anvil fork must be started separately: anvil --fork-url <robinhood rpc> --port 8546
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  hashTypedData,
  http,
  parseAbi,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  PERMIT2,
  SEND_ABI,
  claimTypedData,
  decodeClaimKey,
  encodeClaimKey,
  giftHealth,
  giftProblem,
  isCanonicalSignature,
  keySigned,
  permitTypedData,
  randomLinkId,
  randomNonce,
  relayClaim,
  senderSigned,
  type Gift,
} from "../src/lib/send/core.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
async function checkAsync(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

// ----------------------------------------------------------------------------------------------------------------
// Offline
// ----------------------------------------------------------------------------------------------------------------

console.log("offline");
const now = BigInt(Math.floor(Date.now() / 1000));
const someKey = generatePrivateKey();

check("claim key survives the fragment round trip", () => {
  const fragment = encodeClaimKey(someKey);
  assert.equal(fragment.length, 43);
  assert.match(fragment, /^[A-Za-z0-9_-]+$/);
  assert.equal(decodeClaimKey(`#${fragment}`), someKey);
});

check("a cut or altered fragment is rejected", () => {
  const fragment = encodeClaimKey(someKey);
  assert.equal(decodeClaimKey(fragment.slice(0, 40)), null);
  assert.equal(decodeClaimKey(`${fragment}x`), null);
  assert.equal(decodeClaimKey("#not+a/key=================================="), null);
  assert.equal(decodeClaimKey(""), null);
});

check("random ids and nonces look right", () => {
  assert.match(randomLinkId(), /^[0-9A-Za-z]{10}$/);
  const a = randomNonce();
  assert.ok(a >= 0n && a < 1n << 256n);
  assert.notEqual(a, randomNonce());
});

const base: Gift = {
  sender: "0x1111111111111111111111111111111111111111",
  token: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
  amount: 10n ** 17n,
  fee: 0n,
  nonce: 1n,
  deadline: now + 7n * 86_400n,
  claimKey: privateKeyToAccount(someKey).address,
};

check("giftProblem accepts a sound gift and names each problem", () => {
  assert.equal(giftProblem(base, now), null);
  assert.match(giftProblem({ ...base, amount: 0n }, now) ?? "", /more than zero/);
  assert.match(giftProblem({ ...base, deadline: now }, now) ?? "", /expired/);
  assert.match(giftProblem({ ...base, deadline: now + 40n * 86_400n }, now) ?? "", /at most 30 days/);
  assert.match(giftProblem({ ...base, claimKey: "0x0000000000000000000000000000000000000000" }, now) ?? "", /missing/);
  assert.match(giftProblem({ ...base, claimKey: base.sender }, now) ?? "", /new key/);
});

await checkAsync("only low-s 65-byte signatures count as canonical", async () => {
  const account = privateKeyToAccount(someKey);
  const signature = await account.signTypedData(claimTypedData(base, base.sender, base.sender, 4663));
  assert.ok(isCanonicalSignature(signature));
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = parseInt(signature.slice(130), 16);
  const flipped = `${signature.slice(0, 66)}${(n - s).toString(16).padStart(64, "0")}${(v === 27 ? 28 : 27).toString(16)}`;
  assert.equal(isCanonicalSignature(flipped), false);
  assert.equal(isCanonicalSignature(signature.slice(0, 130)), false);
});

await checkAsync("keySigned binds the recipient and the contract", async () => {
  const account = privateKeyToAccount(someKey);
  const contract: Address = "0x2222222222222222222222222222222222222222";
  const recipient: Address = "0x3333333333333333333333333333333333333333";
  const signature = await account.signTypedData(claimTypedData(base, recipient, contract, 4663));
  assert.equal(await keySigned(base, recipient, signature, contract, 4663), true);
  assert.equal(await keySigned(base, "0x4444444444444444444444444444444444444444", signature, contract, 4663), false);
  assert.equal(await keySigned(base, recipient, signature, "0x5555555555555555555555555555555555555555", 4663), false);
  assert.equal(await keySigned(base, recipient, signature, contract, 1), false);
});

// ----------------------------------------------------------------------------------------------------------------
// Anvil fork
// ----------------------------------------------------------------------------------------------------------------

const ANVIL_URL = process.env.ANVIL_URL;
if (!ANVIL_URL) {
  console.log(`\n${passed} passed (offline only; set ANVIL_URL for the fork flow)`);
  process.exit(0);
}

console.log("\nanvil fork");
const NVDA: Address = "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC";
const NVDA_POOL: Address = "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3";
const chain = defineChain({ id: 4663, name: "Robinhood Chain (fork)", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [ANVIL_URL] } } });
const transport = http(ANVIL_URL);
const client = createPublicClient({ chain, transport });
const test = createTestClient({ chain, transport, mode: "anvil" });
const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "function approve(address,uint256) returns (bool)",
]);

const deployer = privateKeyToAccount(generatePrivateKey());
const senderAccount = privateKeyToAccount(generatePrivateKey());
const relayer = privateKeyToAccount(generatePrivateKey());
const feeWallet = privateKeyToAccount(generatePrivateKey()).address;
for (const who of [deployer.address, senderAccount.address, relayer.address]) await test.setBalance({ address: who, value: parseEther("1") });

const artifact = JSON.parse(readFileSync(new URL("../../contracts/out/VeulSend.sol/VeulSend.json", import.meta.url), "utf8")) as {
  abi: unknown[];
  bytecode: { object: Hex };
};
const deployerWallet = createWalletClient({ account: deployer, chain, transport });
const deployTx = await deployerWallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [PERMIT2, feeWallet] });
const sendAddress = (await client.waitForTransactionReceipt({ hash: deployTx })).contractAddress as Address;
console.log(`  VeulSend deployed at ${sendAddress}`);

// Real NVDA for the sender, from the pool (impersonated), then the one-time Permit2 approval.
await test.impersonateAccount({ address: NVDA_POOL });
await test.setBalance({ address: NVDA_POOL, value: parseEther("1") });
const poolWallet = createWalletClient({ account: NVDA_POOL, chain, transport });
await client.waitForTransactionReceipt({ hash: await poolWallet.writeContract({ address: NVDA, abi: erc20, functionName: "transfer", args: [senderAccount.address, parseEther("1")] }) });
await test.stopImpersonatingAccount({ address: NVDA_POOL });
const senderWallet = createWalletClient({ account: senderAccount, chain, transport });
await client.waitForTransactionReceipt({ hash: await senderWallet.writeContract({ address: NVDA, abi: erc20, functionName: "approve", args: [PERMIT2, 2n ** 256n - 1n] }) });
const relayerWallet = createWalletClient({ account: relayer, chain, transport });
const balance = (who: Address) => client.readContract({ address: NVDA, abi: erc20, functionName: "balanceOf", args: [who] });

async function newGift(amount: bigint, fee = 0n) {
  const claimKey = generatePrivateKey();
  const block = await client.getBlock();
  const gift: Gift = {
    sender: senderAccount.address,
    token: NVDA,
    amount,
    fee,
    nonce: randomNonce(),
    deadline: block.timestamp + 7n * 86_400n,
    claimKey: privateKeyToAccount(claimKey).address,
  };
  const senderSignature = await senderAccount.signTypedData(permitTypedData(gift, sendAddress, 4663));
  return { gift, claimKey, senderSignature, link: `/g/${randomLinkId()}#${encodeClaimKey(claimKey)}` };
}

async function keySig(claimKey: Hex, gift: Gift, recipient: Address) {
  // As the claim page does: the key is read back from the link fragment.
  const fromLink = decodeClaimKey(encodeClaimKey(claimKey));
  assert.ok(fromLink);
  return privateKeyToAccount(fromLink).signTypedData(claimTypedData(gift, recipient, sendAddress, 4663));
}

const chainNow = async () => (await client.getBlock()).timestamp;
const relay = async (gift: Gift, senderSignature: Hex, recipient: Address, keySignature: Hex) =>
  relayClaim({ client, wallet: relayerWallet, sendAddress, gift, senderSignature, recipient, keySignature, now: await chainNow(), receiptTimeoutMs: 20_000 });

const recipient = privateKeyToAccount(generatePrivateKey()).address;

await checkAsync("app typed data matches the contract's own digests", async () => {
  const { gift } = await newGift(parseEther("0.1"));
  assert.equal(await client.readContract({ address: sendAddress, abi: SEND_ABI, functionName: "permitDigest", args: [gift] }), hashTypedData(permitTypedData(gift, sendAddress, 4663)));
  const withFee = { ...gift, fee: parseEther("0.0005") };
  assert.equal(await client.readContract({ address: sendAddress, abi: SEND_ABI, functionName: "permitDigest", args: [withFee] }), hashTypedData(permitTypedData(withFee, sendAddress, 4663)));
  assert.equal(
    await client.readContract({ address: sendAddress, abi: SEND_ABI, functionName: "claimDigest", args: [gift.sender, gift.nonce, recipient] }),
    hashTypedData(claimTypedData(gift, recipient, sendAddress, 4663)),
  );
});

await checkAsync("a gift is claimed through the relayer, gas paid by Veul", async () => {
  const { gift, claimKey, senderSignature } = await newGift(parseEther("0.11"));
  assert.equal(await senderSigned(gift, senderSignature, sendAddress, 4663), true);
  assert.equal(await giftHealth(client, gift, sendAddress, await chainNow()), "open");
  const signature = await keySig(claimKey, gift, recipient);
  assert.equal(await keySigned(gift, recipient, signature, sendAddress, 4663), true);
  const relayerEthBefore = await client.getBalance({ address: relayer.address });
  const result = await relay(gift, senderSignature, recipient, signature);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(await balance(recipient), parseEther("0.11"));
  assert.equal(await client.getBalance({ address: recipient }), 0n, "the recipient paid nothing");
  assert.ok((await client.getBalance({ address: relayer.address })) < relayerEthBefore, "the relayer paid the gas");
  assert.equal(await giftHealth(client, gift, sendAddress, await chainNow()), "used");

  const again = await relay(gift, senderSignature, recipient, signature);
  assert.deepEqual([again.ok, !again.ok && again.reason], [false, "used"]);
});

await checkAsync("the fee goes to the fee wallet", async () => {
  const { gift, claimKey, senderSignature } = await newGift(parseEther("0.1"), parseEther("0.0005"));
  const result = await relay(gift, senderSignature, recipient, await keySig(claimKey, gift, recipient));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(await balance(feeWallet), parseEther("0.0005"));
});

await checkAsync("a signature for another wallet is refused before any gas is spent", async () => {
  const { gift, claimKey, senderSignature } = await newGift(parseEther("0.05"));
  const signature = await keySig(claimKey, gift, recipient);
  const thief = privateKeyToAccount(generatePrivateKey()).address;
  const nonceBefore = await client.getTransactionCount({ address: relayer.address });
  const result = await relay(gift, senderSignature, thief, signature);
  assert.deepEqual([result.ok, !result.ok && result.reason], [false, "bad-signature"]);
  assert.equal(await client.getTransactionCount({ address: relayer.address }), nonceBefore, "nothing was sent");
});

await checkAsync("a link whose sender moved the stock reads as short, then works after a top-up", async () => {
  const { gift, claimKey, senderSignature } = await newGift(parseEther("0.2"));
  const parked = privateKeyToAccount(generatePrivateKey()).address;
  const all = await balance(senderAccount.address);
  await client.waitForTransactionReceipt({ hash: await senderWallet.writeContract({ address: NVDA, abi: erc20, functionName: "transfer", args: [parked, all] }) });
  const signature = await keySig(claimKey, gift, recipient);
  const short = await relay(gift, senderSignature, recipient, signature);
  assert.deepEqual([short.ok, !short.ok && short.reason], [false, "short"]);

  await test.impersonateAccount({ address: parked });
  await test.setBalance({ address: parked, value: parseEther("1") });
  const parkedWallet = createWalletClient({ account: parked, chain, transport });
  await client.waitForTransactionReceipt({ hash: await parkedWallet.writeContract({ address: NVDA, abi: erc20, functionName: "transfer", args: [senderAccount.address, all] }) });
  await test.stopImpersonatingAccount({ address: parked });
  const before = await balance(recipient);
  const result = await relay(gift, senderSignature, recipient, signature);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal((await balance(recipient)) - before, parseEther("0.2"));
});

await checkAsync("an expired link reads as expired", async () => {
  const { gift, claimKey, senderSignature } = await newGift(parseEther("0.05"));
  const signature = await keySig(claimKey, gift, recipient);
  await test.increaseTime({ seconds: 8 * 86_400 });
  await test.mine({ blocks: 1 });
  assert.equal(await giftHealth(client, gift, sendAddress, await chainNow()), "expired");
  const result = await relay(gift, senderSignature, recipient, signature);
  assert.deepEqual([result.ok, !result.ok && result.reason], [false, "expired"]);
});

console.log(`\n${passed} passed`);
