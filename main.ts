// Pump.fun 6H Paper Sprint 2 — early-crowd rider bot (see strategy.ts).
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
