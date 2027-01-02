// Runs the backtest questions away from the live app, so its pages and scans stay quick.
import { parentPort, workerData } from 'node:worker_threads';
import { Lab } from './lab.js';

let lab;
parentPort.on('message', async ({ id, q }) => {
  try {
    const query = new URLSearchParams(q);
    if (!lab || query.get('new')) lab = new Lab({ ...workerData, api: null, hold: true });
    parentPort.postMessage({ id, r: { ...(await lab.ask(query)), mb: Math.round(process.memoryUsage().rss / 1e6) } });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
