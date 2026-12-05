# Trading limits for an AI agent (Trade Guard policy)

An AI agent that trades from its own wallet asks Presign before it signs (MCP tool `presign_verify_transaction`, or
`POST /api/transaction/analyze`) and obeys the `gate` it gets back: sign only on `no_known_risk`. The risk rules rate
what the transaction does. A team policy adds the operator's own limits, which a prompt-injected agent cannot change:
the MCP server reads the policy from `PRESIGN_POLICY_FILE`, a file the operator writes, not from the agent's request.

## The policy file

```json
{
  "version": 1,
  "name": "Trading agent",
  "severity": "HIGH",
  "forbidDurableNonce": true,
  "trading": {
    "venues": ["jupiter-perps", "jupiter-prediction"],
    "perpMarkets": ["SOL", "ETH", "BTC"],
    "maxLeverage": 5,
    "maxPerpSizeUsd": "5000",
    "maxStakeUsd": "1000",
    "requirePriceLimit": true,
    "maxIntegratorFeeBps": 100
  }
}
```

```bash
PRESIGN_API_URL=http://localhost:3000 PRESIGN_POLICY_FILE=trading-agent-policy.json npm run mcp
```

Every field is optional; a rule that is not in the file is not checked. The file is validated by the API on every call
(`policySchema` in `lib/policy/schema.ts`).

| Field | What it limits | How it is checked |
|---|---|---|
| `venues` | Where orders may go | Each order's venue. |
| `perpMarkets` | Jupiter Perps markets a position may be opened or grown in | The market of the custody the order names. Closing and TP/SL orders are not limited. |
| `maxLeverage` | Leverage an order opens with (at most one decimal) | Size ÷ what the order puts in. USDC, USDT and JupUSD count at $1, so the result is the leverage before fees. SOL put into a SOL long is valued at the order's own worst price: above the limit is a violation, below it is unverifiable, because a lower fill price means higher leverage. A decrease or TP/SL that takes collateral out of a position without closing it raises that position's leverage, which the transaction does not show: unverifiable. So is a change to a decrease or TP/SL placed earlier. |
| `maxPerpSizeUsd` | Position size one Jupiter Perps order adds | The size field of the order. |
| `maxStakeUsd` | Money one order puts in | Stablecoins exactly; SOL at the order's worst price (an upper bound). A prediction bet's deposit in JupUSD. |
| `requirePriceLimit` | Market orders without a usable price limit | Jupiter Perps market opens and closes whose slippage limit accepts any price (u64::MAX, 0) or a price more than 10% worse than the market price published within 120 s of the order: the one the transaction carries signed by Pyth (a Pyth Lazer update), else, for a transaction about to be signed, the price in Jupiter's own oracle account (Doves) read at analysis. A limit with no current price to compare it with is unverifiable. Prediction buys whose limit is $1 or more per contract (a contract pays at most $1). |
| `maxIntegratorFeeBps` | The cut a front end takes from a prediction order | The integrator fee the order names. |

## What the agent gets back

- A broken limit becomes a signal `POLICY_trading…` at the policy's `severity` (HIGH by default): the gate is `block`.
- A limit that could not be checked becomes `POLICY_UNVERIFIED_trading…` at MEDIUM: the gate is
  `require_human_review`. That happens when the order's bytes do not give the number the rule needs, and for every
  trading rule when an order could be hidden from the decoder: a Jupiter venue call Presign could not decode, or a call
  into another program whose own calls are unknown because the transaction could not be simulated.
- The findings name instruction indexes, markets, addresses and amounts only. Text an order carries (a prediction
  market id) is never repeated in them.

Example: an agent allowed $10 per bet is talked into a $15 prediction bet. The risk rules alone rate the real mainnet
order `no_known_risk`; with the policy the gate is `block` (`POLICY_tradingMaxStakeUsd`, HIGH). Tests:
`tests/unit/policy-trading.test.ts`, `tests/unit/policy-trading-pipeline.test.ts`.

## Limits of this check

- Only Jupiter Perps and Jupiter Prediction orders are decoded. An order on another venue is not an order to these
  rules: the risk rules see an unknown program and its token movements. `venues` limits the decoded venues; it does not
  forbid other programs.
- Every order in the transaction counts, whoever owns it.
- A perps price limit is compared with the market price at the time of analysis (an executed transaction: its block time): the signed Pyth price, else, before signing, the price in Jupiter's oracle account. That account holds the price the venue fills at, not an independent one, and it can move before the order executes. An executed order with no signed price stays unverifiable: the account no longer shows the price it ran at. A transaction with a durable nonce can execute at any later time, so its limits are unverifiable; so are those of orders in a multisig proposal or a scheduled Guard action, whose signed prices nothing verifies.
- Leverage and money in are per order. A policy does not add up the position an agent built over earlier
  transactions.
- Presign advises and the gate tells the agent what to do; it does not hold the agent's key. An agent that signs
  without asking, or against the gate, is not stopped by this policy.
