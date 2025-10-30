import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, createWalletClient, http, parseUnits, erc20Abi, erc721Abi, decodeEventLog, keccak256, toBytes } from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import fs from "fs";
import path from "path";
import * as jose from "jose";
import dotenv from "dotenv";

// Load environment variables from .env.local
dotenv.config({ path: '.env.local' });

const PORT = Number(process.env.PORT || 8787);
const ORIGIN = process.env.CORS_ORIGIN || "http://localhost:3000";
const RECEIVER = process.env.RECEIVER_ADDRESS || "0x21A5625Fc19469c11555B5607eDB2B97324e7D82";
const USDC = process.env.USDC_TOKEN_ADDR || "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

// Extremely minimal in-memory state just to simulate x402: first call returns 402, second returns 200
const seenKeys = new Map<string, number>();

// Supabase admin client (optional; enables server-side writes)
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE;
const supabaseAdmin = SUPABASE_URL && SUPABASE_SERVICE_ROLE ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE) : null;

console.log(`[SUPABASE] Initialization:`, {
  hasUrl: !!SUPABASE_URL,
  hasServiceRole: !!SUPABASE_SERVICE_ROLE,
  adminClientAvailable: !!supabaseAdmin
});

async function upsertOrder(id: string, user_address: string, status: "PENDING" | "PAID" | "DELIVERED" | "REFUNDED") {
  console.log(`[SUPABASE] Attempting to upsert order:`, { id, user_address, status });
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping order upsert`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("orders").upsert({ id, user_address, status });
    if (error) {
      console.error(`[SUPABASE] Order upsert error:`, error);
    } else {
      console.log(`[SUPABASE] Order upserted successfully:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Order upsert exception:`, e);
  }
}

async function upsertTicket(id: string, user_address: string, status: "ISSUED" | "USED" | "EXPIRED") {
  console.log(`[SUPABASE] Attempting to upsert ticket:`, { id, user_address, status });
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping ticket upsert`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("battle_tickets").upsert({ id, user_address, status });
    if (error) {
      console.error(`[SUPABASE] Ticket upsert error:`, error);
    } else {
      console.log(`[SUPABASE] Ticket upserted successfully:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Ticket upsert exception:`, e);
  }
}

async function upsertPaymentIntentPending(params: { key: string; user: string; amount: string; currency: string; receiver: string; memo: string; sku?: string }) {
  console.log(`[SUPABASE] Recording payment intent:`, params);
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping payment intent upsert`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("payment_intents").upsert({
      idempotency_key: params.key,
      user_address: params.user,
      amount: params.amount,
      currency_address: params.currency,
      receiver_address: params.receiver,
      memo: params.memo,
      sku: params.sku || null,
      status: "PENDING",
      created_at: new Date().toISOString()
    });
    if (error) {
      console.error(`[SUPABASE] Payment intent upsert error:`, error);
    } else {
      console.log(`[SUPABASE] Payment intent recorded:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Payment intent upsert exception:`, e);
  }
}

async function markPaymentPaid(key: string) {
  console.log(`[SUPABASE] Marking payment as paid:`, { key });
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping payment update`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("payment_intents").update({ status: "PAID" }).eq("idempotency_key", key);
    if (error) {
      console.error(`[SUPABASE] Payment update error:`, error);
    } else {
      console.log(`[SUPABASE] Payment marked as paid:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Payment update exception:`, e);
  }
}

async function recordBotMint(params: { key: string; user: string; tokenId?: string; contract: string; txHash: string }) {
  console.log(`[SUPABASE] Recording bot mint:`, params);
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping bot mint record`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("bot_mints").upsert({
      idempotency_key: params.key,
      user_address: params.user,
      token_id: params.tokenId ? parseInt(params.tokenId) : null,
      contract_address: params.contract,
      tx_hash: params.txHash,
      created_at: new Date().toISOString()
    });
    if (error) {
      console.error(`[SUPABASE] Bot mint record error:`, error);
    } else {
      console.log(`[SUPABASE] Bot mint recorded:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Bot mint record exception:`, e);
  }
}

async function upsertBotOwner(params: { tokenId?: string; owner: string; contract: string }) {
  console.log(`[SUPABASE] Recording bot ownership:`, params);
  if (!supabaseAdmin || !params.tokenId) {
    console.log(`[SUPABASE] No admin client or tokenId - skipping bot ownership record`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("bots").upsert({
      token_id: parseInt(params.tokenId!),
      owner_address: params.owner,
      contract_address: params.contract,
      created_at: new Date().toISOString()
    });
    if (error) {
      console.error(`[SUPABASE] Bot ownership record error:`, error);
    } else {
      console.log(`[SUPABASE] Bot ownership recorded:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Bot ownership record exception:`, e);
  }
}

async function upsertReplay(params: { matchId: string; winnerAddress?: string; steps?: any[]; ticketId?: string; player1Address?: string; player2Address?: string; matchData?: any }) {
  console.log(`[SUPABASE] Recording replay:`, params);
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping replay record`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("replays").upsert({
      match_id: parseInt(params.matchId),
      winner_address: params.winnerAddress || null,
      steps: params.steps || [],
      ticket_id: params.ticketId || null,
      player1_address: params.player1Address || null,
      player2_address: params.player2Address || null,
      match_data: params.matchData || null,
      created_at: new Date().toISOString()
    });
    if (error) {
      console.error(`[SUPABASE] Replay record error:`, error);
    } else {
      console.log(`[SUPABASE] Replay recorded:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Replay record exception:`, e);
  }
}

