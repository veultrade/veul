import "server-only";
import { formatEther, getAddress, parseAbi, type Address } from "viem";
import { USDG } from "@/lib/swap/encode";
import { rpc, serverEnv } from "./env";

/**
 * One daily health line for the operator (launch L5): trading in the last 24 h, and whether the claims contract can
 * pay what is owed. Called by the VPS cron through POST /api/internal/health; warnings are logged as errors there.
 */

const CLAIMS_ABI = parseAbi([
  "function paused() view returns (bool)",
  "function totalClaimed() view returns (uint256)",
  "function lastPostedAt() view returns (uint64)",
  "function poster() view returns (address)",
  "function payoutBudget() view returns (uint256)",
]);
const ERC20_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"]);

/** Below this the poster key cannot be relied on to post roots (each post costs a little gas). */
const POSTER_LOW_WEI = 200_000_000_000_000n; // 0.0002 ETH

const usdg = (units: bigint) => Number(units) / 1e6;

export type Health = {
  at: string;
  swaps24h: { count: number; usd: number; paybackUsdg: number };
  claims: {
    contract: string;
    balanceUsdg: number;
    owedUsdg: number;
    payoutBudgetUsdg: number;
    paused: boolean;
    lastRootHoursAgo: number | null;
    posterEth: string;
  } | null;
  warnings: string[];
};

export async function health(): Promise<Health> {
  const env = await serverEnv();
  const db = env.LEDGER;
  if (!db) throw new Error("LEDGER is not configured");
  const now = Math.floor(Date.now() / 1000);
  const warnings: string[] = [];

  const day = await db
    .prepare("SELECT COUNT(*) AS count, COALESCE(SUM(usd), 0) AS usd, COALESCE(SUM(payback_usdg), 0) AS payback FROM swaps WHERE block_time >= ?")
    .bind(now - 86_400)
    .first<{ count: number; usd: number; payback: number }>();
  const owedAll = await db.prepare("SELECT COALESCE(SUM(payback_usdg), 0) AS owed FROM swaps").first<{ owed: number }>();

  let claims: Health["claims"] = null;
  if (env.CLAIMS_ADDRESS) {
    const client = await rpc();
    const contract = getAddress(env.CLAIMS_ADDRESS);
    const previous = (env.CLAIMS_PREVIOUS ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((address) => getAddress(address));
    const read = <T>(address: Address, functionName: "paused" | "totalClaimed" | "lastPostedAt" | "poster" | "payoutBudget") =>
      client.readContract({ address, abi: CLAIMS_ABI, functionName }) as Promise<T>;
    const [balance, paused, lastPostedAt, poster, budget, claimedHere, ...claimedBefore] = await Promise.all([
      client.readContract({ address: USDG, abi: ERC20_ABI, functionName: "balanceOf", args: [contract] }),
      read<boolean>(contract, "paused"),
      read<bigint>(contract, "lastPostedAt"),
      read<Address>(contract, "poster"),
      read<bigint>(contract, "payoutBudget"),
      read<bigint>(contract, "totalClaimed"),
      ...previous.map((address) => read<bigint>(address, "totalClaimed")),
    ]);
    const posterWei = await client.getBalance({ address: poster });
    // Everything the ledger ever owed, minus what every claims contract (this one and the retired ones) has paid.
    const paid = claimedBefore.reduce((sum, value) => sum + value, claimedHere);
    const owed = BigInt(owedAll?.owed ?? 0) - paid;
    claims = {
      contract,
      balanceUsdg: usdg(balance),
      owedUsdg: usdg(owed > 0n ? owed : 0n),
      payoutBudgetUsdg: usdg(budget),
      paused,
      lastRootHoursAgo: lastPostedAt > 0n ? Math.round((now - Number(lastPostedAt)) / 360) / 10 : null,
      posterEth: formatEther(posterWei),
    };
    if (owed > balance) warnings.push(`claims contract holds ${usdg(balance)} USDG but ${usdg(owed)} USDG is owed: fund it`);
    if (paused) warnings.push("claims contract is paused");
    if (posterWei < POSTER_LOW_WEI) warnings.push(`poster ${poster} is low on gas (${formatEther(posterWei)} ETH)`);
  }

  return {
    at: new Date(now * 1000).toISOString(),
    swaps24h: { count: day?.count ?? 0, usd: Math.round((day?.usd ?? 0) * 100) / 100, paybackUsdg: usdg(BigInt(day?.payback ?? 0)) },
    claims,
    warnings,
  };
}
