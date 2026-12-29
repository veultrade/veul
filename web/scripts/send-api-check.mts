/**
 * End-to-end check of Veul Send's HTTP routes against a local anvil fork (no mainnet contract needed).
 *
 * 1. anvil --fork-url <robinhood rpc> --port 8546 --chain-id 4663
 * 2. node scripts/send-api-check.mts setup <state.json>
 *      deploys VeulSend on the fork, funds a throwaway sender with real NVDA and approves Permit2,
 *      writes the throwaway sender key and the contract address to <state.json> (keep it outside the repo).
 * 3. Start `next dev` with SEND_DEV_RPC=http://127.0.0.1:8546, SEND_DEV_ADDRESS=<address>,
 *    SEND_DEV_RELAYER_KEY=<a funded anvil key>, after `wrangler d1 migrations apply stockup-ledger --local`.
 * 4. node scripts/send-api-check.mts api <state.json> [http://localhost:3031]
 *      creates a link through POST /api/send/links, reads it, claims it through POST /api/send/claim, and checks the
 *      ways the routes must refuse; then the sender's own view (setup, My links with its signature, cancel through
 *      Permit2) and the share image. Prints a claimable link for a manual look at the claim page.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createTestClient, createWalletClient, defineChain, http, parseAbi, parseEther, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PERMIT2, claimTypedData, encodeClaimKey, listMessage, permitTypedData, randomNonce, type Gift } from "../src/lib/send/core.ts";

const [mode, statePath, base = "http://localhost:3031"] = process.argv.slice(2);
if (!mode || !statePath) throw new Error("usage: send-api-check.mts setup|api <state.json> [base url]");

const ANVIL_URL = process.env.ANVIL_URL ?? "http://127.0.0.1:8546";
const NVDA: Address = "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC";
const NVDA_POOL: Address = "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3";
const chain = defineChain({ id: 4663, name: "fork", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [ANVIL_URL] } } });
const transport = http(ANVIL_URL);
const client = createPublicClient({ chain, transport });
const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "function approve(address,uint256) returns (bool)",
]);

type State = { sendAddress: Address; senderKey: Hex };

async function setup() {
  const test = createTestClient({ chain, transport, mode: "anvil" });
  const deployer = privateKeyToAccount(generatePrivateKey());
  const senderKey = generatePrivateKey();
  const sender = privateKeyToAccount(senderKey);
  for (const who of [deployer.address, sender.address, NVDA_POOL]) await test.setBalance({ address: who, value: parseEther("1") });

  const artifact = JSON.parse(readFileSync(new URL("../../contracts/out/VeulSend.sol/VeulSend.json", import.meta.url), "utf8")) as {
    abi: unknown[];
    bytecode: { object: Hex };
  };
  const feeWallet = privateKeyToAccount(generatePrivateKey()).address;
  const deployTx = await createWalletClient({ account: deployer, chain, transport }).deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
    args: [PERMIT2, feeWallet],
  });
  const sendAddress = (await client.waitForTransactionReceipt({ hash: deployTx })).contractAddress as Address;

  await test.impersonateAccount({ address: NVDA_POOL });
  const pool = createWalletClient({ account: NVDA_POOL, chain, transport });
  await client.waitForTransactionReceipt({ hash: await pool.writeContract({ address: NVDA, abi: erc20, functionName: "transfer", args: [sender.address, parseEther("1")] }) });
  await test.stopImpersonatingAccount({ address: NVDA_POOL });
  const senderWallet = createWalletClient({ account: sender, chain, transport });
  await client.waitForTransactionReceipt({ hash: await senderWallet.writeContract({ address: NVDA, abi: erc20, functionName: "approve", args: [PERMIT2, 2n ** 256n - 1n] }) });

  const state: State = { sendAddress, senderKey };
  writeFileSync(statePath, JSON.stringify(state));
  console.log(`VeulSend on the fork: ${sendAddress}`);
}

async function api() {
  const { sendAddress, senderKey } = JSON.parse(readFileSync(statePath, "utf8")) as State;
  const sender = privateKeyToAccount(senderKey);
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const get = async (path: string) => {
    const response = await fetch(`${base}${path}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  // Deadlines follow the fork's clock (it may run ahead of the wall clock after earlier runs).
  const chainNow = (await client.getBlock()).timestamp;
  const wallNow = BigInt(Math.floor(Date.now() / 1000));
  const now = chainNow > wallNow ? chainNow : wallNow;

  async function signedGift(amount: bigint, fee = 0n) {
    const claimKey = generatePrivateKey();
    const gift: Gift = { sender: sender.address, token: NVDA, amount, fee, nonce: randomNonce(), deadline: now + 7n * 86_400n, claimKey: privateKeyToAccount(claimKey).address };
    const senderSignature = await sender.signTypedData(permitTypedData(gift, sendAddress, 4663));
    const body = {
      sender: gift.sender,
      token: gift.token,
      amount: gift.amount.toString(),
      fee: gift.fee.toString(),
      nonce: gift.nonce.toString(),
      deadline: Number(gift.deadline),
      claimKey: gift.claimKey,
      senderSignature,
      fromName: "Rina",
      note: "Happy birthday. Hold it for a while.",
    };
    return { gift, claimKey, body };
  }

  let passed = 0;
  const ok = (name: string) => {
    passed++;
    console.log(`  ok  ${name}`);
  };

  // Refusals on create.
  {
    const { body } = await signedGift(parseEther("0.11"), parseEther("0.001"));
    const r = await post("/api/send/links", body);
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.match(String(r.body.error), /free right now/);
    ok("create refuses a fee while gifts are free");
  }
  {
    const { body } = await signedGift(parseEther("0.11"));
    const r = await post("/api/send/links", { ...body, amount: parseEther("0.2").toString() });
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.match(String(r.body.error), /signature does not match/);
    ok("create refuses a signature that does not match the gift");
  }
  {
    const { body } = await signedGift(parseEther("0.11"));
    const r = await post("/api/send/links", { ...body, token: "0x0000000000000000000000000000000000000001" });
    assert.equal(r.status, 400, JSON.stringify(r));
    ok("create refuses a token that is not a listed stock");
  }
  {
    const { body } = await signedGift(parseEther("0.000001"));
    const r = await post("/api/send/links", body);
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.match(String(r.body.error), /at least \$1/);
    ok("create refuses dust gifts");
  }
  {
    const { body } = await signedGift(parseEther("5"));
    const r = await post("/api/send/links", body);
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.match(String(r.body.error), /no longer holds/);
    ok("create refuses a gift larger than the sender's balance");
  }

  {
    const { body } = await signedGift(parseEther("0.11"));
    const r = await post("/api/send/links", { ...body, fromName: "Veul Support" });
    assert.equal(r.status, 400, JSON.stringify(r));
    const r2 = await post("/api/send/links", { ...body, note: "claim faster at veul-bonus.xyz" });
    assert.equal(r2.status, 400, JSON.stringify(r2));
    ok("create refuses staff-sounding names and links in the note");
  }

  // The happy path.
  const { gift, claimKey, body } = await signedGift(parseEther("0.11"));
  const created = await post("/api/send/links", body);
  assert.equal(created.status, 201, JSON.stringify(created));
  const id = String(created.body.id);
  ok(`create stores the gift (id ${id})`);

  const duplicate = await post("/api/send/links", body);
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate));
  ok("the same signed gift cannot be stored twice");

  const read = await get(`/api/send/links/${id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.status, "open");
  assert.equal(read.body.symbol, "NVDA");
  assert.equal(read.body.fromName, "Rina");
  assert.equal("senderSignature" in read.body || "sender_sig" in read.body, false);
  ok("read shows the gift as open, without the sender's signature");

  {
    // The sender holds 1 NVDA; 0.11 is already promised by the link above.
    const { body: tooMuch } = await signedGift(parseEther("0.95"));
    const r = await post("/api/send/links", tooMuch);
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.match(String(r.body.error), /open links already use/);
    ok("create refuses a link that, with the sender's other open links, is more than they hold");
  }

  {
    const selfSig = await privateKeyToAccount(claimKey).signTypedData(claimTypedData(gift, sender.address, sendAddress, 4663));
    const r = await post("/api/send/claim", { id, recipient: sender.address, keySignature: selfSig });
    assert.equal(r.status, 422, JSON.stringify(r));
    assert.match(String(r.body.error), /your own wallet/);
    ok("claim refuses sending a gift back to its sender (it would only burn relayer gas)");
  }

  const missing = await get("/api/send/links/AAAAAAAAAA");
  assert.equal(missing.status, 404);
  ok("an unknown id is a 404");

  const recipient = privateKeyToAccount(generatePrivateKey()).address;
  const keySignature = await privateKeyToAccount(claimKey).signTypedData(claimTypedData(gift, recipient, sendAddress, 4663));

  const stolen = await post("/api/send/claim", { id, recipient: privateKeyToAccount(generatePrivateKey()).address, keySignature });
  assert.equal(stolen.status, 422, JSON.stringify(stolen));
  assert.equal(stolen.body.status, "bad-signature");
  ok("claim refuses a signature made for another wallet");

  const claimed = await post("/api/send/claim", { id, recipient, keySignature });
  assert.equal(claimed.status, 200, JSON.stringify(claimed));
  assert.equal(claimed.body.ok, true);
  const balance = await client.readContract({ address: NVDA, abi: erc20, functionName: "balanceOf", args: [recipient] });
  assert.equal(balance, parseEther("0.11"));
  ok(`claim moves 0.11 NVDA to a brand-new wallet (tx ${String(claimed.body.tx).slice(0, 10)}…)`);

  const after = await get(`/api/send/links/${id}`);
  assert.equal(after.body.status, "claimed");
  assert.equal(after.body.recipient, null);
  assert.equal(after.body.claimTx, null);
  ok("public read shows it as claimed, without who claimed it");
  const asRecipient = await get(`/api/send/links/${id}?viewer=${recipient}`);
  assert.equal(asRecipient.body.recipient, recipient.toLowerCase());
  assert.match(String(asRecipient.body.claimTx), /^0x[0-9a-f]{64}$/);
  ok("the recipient (viewer) sees it was them, with the transaction");

  const twice = await post("/api/send/claim", { id, recipient, keySignature });
  assert.equal(twice.status, 422, JSON.stringify(twice));
  assert.equal(twice.body.status, "claimed");
  ok("a second claim is refused");

  // The send screen's setup.
  const setupRead = await get("/api/send/setup");
  assert.equal(setupRead.status, 200);
  assert.equal(setupRead.body.live, true);
  assert.equal(String(setupRead.body.contract).toLowerCase(), sendAddress.toLowerCase());
  assert.equal(setupRead.body.feeBps, 0);
  assert.ok((setupRead.body.stocks as { symbol: string }[]).some((s) => s.symbol === "NVDA"));
  ok("setup says Send is live, names the contract, free fee, lists NVDA");

  // My links: only with the wallet's own signature, and only a fresh one.
  const origin = new URL(base).origin;
  const issuedAt = Math.floor(Date.now() / 1000);
  const listSignature = await sender.signMessage({ message: listMessage(origin, sender.address, issuedAt) });
  const stranger = privateKeyToAccount(generatePrivateKey());
  const forged = await post("/api/send/mine", { address: sender.address, origin, issuedAt, signature: await stranger.signMessage({ message: listMessage(origin, sender.address, issuedAt) }) });
  assert.equal(forged.status, 401, JSON.stringify(forged));
  ok("my links refuses a signature from another wallet");
  const old = issuedAt - 7 * 3_600;
  const stale = await post("/api/send/mine", { address: sender.address, origin, issuedAt: old, signature: await sender.signMessage({ message: listMessage(origin, sender.address, old) }) });
  assert.equal(stale.status, 401, JSON.stringify(stale));
  ok("my links refuses a signature older than six hours");
  const elsewhere = "https://evil.example";
  const phished = await post("/api/send/mine", { address: sender.address, origin: elsewhere, issuedAt, signature: await sender.signMessage({ message: listMessage(elsewhere, sender.address, issuedAt) }) });
  assert.equal(phished.status, 401, JSON.stringify(phished));
  ok("my links refuses a signature made for another site");

  const cancelMe = await signedGift(parseEther("0.11"));
  const cancelCreated = await post("/api/send/links", cancelMe.body);
  assert.equal(cancelCreated.status, 201, JSON.stringify(cancelCreated));
  const cancelId = String(cancelCreated.body.id);
  const mine = await post("/api/send/mine", { address: sender.address, origin, issuedAt, signature: listSignature });
  assert.equal(mine.status, 200, JSON.stringify(mine));
  const links = mine.body.links as { id: string; status: string }[];
  assert.equal(links[0].id, cancelId, "newest first");
  assert.equal(links.find((l) => l.id === id)?.status, "claimed");
  assert.equal(links.find((l) => l.id === cancelId)?.status, "open");
  ok(`my links lists the sender's links newest first (${links.length})`);

  // Cancel the way the app does it: Permit2 invalidateUnorderedNonces(word, bit) from the sender's wallet.
  const senderWallet = createWalletClient({ account: sender, chain, transport });
  const nonce = cancelMe.gift.nonce;
  const cancelTx = await senderWallet.writeContract({
    address: PERMIT2,
    abi: parseAbi(["function invalidateUnorderedNonces(uint256 wordPos, uint256 mask)"]),
    functionName: "invalidateUnorderedNonces",
    args: [nonce >> 8n, 1n << (nonce & 255n)],
  });
  assert.equal((await client.waitForTransactionReceipt({ hash: cancelTx })).status, "success");
  const cancelled = await get(`/api/send/links/${cancelId}`);
  assert.equal(cancelled.body.status, "cancelled");
  const cancelKey = await privateKeyToAccount(cancelMe.claimKey).signTypedData(claimTypedData(cancelMe.gift, recipient, sendAddress, 4663));
  const afterCancel = await post("/api/send/claim", { id: cancelId, recipient, keySignature: cancelKey });
  assert.equal(afterCancel.status, 422, JSON.stringify(afterCancel));
  ok("cancel through Permit2 closes the link and a claim is refused");

  // Two claims of the same sender's links at the same moment: one goes, the other waits (one relay at a time).
  {
    const a = await signedGift(parseEther("0.11"));
    const b = await signedGift(parseEther("0.11"));
    const ids = await Promise.all([a, b].map(async (g) => String((await post("/api/send/links", g.body)).body.id)));
    const to = [privateKeyToAccount(generatePrivateKey()).address, privateKeyToAccount(generatePrivateKey()).address];
    const sigs = await Promise.all([a, b].map((g, i) => privateKeyToAccount(g.claimKey).signTypedData(claimTypedData(g.gift, to[i], sendAddress, 4663))));
    const results = await Promise.all(ids.map((linkId, i) => post("/api/send/claim", { id: linkId, recipient: to[i], keySignature: sigs[i] })));
    const won = results.filter((r) => r.status === 200);
    const waited = results.filter((r) => r.body.status === "queued");
    assert.equal(won.length, 1, JSON.stringify(results));
    assert.equal(waited.length, 1, JSON.stringify(results));
    const loser = results.findIndex((r) => r.status !== 200);
    const retry = await post("/api/send/claim", { id: ids[loser], recipient: to[loser], keySignature: sigs[loser] });
    assert.equal(retry.status, 200, JSON.stringify(retry));
    ok("two claims at once: one goes through, the other is told to wait and then goes through");
  }

  // The share image messengers fetch.
  const image = await fetch(`${base}/g/${id}/opengraph-image`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  const png = new Uint8Array(await image.arrayBuffer());
  assert.equal(png[0], 0x89);
  assert.ok(png.length > 10_000, `png is ${png.length} bytes`);
  ok(`share image renders (${Math.round(png.length / 1024)} KB PNG)`);
  const page = await (await fetch(`${base}/g/${id}`)).text();
  assert.match(page, /property="og:image"/);
  assert.match(page, /name="twitter:card" content="summary_large_image"/);
  ok("the gift page points messengers at the image");

  // A fresh open link to look at in the browser.
  const fresh = await signedGift(parseEther("0.11"));
  const freshCreated = await post("/api/send/links", fresh.body);
  assert.equal(freshCreated.status, 201, JSON.stringify(freshCreated));
  console.log(`\n${passed} passed`);
  console.log(`open link for the browser: ${base}/g/${String(freshCreated.body.id)}#${encodeClaimKey(fresh.claimKey)}`);
  console.log(`claimed link: ${base}/g/${id}#${encodeClaimKey(claimKey)}`);
}

if (mode === "setup") await setup();
else if (mode === "api") await api();
else throw new Error(`unknown mode ${mode}`);