async function upsertBattleStats(params: { userAddress: string; matchId: string; stats: any; result: 'win' | 'loss' | 'draw' }) {
  console.log(`[SUPABASE] Recording battle stats:`, params);
  if (!supabaseAdmin) {
    console.log(`[SUPABASE] No admin client available - skipping battle stats record`);
    return;
  }
  try {
    const { data, error } = await supabaseAdmin.from("battle_stats").upsert({
      user_address: params.userAddress,
      match_id: parseInt(params.matchId),
      stats: params.stats,
      result: params.result,
      created_at: new Date().toISOString()
    });
    if (error) {
      console.error(`[SUPABASE] Battle stats record error:`, error);
    } else {
      console.log(`[SUPABASE] Battle stats recorded:`, data);
    }
  } catch (e) {
    console.error(`[SUPABASE] Battle stats record exception:`, e);
  }
}

function requireKey(req: express.Request) {
  const key = (req.header("X-Idempotency-Key") || req.header("x-idempotency-key") || "").trim();
  if (!key) throw new Error("Missing X-Idempotency-Key");
  return key;
}

function wantsPayment(key: string) {
  const count = seenKeys.get(key) || 0;
  seenKeys.set(key, count + 1);
  return count === 0; // first time: require payment (402)
}

function send402(res: express.Response, { amount = "1", memo }: { amount?: string; memo?: string }) {
  res
    .status(402)
    .set({
      "X-402-Amount": amount,
      "X-402-Currency": USDC,
      "X-402-Receiver": RECEIVER,
      "X-402-Chain": "base-sepolia",
      ...(memo ? { "X-402-Memo": memo } : {}),
    })
    .send("Payment Required");
}

const app = express();
app.use(cors({ origin: ORIGIN, credentials: true }));
// Expose x402 headers to browsers so fetch() can read them
app.use((_req, res, next) => {
  res.set(
    "Access-Control-Expose-Headers",
    [
      "X-402-Amount",
      "X-402-Currency",
      "X-402-Receiver",
      "X-402-Chain",
      "X-402-Deadline",
      "X-402-Memo",
      "X-402-Payment-Params",
    ].join(", ")
  );
  next();
});
app.use(express.json());

app.get("/health", (_req, res) => res.json({ ok: true }));

// ---------- On-chain helpers ----------
const RPC_URL = process.env.RPC_URL || "https://sepolia.base.org";
const publicClient = createPublicClient({ chain: baseSepolia, transport: http(RPC_URL) });

async function verifyUsdcPayment(params: { from?: `0x${string}`; to: `0x${string}`; token: `0x${string}`; amount: string }) {
  const { from, to, token, amount } = params;
  const decimals = Number(await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }));
  const expected = parseUnits(amount, decimals);
  const latest = await publicClient.getBlockNumber();
  const fromBlock = latest - 5000n > 0n ? latest - 5000n : 0n;
  const logs = await publicClient.getLogs({
    address: token,
    event: { type: 'event', name: 'Transfer', inputs: [
      { indexed: true, name: 'from', type: 'address' },
      { indexed: true, name: 'to', type: 'address' },
      { indexed: false, name: 'value', type: 'uint256' },
    ] } as any,
    fromBlock,
    toBlock: latest,
  });
  const matches = logs.filter((log: any) => {
    try {
      const dec = decodeEventLog({ abi: erc20Abi as any, data: log.data, topics: log.topics }) as any;
      const okTo = dec.args?.to?.toLowerCase() === to.toLowerCase();
      const okFrom = from ? dec.args?.from?.toLowerCase() === from.toLowerCase() : true;
      const okVal = dec.args?.value === expected;
      return okTo && okFrom && okVal;
    } catch { return false; }
  });
  return matches.length > 0;
}

