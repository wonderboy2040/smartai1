// ============================================================
// test/bandwidthFixes.test.ts — Render free-tier bandwidth audit
// ------------------------------------------------------------
// Regression tests covering all major auto-egress & background-churn fixes:
//   1. liveStream SSE hidden-tab park (20s grace) + visible-tab reconnect
//   2. cxSpotWs stable `timestamp` on unchanged prices (ETag 304 stability)
//   3. coindcxOrders.getPositionsWithPnl() skips CoinDCX ticker fetch when flat
//   4. reversalEngine.hasReversalWaiting() returns false on empty journal
//   5. Static guards across server routes, SSE keepalives, pollers, SW & widget
// ============================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  readyState = 0;
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener() {}
  close() {
    if (!this.closed) {
      this.closed = true;
      this.readyState = 2;
    }
  }
}

describe('liveStream — hidden-tab park & visibility reconnect', () => {
  let hidden = false;
  let disconnect: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    hidden = false;
    vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  });

  afterEach(() => {
    disconnect?.();
    disconnect = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    try { delete (document as any).hidden; } catch {}
  });

  const setHidden = (next: boolean) => {
    hidden = next;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('parks SSE after 20s hidden and reconnects when visible again', async () => {
    const { connectLiveStream } = await import('../src/utils/liveStream');
    const onTick = vi.fn();
    const onStatus = vi.fn();

    disconnect = connectLiveStream({
      inSymbols: ['RELIANCE'], usSymbols: [], cryptoSymbols: ['BTC'],
      onTick, onStatus,
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0].closed).toBe(false);

    // Quick tab switch (<20s) keeps stream warm
    setHidden(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeEventSource.instances[0].closed).toBe(false);

    // Staying hidden >= 20s closes stream & downgrades status
    await vi.advanceTimersByTimeAsync(10_500);
    expect(FakeEventSource.instances[0].closed).toBe(true);
    expect(onStatus).toHaveBeenLastCalledWith({});

    // Returning to tab reconnects cleanly
    setHidden(false);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[1].closed).toBe(false);
  });

  it('skips opening SSE if tab starts hidden, connecting only when visible', async () => {
    const { connectLiveStream } = await import('../src/utils/liveStream');
    hidden = true;
    disconnect = connectLiveStream({
      inSymbols: ['NIFTY'], usSymbols: [], cryptoSymbols: [],
      onTick: vi.fn(), onStatus: vi.fn(),
    });
    expect(FakeEventSource.instances).toHaveLength(0);

    setHidden(false);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe('cxSpotWs — ETag-friendly stable timestamp when prices do not move', () => {
  it('keeps timestamp constant on identical prices and bumps only when price changes', async () => {
    vi.resetModules();
    const spot = await import('../server/ai/cxSpotWs.js');
    spot._resetSpotWsForTest();
    spot._setSpotWsEnabledForTest(true);
    let now = 1_000_000;
    spot._setSpotWsNowForTest(() => now);

    const sockets: any[] = [];
    spot._setSpotWsFactoryForTest((url: string) => {
      const listeners = new Map<string, Array<(arg?: unknown) => void>>();
      const ws = {
        url, readyState: 1, sent: [] as string[], closed: false,
        on: (ev: string, fn: (arg?: unknown) => void) => {
          (listeners.get(ev) || listeners.set(ev, []).get(ev)!).push(fn);
        },
        removeAllListeners: () => listeners.clear(),
        send: (f: string) => {
          ws.sent.push(f);
          if (f === '40') listeners.get('message')?.forEach(fn => fn('40{"sid":"s1"}'));
        },
        close: () => { ws.closed = true; },
        terminate: () => { ws.closed = true; },
        serverMessage: (frame: string) => listeners.get('message')?.forEach(fn => fn(frame)),
      };
      setTimeout(() => {
        listeners.get('open')?.forEach(fn => fn());
        listeners.get('message')?.forEach(fn => fn('0{"sid":"s","pingInterval":45000,"pingTimeout":60000}'));
      }, 0);
      sockets.push(ws);
      return ws as any;
    });

    try {
      spot.spotWsDemand();
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      const sock = sockets[0];
      await vi.waitFor(() => expect(sock.sent.filter((f: string) => f.startsWith('42["join"'))).toHaveLength(2));

      const frame = (price: number) =>
        `42["currentPrices@spot#update",${JSON.stringify({ event: 'currentPrices@spot#update', data: JSON.stringify({ pr: 'SPOT', prices: { BTCINR: price } }) })}]`;

      sock.serverMessage(frame(6000000));
      const ts1 = spot.spotWsTickerArray().find((t: any) => t.market === 'BTCINR')?.timestamp;
      expect(ts1).toBe(1_000_000);

      // Identical price at a later heartbeat keeps `timestamp` stable for ETag 304
      now = 1_005_000;
      sock.serverMessage(frame(6000000));
      const ts2 = spot.spotWsTickerArray().find((t: any) => t.market === 'BTCINR')?.timestamp;
      expect(ts2).toBe(1_000_000);

      // Changed price bumps `timestamp`
      now = 1_008_000;
      sock.serverMessage(frame(6005000));
      const ts3 = spot.spotWsTickerArray().find((t: any) => t.market === 'BTCINR')?.timestamp;
      expect(ts3).toBe(1_008_000);
    } finally {
      spot._setSpotWsFactoryForTest(null);
      spot._setSpotWsNowForTest(null);
      spot._resetSpotWsForTest();
    }
  });
});

describe('Idle server guards — zero ticker/network churn when positions are flat', () => {
  it('getPositionsWithPnl skips fetchCoinDcxTickers when book has no open crypto positions', async () => {
    vi.resetModules();
    const fetchTickersSpy = vi.fn(async () => []);
    const storeMem = new Map<string, unknown>();
    vi.doMock('../server/cryptoStream.js', () => ({ fetchCoinDcxTickers: fetchTickersSpy }));
    vi.doMock('../server/lib/store.js', () => ({
      loadJSON: (f: string, def: unknown) => (storeMem.has(f) ? storeMem.get(f) : def),
      saveJSON: (f: string, val: unknown) => { storeMem.set(f, val); return true; },
    }));
    const orders = await import('../server/ai/coindcxOrders.js');
    orders.__setJournalForTests({ entries: [], positions: [] });
    await orders.getPositionsWithPnl();
    expect(fetchTickersSpy).not.toHaveBeenCalled();

    orders.__setJournalForTests({
      entries: [],
      positions: [{ id: 'c1', pair: 'BTCINR', market: 'CRYPTO', side: 'LONG', mode: 'paper', qty: 0.01, entryPrice: 6000000, status: 'OPEN', openedAt: 1 }],
    });
    await orders.getPositionsWithPnl();
    expect(fetchTickersSpy).toHaveBeenCalledTimes(1);
    vi.doUnmock('../server/cryptoStream.js');
    vi.doUnmock('../server/lib/store.js');
  });

  it('hasReversalWaiting returns false for empty journal', async () => {
    const rev = await import('../server/ai/reversalEngine.js');
    rev.__resetReversalForTests();
    const cfg = rev.loadReversalConfig({ reversalEnabled: true });
    expect(rev.hasReversalWaiting({ entries: [], positions: [] }, cfg)).toBe(false);
  });
});

describe('Static bandwidth & egress regression guards', () => {
  it('boot warmup is opt-in and backup alerter yields when instant push is enabled', () => {
    const routesSrc = readText('server/ai/routes.js');
    expect(routesSrc).toMatch(/process\.env\.WARM_ON_BOOT === '1'/);
    expect(routesSrc).toMatch(/const alerter = instantPushEnabled\(\)/);
  });

  it('/api/stream keepalive uses : ping and dead-tick suppression does not overwrite prev price', () => {
    const indexSrc = readText('server/index.js');
    expect(indexSrc).toContain("_sseWrite(': ping\\n\\n')");
    expect(indexSrc).not.toContain('lastSent[key] = { at: now, price }; // refresh the clock');
    // /api/forex uses Cache-Control: no-cache for ETag 304
    expect(indexSrc).toMatch(/app\.get\('\/api\/forex'[\s\S]*?'Cache-Control', 'no-cache'/);
  });

  it('intraday/stream parks silently when zero clients and zero active paper/tracked positions exist', () => {
    const streamSrc = readText('server/intraday/stream.js');
    expect(streamSrc).toContain('if (_clients.size === 0 && !hasActiveWork)');
    expect(streamSrc).toContain("write(': ping\\n\\n')");
  });

  it('all frontend, SW, and widget /api/crypto-prices callers slice via ?symbols= without ?t= cache-busters', () => {
    expect(readText('src/components/NeuralChat.tsx')).toContain('/api/crypto-prices?symbols=BTC,ETH,SOL');
    expect(readText('src/utils/superintelligenceEngine.ts')).toContain('/api/crypto-prices?symbols=BTC,ETH');
    const apiSrc = readText('src/utils/api.ts');
    expect(apiSrc).toContain('?symbols=${encodeURIComponent(clean.join(\',\'))}');
    const swSrc = readText('public/sw.js');
    expect(swSrc).toContain('/api/crypto-prices?symbols=');
    expect(swSrc).not.toContain('/api/crypto-prices?t=');
    expect(swSrc).not.toContain('/api/forex?t=');
    const widgetSrc = readText('public/widget.html');
    expect(widgetSrc).toContain('/api/crypto-prices?symbols=');
    expect(widgetSrc).not.toContain("'/api/crypto-prices?t='");
    expect(widgetSrc).not.toContain("'/api/forex?t='");
    expect(widgetSrc).toContain('if (document.hidden) return;');
  });

  it('telegram-bot avoids 1m/2m/3m 24x7 polling crons and removes Date.now cache-busters on forex', () => {
    const botSrc = readText('telegram-bot/bot.mjs');
    expect(botSrc).not.toContain("cron.schedule('0 */1 * * * *'");
    expect(botSrc).not.toContain("cron.schedule('*/2 * * * *', refreshForex)");
    expect(botSrc).not.toContain("cron.schedule('*/3 * * * *', refreshIntel)");
    const mktSrc = readText('telegram-bot/market.mjs');
    expect(mktSrc).not.toContain('USD-INR?t=');
    expect(mktSrc).not.toContain('latest/USD?t=');
  });
});
