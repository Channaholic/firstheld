/**
 * ZK passport/ID verification with ZKPassport (@zkpassport/sdk 0.22.1, pinned).
 *
 * Flow: QR code / deep link → user scans their document's NFC chip in the ZKPassport app →
 * proofs come back over an end-to-end-encrypted bridge → verified locally in the browser
 * (verifierMode "local") → re-verified on-chain by ZKPassportIdentityVerifier (Base mainnet),
 * which pins domain/scope, nullifier type, chip-signed method and the bound account.
 *
 * Nothing personal is disclosed: the request only binds the proof to the smart account and
 * chain. The nullifier is per document and per (domain, scope).
 * STATUS: implemented against SDK 0.22.1 types; needs a real document + the mobile app, so it
 * is not exercised in automated tests.
 */
import { encodeAbiParameters } from 'viem';
import type { Hex } from '../../core/bytes';
import type { IdentityAdapter, IdentityProgress, IdentityResult } from '../types';

export interface ZkPassportConfig {
  /** canonical app domain — baked into the nullifier and the on-chain verifier */
  domain: string;
  scope: string;
  chain: 'base' | 'ethereum_sepolia' | 'ethereum';
  rpcUrl?: string;
  /** SALTED (recommended; needs face match) or NON_SALTED (re-computable by chip-data holders) */
  nullifier: 'salted' | 'non-salted';
  devMode?: boolean;
  logoUrl?: string;
}

const PARAMS_TYPE = [
  {
    type: 'tuple',
    components: [
      { name: 'version', type: 'bytes32' },
      {
        name: 'proofVerificationData',
        type: 'tuple',
        components: [
          { name: 'vkeyHash', type: 'bytes32' },
          { name: 'proof', type: 'bytes' },
          { name: 'publicInputs', type: 'bytes32[]' },
        ],
      },
      { name: 'committedInputs', type: 'bytes' },
      {
        name: 'serviceConfig',
        type: 'tuple',
        components: [
          { name: 'validityPeriodInSeconds', type: 'uint256' },
          { name: 'domain', type: 'string' },
          { name: 'scope', type: 'string' },
          { name: 'devMode', type: 'bool' },
        ],
      },
    ],
  },
] as const;

export class ZkPassportIdentity implements IdentityAdapter {
  readonly id = 'zkpassport' as const;
  readonly label = 'Passport or ID card (ZKPassport app)';
  readonly disclosures = [
    'Your document data stays on your phone; only a zero-knowledge proof is shared.',
    'Proof requests and results travel through ZKPassport’s end-to-end-encrypted relay (it can see network metadata such as your IP address and timing).',
    'The final proof is compressed by ZKPassport’s cloud service so the public ledger can check it (it receives the proof, not your document data).',
    'German ID cards (Personalausweis) are only partially supported — a passport works best.',
  ];

  constructor(private readonly cfg: ZkPassportConfig) {}

  async start(account: Hex, onProgress: (p: IdentityProgress) => void, signal?: AbortSignal): Promise<IdentityResult> {
    const { ZKPassport, NullifierType } = await import('@zkpassport/sdk');
    const zk = new ZKPassport(this.cfg.domain);
    const uniqueIdentifierType = this.cfg.nullifier === 'salted' ? NullifierType.SALTED : NullifierType.NON_SALTED;
    const config = this.cfg.rpcUrl ? { rpcUrl: this.cfg.rpcUrl } : undefined;

    const builder = await zk.request({
      name: 'Firstheld',
      logo: this.cfg.logoUrl ?? `https://${this.cfg.domain}/icon.png`,
      purpose: 'Link a verified document to your vault. No name, number or photo is shared.',
      scope: this.cfg.scope,
      mode: 'compressed-evm',
      uniqueIdentifierType,
      devMode: !!this.cfg.devMode,
      verifierMode: 'local',
      ...(config ? { config } : {}),
    });
    let b = builder.bind('user_address', account).bind('chain', this.cfg.chain);
    if (this.cfg.nullifier === 'salted') b = (b as typeof b & { facematch: (m: string) => typeof b }).facematch('strict');
    const req = b.done();

    onProgress({ stage: 'waiting-for-scan', url: req.url });
    req.onRequestReceived(() => onProgress({ stage: 'scanned' }));
    req.onGeneratingProof(() => onProgress({ stage: 'generating-proof' }));

    const success = await new Promise<{ proofs: unknown[]; result: unknown }>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('Cancelled')));
      req.onSuccess((r) => resolve(r as { proofs: unknown[]; result: unknown }));
      req.onReject(() => reject(new Error('The request was declined in the app')));
      req.onError((e: unknown) => reject(new Error(typeof e === 'string' ? e : 'Identity verification failed')));
    });

    onProgress({ stage: 'verifying' });
    const verification = await zk.verify({
      proofs: success.proofs as never,
      queryResult: success.result as never,
      scope: this.cfg.scope,
      devMode: !!this.cfg.devMode,
      uniqueIdentifierType,
      verifierMode: 'local',
      ...(config ? { config } : {}),
    } as never);
    if (!verification.verified || !verification.uniqueIdentifier) throw new Error('Proof did not verify');

    const evmProof = (success.proofs as { name?: string }[]).find((p) => p.name?.startsWith('outer_evm'));
    if (!evmProof) throw new Error('The identity app returned no proof that the public ledger can check. Please try again.');
    const p = zk.getSolidityVerifierParameters({
      proof: evmProof as never,
      scope: this.cfg.scope,
      devMode: !!this.cfg.devMode,
    }) as {
      version: Hex;
      proofVerificationData: { vkeyHash: Hex; proof: Hex; publicInputs: Hex[] };
      committedInputs: Hex;
      serviceConfig: { validityPeriodInSeconds: number; domain: string; scope: string; devMode: boolean };
    };
    const chainProof = encodeAbiParameters(PARAMS_TYPE, [
      {
        version: p.version,
        proofVerificationData: p.proofVerificationData,
        committedInputs: p.committedInputs,
        serviceConfig: {
          validityPeriodInSeconds: BigInt(p.serviceConfig.validityPeriodInSeconds),
          domain: p.serviceConfig.domain,
          scope: p.serviceConfig.scope,
          devMode: p.serviceConfig.devMode,
        },
      },
    ]) as Hex;
    onProgress({ stage: 'done' });
    const uid = BigInt(verification.uniqueIdentifier);
    return {
      disclosed: { documentType: 'passport or ID card' },
      chainProof,
      nullifier: `0x${uid.toString(16).padStart(64, '0')}` as Hex,
    };
  }
}
