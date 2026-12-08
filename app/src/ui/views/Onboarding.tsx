/** Create a vault, show the Recovery Kit, unlock, restore. */
import { useState } from 'react';
import { webauthnAvailable } from '../../adapters/account/passkey';
import { type AppConfig, NETWORK_LABEL, type UserSettings } from '../../config';
import type { Hex } from '../../core/bytes';
import {
  type CreateStep,
  createVault,
  forgetThisDevice,
  type Profile,
  restoreWithPasskey,
  restoreWithRecoveryKey,
  unlockWithDevice,
  unlockWithPasskey,
} from '../../vault/onboarding';
import type { VaultSession } from '../../vault/session';
import { needsSmartAccount } from '../../vault/wiring';
import { AppMark, Icon, type IconName } from '../components/icons';
import { Button, Confirm, CopyText, ErrorNotice, Field, FieldRow, Group, Notice, Pad, Progress, ToggleRow } from '../components/ui';
import { go, saveBlob, short, useAction } from '../lib';

const STEP_TEXT: Record<CreateStep, string> = {
  keys: 'Creating your keys on this device…',
  passkey: 'Confirm with your passkey (fingerprint, face or device PIN)…',
  account: 'Setting up your account…',
  publishing: 'Saving the encrypted key backup…',
  done: 'Done',
};

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'shield', title: 'Private by design', text: 'Only fingerprints and encrypted data leave your device. Nobody else can read your files.' },
  { icon: 'passkey', title: 'No passwords, no fees', text: 'Sign in with a passkey: your fingerprint, face or device PIN.' },
  { icon: 'archive', title: 'Yours to take away', text: 'Export everything at any time, with tools that work without Firstheld.' },
];

