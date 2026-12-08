/** Storage choice, unlock methods / passkeys, export, account details. */
import { useState } from 'react';
import { webauthnAvailable } from '../../adapters/account/passkey';
import type { ArweaveTurboStorage } from '../../adapters/storage/arweave';
import { NETWORK_LABEL, type StorageChoice, saveSettings } from '../../config';
import type { UnlockMethod } from '../../core/crypto/keyring';
import { buildExport } from '../../vault/export';
import { addPasskey, forgetThisDevice } from '../../vault/onboarding';
import { needsSmartAccount, storageFor } from '../../vault/wiring';
import { type IconName, IconTile, type TileColor } from '../components/icons';
import { InstallRow } from '../components/install';
import {
  Button,
  ChoiceRow,
  Confirm,
  CopyText,
  Disclosure,
  ErrorNotice,
  FieldRow,
  Group,
  KeyValue,
  Notice,
  Pad,
  PageHeader,
  Progress,
  Row,
  Sheet,
  ToggleRow,
} from '../components/ui';
import { saveBlob, short, useAction, useLoad, useVault } from '../lib';

const METHOD: Record<UnlockMethod, { title: string; tile: { name: IconName; color: TileColor } }> = {
  'recovery-key': { title: 'Recovery Key', tile: { name: 'key', color: 'orange' } },
  'passkey-prf': { title: 'Passkey', tile: { name: 'passkey', color: 'blue' } },
  'device-key': { title: 'This Browser', tile: { name: 'phone', color: 'gray' } },
};

const STORAGE: { id: StorageChoice; title: string; text: string; tile: { name: IconName; color: TileColor } }[] = [
  {
    id: 'device',
    title: 'This Browser',
    text: 'Free and private, but lost with the device or when site data is cleared.',
    tile: { name: 'phone', color: 'gray' },
  },
  {
    id: 'arweave',
    title: 'Permanent (Arweave)',
    text: 'Stored forever and can never be deleted. Small files are free; larger ones need storage credit.',
    tile: { name: 'archive', color: 'indigo' },
  },
  {
    id: 'ipfs',
    title: 'IPFS (your Pinata account)',
    text: 'Pinned with your own Pinata account. You can unpin later; copies others made may remain.',
    tile: { name: 'cloud', color: 'teal' },
  },
];