function loadAbiFile(p?: string): any | null {
  if (!p) return null;
  try {
    const full = path.isAbsolute(p) ? p : path.join(process.cwd(), p);
    const raw = fs.readFileSync(full, 'utf-8');
    return JSON.parse(raw);
  } catch { return null; }
}

async function mintNftTo(user: `0x${string}`, opts?: { classId?: string; memo?: string }): Promise<{ txHash: `0x${string}`; tokenId?: string } | null> {
  const pk = process.env.PRIVATE_KEY as `0x${string}` | undefined;
  const addr = process.env.BOT_721_ADDR as `0x${string}` | undefined;
  const fn = (process.env.BOT_MINT_FN_NAME || 'mintBot') as string;
  if (!pk || !addr) return null;
  const account = privateKeyToAccount(pk);
  const wallet = createWalletClient({ chain: baseSepolia, transport: http(RPC_URL), account });
  const abiPath = process.env.BOT_721_ABI_PATH;
  const abi = loadAbiFile(abiPath)?.abi || [
    { inputs: [{ name: 'to', type: 'address' }], name: 'mint', outputs: [], stateMutability: 'nonpayable', type: 'function' },
    { anonymous: false, inputs: [
      { indexed: true, name: 'from', type: 'address' },
      { indexed: true, name: 'to', type: 'address' },
      { indexed: true, name: 'tokenId', type: 'uint256' },
    ], name: 'Transfer', type: 'event' },
  ];
  const classArg = BigInt(opts?.classId ?? '1');
  const dna = keccak256(toBytes(opts?.memo ?? Math.random().toString(36)));
  const args = fn === 'mintBot' ? [user, classArg, dna] : [user];
  const hash = await wallet.writeContract({ address: addr, abi: abi as any, functionName: fn as any, args: args as any });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  // Try to extract tokenId from Transfer event
  let tokenId: string | undefined;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== addr.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: abi as any, data: log.data, topics: log.topics }) as any;
      if (ev.eventName === 'Transfer' && ev.args?.from === '0x0000000000000000000000000000000000000000' && ev.args?.to?.toLowerCase() === user.toLowerCase()) {
        tokenId = ev.args?.tokenId?.toString();
        break;
      }
    } catch {}
  }
  // Ensure ownership; if minted to deployer, transfer to user
  try {
    if (tokenId) {
      const currentOwner = await publicClient.readContract({ address: addr, abi: erc721Abi, functionName: 'ownerOf', args: [BigInt(tokenId)] }) as `0x${string}`;
      if (currentOwner.toLowerCase() !== user.toLowerCase()) {
        await wallet.writeContract({ address: addr, abi: erc721Abi, functionName: 'safeTransferFrom', args: [currentOwner, user, BigInt(tokenId)] });
      }
    }
  } catch {}
  return { txHash: hash, tokenId } as any;
}

async function issueSupabaseJwt(sub: string): Promise<string | null> {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) return null;
  const alg = 'HS256';
  const key = new TextEncoder().encode(secret);
  const jwt = await new jose.SignJWT({ role: 'anon' })
    .setProtectedHeader({ alg })
    .setSubject(sub.toLowerCase())
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
  return jwt;
}

// SHOP
app.post("/shop/purchase-pack", async (req, res) => {
  console.log("POST /shop/purchase-pack", { 
    key: req.header("X-Idempotency-Key"),
    body: req.body,
    headers: req.headers
  });
  const key = requireKey(req);
  if (wantsPayment(key)) {
    console.log(`[X402] Payment required for key: ${key}`);
    const userInit = (req.body?.userAddress || "").toString();
    await upsertPaymentIntentPending({ key, user: userInit, amount: "1", currency: USDC, receiver: RECEIVER, memo: key, sku: req.body?.sku });
    return send402(res, { amount: "1", memo: key });
  }
  
  // Simulate order creation after payment
  const orderId = key; // reuse key for demo
  const userAddress = (req.body?.userAddress || "").toString();
  console.log(`[ORDER] Creating order:`, { orderId, userAddress });
  
  // Verify on-chain payment (best-effort)
  try {
    const ok = await verifyUsdcPayment({ from: userAddress as any, to: RECEIVER as any, token: USDC as any, amount: "1" });
    if (!ok) console.warn("[PAYMENT] Payment not verified on-chain yet (continuing for dev)");
    else { console.log("[PAYMENT] Payment verified on-chain"); await markPaymentPaid(key); }
  } catch (e) { 
    console.warn("[PAYMENT] Verify payment error:", e); 
  }
  
  // Create order in Supabase
  console.log(`[ORDER] Attempting to create order in Supabase...`);
  await upsertOrder(orderId, userAddress, "DELIVERED");
  
  // Generate Supabase JWT
  const supa = await issueSupabaseJwt(userAddress);
  console.log(`[JWT] Generated Supabase JWT:`, { hasToken: !!supa, userAddress });
  
  res.json({ orderId, sessionId: key, supabaseAccessToken: supa });
});