export function Welcome({
  config,
  settings,
  onCreated,
}: {
  config: AppConfig;
  settings: UserSettings;
  onCreated: (r: { session: VaultSession; recoveryKey: string; warnings: string[] }) => void;
}) {
  const [name, setName] = useState('');
  const [step, setStep] = useState<CreateStep | null>(null);
  const { busy, error, run } = useAction();
  const passkeys = webauthnAvailable();
  const passkeyRequired = needsSmartAccount(config);

  const create = (usePasskey: boolean) =>
    run(async () => {
      const r = await createVault(config, settings, { usePasskey, name: name.trim() }, setStep);
      onCreated(r);
    }).finally(() => setStep(null));

  return (
    <div className="welcome">
      <div className="welcome-head">
        <AppMark size="lg" />
        <h1>Prove what you had, and when.</h1>
        <p className="lead">
          Firstheld records a tamper-proof fingerprint of your documents and can keep an encrypted backup. Everything happens on this device.
        </p>
      </div>

      <ul className="features">
        {FEATURES.map((f) => (
          <li key={f.title} className="feature">
            <Icon name={f.icon} size={34} stroke={1.6} />
            <div>
              <strong>{f.title}</strong>
              <span>{f.text}</span>
            </div>
          </li>
        ))}
      </ul>

      <Group footer="Shown in your passkey manager. Never published.">
        <FieldRow label="Name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Vault name (optional)"
            maxLength={60}
            aria-label="Vault name (optional)"
          />
        </FieldRow>
      </Group>

      <div className="stack-s">
        {step ? <Progress label={STEP_TEXT[step]} /> : null}
        {!passkeys ? <Notice tone="warn">This browser does not support passkeys.</Notice> : null}
        <ErrorNotice error={error} />
        <div className="btn-stack">
          <Button size="lg" block icon="passkey" onClick={() => create(true)} busy={busy} disabled={!passkeys}>
            Create Vault with a Passkey
          </Button>
          {!passkeyRequired ? (
            <Button kind="plain" block onClick={() => create(false)} disabled={busy}>
              Create without passkey (this browser only)
            </Button>
          ) : null}
        </div>
        <p className="footnote center">Next you get a printable Recovery Kit: your way back in if you lose your passkey.</p>
      </div>

      <div className="welcome-links">
        <a href="#/restore">Restore a vault</a>
        <a href="#/verify">Check a proof</a>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Recovery Kit

export function RecoveryKit({
  config,
  address,
  recoveryKey,
  warnings,
  onDone,
}: {
  config: AppConfig;
  address: Hex;
  recoveryKey: string;
  warnings: string[];
  onDone: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [stored, setStored] = useState(false);
  const groups = recoveryKey.split('-');
  const lastGroup = groups.at(-1) ?? '';
  const ok = stored && typed.trim().toUpperCase() === lastGroup;
  const kitText = `FIRSTHELD RECOVERY KIT
======================

Recovery Key:  ${recoveryKey}
Vault ID:      ${address}
Network:       ${NETWORK_LABEL[config.network]}
Created:       ${new Date().toISOString()}

Keep this sheet offline (printed, in a safe place). Anyone holding the Recovery Key and the
Vault ID can open your vault. Firstheld cannot reset or recover it for you.

To restore: open Firstheld > "Restore a vault" > enter the Recovery Key and the Vault ID.
Without Firstheld: an export archive contains tools/firstheld-decrypt.mjs, which decrypts
everything with this Recovery Key alone (Node.js 20+).
`;

  return (
    <div>
      <div className="welcome-head">
        <span className="tile tile-orange tile-xl">
          <Icon name="key" size={34} stroke={1.9} />
        </span>
        <h1>Your Recovery Kit</h1>
        <p className="lead">
          This is the only way back into your vault if you lose your passkey or this device. Nobody else has a copy, and Firstheld cannot reset it.
        </p>
      </div>
      {warnings.map((w) => (
        <div className="group" key={w}>
          <Notice tone="warn">{w}</Notice>
        </div>
      ))}

      <Group header="Recovery Key" footer="Write it down or print it, and keep it somewhere safe and offline.">
        <Pad>
          <div className="key-grid" id="recovery-kit">
            {groups.map((g, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the key's groups are positional
              <div key={i} className="key-chip">
                {g}
                <span aria-hidden>{i + 1}</span>
              </div>
            ))}
          </div>
        </Pad>
        <Pad>
          <div className="row between wrap">
            <span className="footnote">Vault ID</span>
            <CopyText value={address} display={short(address, 8)} />
          </div>
        </Pad>
      </Group>
      <div className="btn-group no-print" style={{ marginBottom: 30 }}>
        <Button kind="secondary" icon="download" onClick={() => saveBlob(new Blob([kitText], { type: 'text/plain' }), 'firstheld-recovery-kit.txt')}>
          Download
        </Button>
        <Button kind="secondary" icon="print" onClick={() => window.print()}>
          Print
        </Button>
      </div>

      <div className="no-print">
        <Group header="Confirm">
          <ToggleRow
            title="I saved the kit somewhere safe"
            subtitle="Printed or stored offline, not only on this device."
            checked={stored}
            onChange={setStored}
          />
          <FieldRow label={`Group ${groups.length}`}>
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              maxLength={4}
              className="mono"
              autoComplete="off"
              placeholder="Type the last group"
              aria-label="Type the last group of your Recovery Key"
            />
          </FieldRow>
        </Group>
        <Button size="lg" block onClick={onDone} disabled={!ok}>
          Open My Vault
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ unlock

export function Unlock({
  config,
  settings,
  profile,
  onUnlocked,
  onForgotten,
}: {
  config: AppConfig;
  settings: UserSettings;
  profile: Profile;
  onUnlocked: (s: VaultSession) => void;
  onForgotten: () => void;
}) {
  const { busy, error, run } = useAction();
  const hasPasskey = !!profile.credential && profile.keyring.entries.some((e) => e.type === 'passkey-prf' && e.id === profile.credential?.id);
  const hasDevice = !!profile.deviceKeyId;
  return (
    <div className="lock-screen">
      <span className="lock-icon">
        <Icon name="lock" size={40} stroke={1.7} />
      </span>
      <h1>Firstheld is locked</h1>
      <p className="muted">Unlock to see your files and proofs.</p>
      <div className="btn-stack">
        {hasPasskey ? (
          <Button
            size="lg"
            block
            icon="passkey"
            busy={busy}
            onClick={() => run(async () => onUnlocked(await unlockWithPasskey(config, settings, profile)))}
          >
            Unlock with Passkey
          </Button>
        ) : null}
        {hasDevice ? (
          <Button
            size="lg"
            block
            kind={hasPasskey ? 'secondary' : 'primary'}
            busy={busy && !hasPasskey}
            disabled={busy}
            onClick={() => run(async () => onUnlocked(await unlockWithDevice(config, settings, profile)))}
          >
            {hasPasskey ? 'Unlock on This Browser' : 'Unlock'}
          </Button>
        ) : null}
        <Button kind="plain" block onClick={() => go('restore')}>
          Use Recovery Key
        </Button>
      </div>
      <ErrorNotice error={error} />
      <p className="footnote" style={{ marginTop: 28 }}>
        Vault {short(profile.address)}
      </p>
      <Confirm
        danger
        confirmLabel="Forget This Browser"
        onConfirm={() =>
          run(async () => {
            await forgetThisDevice(config);
            onForgotten();
          })
        }
        render={(open) => (
          <button type="button" className="link-btn footnote" onClick={open}>
            Not your vault, or done with this browser?
          </button>
        )}
      >
        Removes the vault from this browser only. Your proofs and backups stay where they are; you need your Recovery Kit (or a synced passkey) to
        open them again.
      </Confirm>
    </div>
  );
}

export function Restore({
  config,
  settings,
  profile,
  onUnlocked,
}: {
  config: AppConfig;
  settings: UserSettings;
  profile: Profile | null;
  onUnlocked: (s: VaultSession) => void;
}) {
  const [key, setKey] = useState('');
  const [vaultId, setVaultId] = useState(profile?.address ?? '');
  const { busy, error, run } = useAction();
  const idOk = /^0x[0-9a-fA-F]{40}$/.test(vaultId.trim());
  return (
    <div>
      <a className="back" href="#/">
        <Icon name="chevronLeft" size={22} stroke={2.4} />
        Back
      </a>
      <div className="welcome-head">
        <span className="tile tile-blue tile-xl">
          <Icon name="refresh" size={34} stroke={1.9} />
        </span>
        <h1>Restore Your Vault</h1>
      </div>
      {needsSmartAccount(config) && webauthnAvailable() ? (
        <Group header="With a passkey" footer="Works if your passkey is synced, for example through iCloud Keychain or Google Password Manager.">
          <Pad>
            <Button block icon="passkey" busy={busy} onClick={() => run(async () => onUnlocked(await restoreWithPasskey(config, settings)))}>
              Use My Passkey
            </Button>
          </Pad>
        </Group>
      ) : null}
      <Group header="With your Recovery Kit" footer="The Recovery Key is checked on this device. It is never sent anywhere.">
        <Pad>
          <Field label="Recovery Key" hint="9 groups of 4 characters. Dashes and spaces are optional.">
            <textarea
              className="mono"
              rows={2}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="XXXX-XXXX-…"
            />
          </Field>
          <Field label="Vault ID" hint="Printed on your Recovery Kit.">
            <input className="mono" value={vaultId} onChange={(e) => setVaultId(e.target.value)} placeholder="0x…" spellCheck={false} />
          </Field>
        </Pad>
      </Group>
      <ErrorNotice error={error} />
      <Button
        size="lg"
        block
        busy={busy}
        disabled={!key.trim() || !idOk}
        onClick={() => run(async () => onUnlocked(await restoreWithRecoveryKey(config, settings, key, vaultId.trim() as Hex)))}
      >
        Restore
      </Button>
    </div>
  );
}
