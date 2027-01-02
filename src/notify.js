// Push alerts to your phone through ntfy and/or your own Telegram bot.
import { usd } from './util.js';

const LANES = { alpha: 'Top Alpha score', smart: 'Smart buy', retrace: '.786 retrace', fresh: 'New under 100k' };

export function makeNotifier(env = process.env) {
  // Overridable only to this computer (used by the tests).
  let ntfyHost = 'https://ntfy.sh';
  if (env.NTFY_HOST && ['127.0.0.1', 'localhost'].includes(new URL(env.NTFY_HOST).hostname)) ntfyHost = env.NTFY_HOST;
  const topic = env.NTFY_TOPIC;
  const telegram = env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID;

  // Never log the URL: Telegram's contains the bot token.
  async function post(name, url, body) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (e) {
      console.error(`${name} alert failed: ${e.message}`);
      return false;
    }
  }

  async function send(title, message, click) {
    const sent = [];
    if (topic) sent.push(await post('ntfy', ntfyHost, { topic, title, message, click, priority: 4 }));
    if (telegram) {
      sent.push(await post('Telegram', `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
        { chat_id: env.TELEGRAM_CHAT_ID, text: [title, message, click].filter(Boolean).join('\n'), disable_web_page_preview: true }));
    }
    return sent.length > 0 && sent.every(Boolean);
  }

  const signal = (sig) => (sig.exit ? send(
    `Smart wallets sold: ${sig.symbol}`, `${sig.why.join('\n')}\n${sig.mint}`, `https://gmgn.ai/sol/token/${sig.mint}`,
  ) : send(
    `${sig.highVolume ? '\u2B50 HIGH VOLUME ' : ''}${LANES[sig.lane]}: ${sig.symbol} (${sig.score}/100) ${usd(sig.marketCap)}`,
    `${sig.why.join('\n')}\n${sig.mint}`,
    `https://gmgn.ai/sol/token/${sig.mint}`,
  ));

  return { channels: { ntfy: Boolean(topic), telegram: Boolean(telegram) }, send, signal };
}
