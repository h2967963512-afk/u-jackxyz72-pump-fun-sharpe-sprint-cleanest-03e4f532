// agent-fun/replay/v2 entry: Clean Sharpe — mean reversion with volatility-targeted
// sizing and tight risk limits (see strategy.ts and README.md).
// Run by the grader as `node /bot/main.ts`; the SDK shim is vendored byte for byte in vendor/.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const onBatch = createStrategy(DEFAULT_PARAMS);

await runBot({ onBatch });