app.post("/shop/fulfill", async (req, res) => {
  console.log("POST /shop/fulfill", { body: req.body });
  // Normally you would verify on-chain payment + entitlement and then deliver
  const orderId = (req.body?.orderId || "").toString();
  const userAddress = (req.body?.userAddress || "").toString();
  console.log(`[FULFILL] Updating order status:`, { orderId, userAddress });
  try { 
    if (orderId && userAddress) {
      await upsertOrder(orderId, userAddress, "DELIVERED");
      console.log(`[FULFILL] Order status updated successfully`);
    } else {
      console.warn(`[FULFILL] Missing orderId or userAddress:`, { orderId, userAddress });
    }
  } catch (e) { 
    console.error(`[FULFILL] Failed to update order:`, e); 
  }
  res.json({ status: "DELIVERED", txHash: "0xsimulated" });
});

// BOTS
app.post("/bots/create", async (req, res) => {
  console.log("POST /bots/create", { 
    key: req.header("X-Idempotency-Key"),
    body: req.body 
  });
  const key = requireKey(req);
  if (wantsPayment(key)) {
    console.log(`[X402] Payment required for key: ${key}`);
    const userInit = (req.body?.userAddress || "").toString();
    await upsertPaymentIntentPending({ key, user: userInit, amount: "1", currency: USDC, receiver: RECEIVER, memo: key, sku: "bot-mint" });
    return send402(res, { amount: "1", memo: key });
  }
  
  // Simulate on-chain mint by server wallet (replace with viem write in real server)
  const userAddress = (req.body?.userAddress || "").toString() as `0x${string}`;
  const classId = (req.body?.classId || "1").toString();
  console.log(`[MINT] Attempting to mint NFT for:`, { userAddress });
  
  let txHash = "0xsimulated" as `0x${string}`;
  let tokenId: string | undefined = undefined;
  try {
    const minted = await mintNftTo(userAddress, { classId, memo: key });
    if (minted) { 
      txHash = minted.txHash; 
      tokenId = minted.tokenId;
      console.log(`[MINT] NFT minted successfully:`, { txHash, tokenId });
    } else {
      console.warn(`[MINT] No mint result returned`);
    }
  } catch (e) { 
    console.warn("[MINT] Mint failed (using simulated):", e); 
  }

  // Record bot + ownership for observability
  try { await recordBotMint({ key, user: userAddress, tokenId, contract: process.env.BOT_721_ADDR || "", txHash }); } catch {}
  try { await upsertBotOwner({ tokenId, owner: userAddress, contract: process.env.BOT_721_ADDR || "" }); } catch {}
  
  const supa = await issueSupabaseJwt(userAddress);
  console.log(`[JWT] Generated Supabase JWT for bot creation:`, { hasToken: !!supa, userAddress });
  
  res.json({ tokenId: tokenId || String(Math.floor(Math.random() * 100000)), txHash, dna: "0xdeadbeef", supabaseAccessToken: supa });
});

// ARENA
app.post("/arena/queue.create", async (req, res) => {
  console.log("POST /arena/queue.create", { 
    key: req.header("X-Idempotency-Key"),
    body: req.body 
  });
  const key = requireKey(req);
  if (wantsPayment(key)) {
    console.log(`[X402] Payment required for key: ${key}`);
    return send402(res, { amount: "2", memo: key });
  }
  
  const ticketId = key;
  const userAddress = (req.body?.userAddress || "").toString();
  console.log(`[TICKET] Creating battle ticket:`, { ticketId, userAddress });
  
  await upsertTicket(ticketId, userAddress, "ISSUED");
  
  const supa = await issueSupabaseJwt(userAddress);
  console.log(`[JWT] Generated Supabase JWT for ticket creation:`, { hasToken: !!supa, userAddress });
  
  res.json({ ticketId, orderId: key, supabaseAccessToken: supa });
});

