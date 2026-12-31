// GMGN asks for a public key when you create an API key. The private half is
// never saved, so the API key made this way can read data but cannot trade.
import { generateKeyPairSync } from 'node:crypto';

export function keyLink() {
  const { publicKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return `https://gmgn.ai/ai/generateapi?pbk=${encodeURIComponent(publicKey)}`;
}
