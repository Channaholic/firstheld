/**
 * Accounts for modes without a smart account.
 *  - DemoAccount: address only; the simulated ledger records it as sender.
 *  - DevKeyAccount: local anvil chain only. Funds itself from anvil's faucet RPC and sends
 *    plain transactions. Refuses to run on any chain other than 31337.
 */
import { type Chain, createTestClient, createWalletClient, http, parseEther, publicActions } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from '../../core/bytes';
import type { AccountAdapter, Call, TxResult } from '../types';

export class DemoAccount implements AccountAdapter {
  readonly kind = 'demo-key' as const;
  constructor(readonly address: Hex) {}
  async sendCalls(): Promise<TxResult> {
    throw new Error('Demo account cannot send transactions (simulated ledger)');
  }
}

export class DevKeyAccount implements AccountAdapter {
  readonly kind = 'dev-key' as const;
  readonly address: Hex;
  private funded = false;
  private readonly wallet;
  private readonly test;

  constructor(privateKey: Hex, chain: Chain, rpcUrl: string) {
    if (chain.id !== 31337) throw new Error('DevKeyAccount is for the local development chain only');
    const account = privateKeyToAccount(privateKey);
    this.address = account.address as Hex;
    this.wallet = createWalletClient({ account, chain, transport: http(rpcUrl) }).extend(publicActions);
    this.test = createTestClient({ chain, mode: 'anvil', transport: http(rpcUrl) });
  }

  private async ensureFunds() {
    if (this.funded) return;
    const bal = await this.wallet.getBalance({ address: this.address });
    if (bal < parseEther('1')) await this.test.setBalance({ address: this.address, value: parseEther('100') });
    this.funded = true;
  }

  async sendCalls(calls: Call[]): Promise<TxResult> {
    await this.ensureFunds();
    let last: Hex | undefined;
    for (const c of calls) {
      const hash = await this.wallet.sendTransaction({ to: c.to, data: c.data, chain: this.wallet.chain });
      const receipt = await this.wallet.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`Transaction reverted (${hash})`);
      last = hash as Hex;
    }
    return { txHash: last! };
  }
}

/** Files can be read and exported, but nothing new can be recorded (no signer on this device). */
export class ReadOnlyAccount implements AccountAdapter {
  readonly kind = 'read-only' as const;
  constructor(readonly address: Hex) {}
  async sendCalls(): Promise<TxResult> {
    throw new Error('This device can open your files but cannot record anything yet. Add a passkey in Settings, or unlock with your Recovery Key.');
  }
}