export function SettingsView() {
  const v = useVault();
  const { config, settings, session } = v;
  const [jwt, setJwt] = useState(settings.pinataJwt ?? '');
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [addOpen, setAddOpen] = useState(session.ctx.account.kind === 'recovery-key');
  const ex = useAction();
  const top = useAction();
  const status = useLoad(async () => (session.ctx.storage.status ? session.ctx.storage.status() : null), [session.ctx.storage]);
  const info = session.ctx.ledger.info;
  const acct = session.ctx.account.kind;

  const chooseStorage = (choice: StorageChoice, pinataJwt = settings.pinataJwt) => {
    const next = { storage: choice, ...(pinataJwt ? { pinataJwt } : {}) };
    saveSettings(next);
    v.updateSettings(next);
    session.ctx.storage = storageFor(choice, next, config, session.ctx.keys.vmk);
    v.changed();
  };

  return (
    <div>
      <PageHeader title="Settings" />

      {acct === 'recovery-key' ? (
        <div className="group">
          <Notice tone="warn" title="Signed in with your Recovery Key">
            Add a passkey on this device. Until then, closing this tab means entering the Recovery Key again to record new proofs.
          </Notice>
        </div>
      ) : null}
      {acct === 'read-only' ? (
        <div className="group">
          <Notice tone="warn" title="This browser can read but not record">
            Unlock once with your Recovery Key (Restore), then add a passkey here.
          </Notice>
        </div>
      ) : null}

      <Group
        header="Backups"
        footer={`Applies to new backups. Existing backups stay where they are. Proof-only files are never uploaded.${config.storageOptions.length < STORAGE.length ? ' Other backup options are turned off in this version of the app.' : ''}`}
      >
        {STORAGE.filter((s) => config.storageOptions.includes(s.id)).map((s) => (
          <ChoiceRow
            key={s.id}
            tile={s.tile}
            title={s.title}
            subtitle={s.text}
            selected={settings.storage === s.id}
            onSelect={() => chooseStorage(s.id)}
          />
        ))}
      </Group>

      {settings.storage === 'ipfs' && !config.pinata.presignUrl ? (
        <Group header="Pinata" footer="Stored in this browser only and sent only to Pinata. Use a token limited to file uploads.">
          <FieldRow label="Token">
            <input type="password" value={jwt} onChange={(e) => setJwt(e.target.value)} autoComplete="off" placeholder="Pinata access token (JWT)" />
          </FieldRow>
          <Row tone="accent" title="Save Token" onClick={() => chooseStorage('ipfs', jwt.trim() || undefined)} />
        </Group>
      ) : null}

      {settings.storage === 'arweave' ? (
        <Group header="Permanent storage" footer="Opens the storage provider’s card checkout (ArDrive Turbo) in a new tab.">
          <Row icon="archive" title="Allowance" subtitle={status.loading ? 'Checking…' : (status.data ?? status.error ?? '')} />
          {[5, 20].map((usd) => (
            <Row
              key={usd}
              icon="plus"
              tone="accent"
              title={`Add $${usd} Storage Credit`}
              detail={top.busy ? <span className="spinner" /> : undefined}
              disabled={top.busy}
              onClick={() =>
                top.run(async () => {
                  const url = await (session.ctx.storage as ArweaveTurboStorage).topUpUrl(usd);
                  window.open(url, '_blank', 'noopener');
                })
              }
            />
          ))}
          {top.error ? (
            <Pad>
              <ErrorNotice error={top.error} />
            </Pad>
          ) : null}
        </Group>
      ) : null}

      <Group header="Ways to unlock" footer="Your Recovery Key works on any device. Keep at least two ways to unlock.">
        {session.ctx.keyring.entries.map((e) => (
          <Row
            key={`${e.type}:${e.id}`}
            tile={METHOD[e.type].tile}
            title={METHOD[e.type].title}
            subtitle={e.label && e.type !== 'device-key' && e.label !== 'Passkey' ? e.label : undefined}
            detail={e.type === 'device-key' ? 'Only here' : 'Any device'}
          />
        ))}
        {webauthnAvailable() ? (
          <Row icon="plus" tone="accent" title="Add a Passkey…" onClick={() => setAddOpen(true)} disabled={acct === 'read-only'} />
        ) : null}
      </Group>
      {warnings.map((w) => (
        <div className="group" key={w}>
          <Notice tone="warn">{w}</Notice>
        </div>
      ))}

      <Group
        header="Your data"
        footer="One archive with your encrypted files, every proof, and two small tools that decrypt and check everything without Firstheld. Its proof files list file names in readable form: store it like the documents themselves."
      >
        <Row
          icon="archive"
          tone="accent"
          title="Export Everything"
          detail={ex.busy ? <span className="spinner" /> : undefined}
          disabled={ex.busy}
          onClick={() =>
            ex
              .run(async () => {
                const r = await buildExport(session, setExportMsg);
                setWarnings(r.warnings);
                saveBlob(r.blob, `firstheld-export-${new Date().toISOString().slice(0, 10)}.zip`);
              })
              .finally(() => setExportMsg(null))
          }
        />
        {(ex.busy && exportMsg) || ex.error ? (
          <Pad>
            {ex.busy && exportMsg ? <Progress label={exportMsg} /> : null}
            <ErrorNotice error={ex.error} />
          </Pad>
        ) : null}
      </Group>

      <Group header="App">
        <InstallRow />
      </Group>

      <Group header="This vault">
        <Row title="Vault ID" detail={<CopyText value={session.address} display={short(session.address)} />} />
        <Row title="Network" detail={NETWORK_LABEL[config.network]} />
        <Disclosure title="Technical details">
          <KeyValue
            rows={[
              ['Ledger', `${info.name} (chain ${info.chainId})`],
              ['Proof registry', <CopyText key="registry" value={info.proofRegistry} display={short(info.proofRegistry)} />],
              ['Account type', acct],
              ['Backups', session.ctx.storage.info.label],
            ]}
          />
        </Disclosure>
      </Group>

      <Group>
        <Row icon="lock" tone="accent" title="Lock Now" onClick={v.lock} />
        <Confirm
          danger
          confirmLabel="Forget This Browser"
          onConfirm={async () => {
            await forgetThisDevice(config);
            v.lock();
            location.hash = '#/';
            location.reload();
          }}
          render={(open) => <Row icon="trash" tone="danger" title="Forget This Browser" onClick={open} />}
        >
          Removes the vault from this browser. You will need your Recovery Kit or a synced passkey to open it again.
          {config.network === 'demo' ? ' In demo mode, the demo records stay in this browser’s storage.' : ''}
        </Confirm>
      </Group>

      {addOpen ? <AddPasskeySheet onClose={() => setAddOpen(false)} onWarnings={setWarnings} /> : null}
    </div>
  );
}

function AddPasskeySheet({ onClose, onWarnings }: { onClose: () => void; onWarnings: (w: string[]) => void }) {
  const v = useVault();
  const { config, settings, session } = v;
  const [name, setName] = useState('');
  const [removeOthers, setRemoveOthers] = useState(session.ctx.account.kind === 'recovery-key');
  const pk = useAction();
  return (
    <Sheet title="Add a Passkey" onClose={pk.busy ? () => {} : onClose}>
      <div className="sheet-hero">
        <IconTile name="passkey" color="blue" size="xl" />
        <p className="muted">A passkey unlocks your vault with your fingerprint, face or device PIN.</p>
      </div>
      <Group footer="For example the device it lives on.">
        <FieldRow label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. Work laptop" />
        </FieldRow>
      </Group>
      <Group
        footer={`Use this if a device was lost or stolen${needsSmartAccount(config) ? ': it can no longer act for your account' : ''}. Your Recovery Key keeps working.`}
      >
        <ToggleRow title="Remove all other passkeys" checked={removeOthers} onChange={setRemoveOthers} />
      </Group>
      <ErrorNotice error={pk.error} />
      <Button
        size="lg"
        block
        icon="passkey"
        busy={pk.busy}
        disabled={session.ctx.account.kind === 'read-only'}
        onClick={() =>
          pk.run(async () => {
            const r = await addPasskey(config, settings, session, { name: name.trim(), removeOthers });
            onWarnings(r.warnings);
            v.replaceSession(r.session);
            onClose();
          })
        }
      >
        Create Passkey
      </Button>
    </Sheet>
  );
}