app.post("/arena/queue.consume", async (req, res) => {
  console.log("POST /arena/queue.consume", { body: req.body });
  const matchId = String(Math.floor(Math.random() * 100000));
  const ticketId = (req.body?.ticketId || "").toString();
  const userAddress = (req.body?.userAddress || "").toString();
  const steps = req.body?.steps || [];
  const matchData = req.body?.matchData || {};
  const player1Address = req.body?.player1Address || userAddress;
  const player2Address = req.body?.player2Address || null;
  const winnerAddress = req.body?.winnerAddress || userAddress;
  
  console.log(`[CONSUME] Consuming ticket:`, { matchId, ticketId, userAddress });
  
  try { 
    if (ticketId && userAddress) {
      // Mark ticket as used
      await upsertTicket(ticketId, userAddress, "USED");
      console.log(`[CONSUME] Ticket marked as used successfully`);
      
      // Record the match replay
      await upsertReplay({
        matchId,
        winnerAddress,
        steps,
        ticketId,
        player1Address,
        player2Address,
        matchData
      });
      console.log(`[CONSUME] Match replay recorded`);
      
      // Record battle stats for the player
      await upsertBattleStats({
        userAddress,
        matchId,
        stats: {
          damageDealt: matchData.damageDealt || 0,
          damageTaken: matchData.damageTaken || 0,
          movesUsed: steps.length,
          duration: matchData.duration || 0,
          botClass: matchData.botClass || 'unknown'
        },
        result: winnerAddress.toLowerCase() === userAddress.toLowerCase() ? 'win' : 'loss'
      });
      console.log(`[CONSUME] Battle stats recorded`);
      
    } else {
      console.warn(`[CONSUME] Missing ticketId or userAddress:`, { ticketId, userAddress });
    }
  } catch (e) { 
    console.error(`[CONSUME] Failed to process match:`, e); 
  }
  
  res.json({ matchId, winnerAddress, steps: steps.length });
});

// ARENA STATS & HISTORY
app.get("/arena/stats/:userAddress", async (req, res) => {
  const userAddress = req.params.userAddress;
  console.log(`[STATS] Getting battle stats for:`, { userAddress });
  
  if (!supabaseAdmin) {
    return res.status(500).json({ error: "Supabase not configured" });
  }
  
  try {
    // Get battle stats
    const { data: stats, error: statsError } = await supabaseAdmin
      .from("battle_stats")
      .select("*")
      .eq("user_address", userAddress.toLowerCase())
      .order("created_at", { ascending: false })
      .limit(50);
    
    if (statsError) {
      console.error(`[STATS] Error fetching battle stats:`, statsError);
      return res.status(500).json({ error: "Failed to fetch battle stats" });
    }
    
    // Get recent replays
    const { data: replays, error: replaysError } = await supabaseAdmin
      .from("replays")
      .select("*")
      .or(`player1_address.eq.${userAddress.toLowerCase()},player2_address.eq.${userAddress.toLowerCase()}`)
      .order("created_at", { ascending: false })
      .limit(20);
    
    if (replaysError) {
      console.error(`[STATS] Error fetching replays:`, replaysError);
      return res.status(500).json({ error: "Failed to fetch replays" });
    }
    
    // Calculate summary stats
    const totalMatches = stats?.length || 0;
    const wins = stats?.filter(s => s.result === 'win').length || 0;
    const losses = stats?.filter(s => s.result === 'loss').length || 0;
    const winRate = totalMatches > 0 ? (wins / totalMatches * 100).toFixed(1) : 0;
    
    res.json({
      userAddress,
      summary: {
        totalMatches,
        wins,
        losses,
        winRate: `${winRate}%`
      },
      recentStats: stats,
      recentReplays: replays
    });
    
  } catch (e) {
    console.error(`[STATS] Exception fetching stats:`, e);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ORDERS (demo only)
app.get("/orders/:id", (req, res) => {
  const id = req.params.id;
  res.json({ order: { id, status: "DELIVERED" }, payments: [], entitlements: [] });
});

app.listen(PORT, () => {
  console.log(`🚀 x402 MCP dev server listening on http://localhost:${PORT}`);
  console.log(`🌐 CORS origin: ${ORIGIN}`);
  console.log(`💰 USDC Token: ${USDC}`);
  console.log(`🏦 Receiver: ${RECEIVER}`);
  console.log(`🔗 RPC URL: ${process.env.RPC_URL || "https://sepolia.base.org"}`);
  console.log(`📊 Supabase: ${supabaseAdmin ? '✅ Connected' : '❌ Not configured'}`);
});
