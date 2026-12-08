/** One proof: what it shows, PDF signatures, backup, sharing, key rotation, folder entries. */
import { type ReactNode, useState } from 'react';
import type { Hex } from '../../core/bytes';
import { STATEMENT } from '../../core/proof/bundle';
import type { BatchManifest, VaultFile } from '../../vault/session';
import { Icon, IconTile } from '../components/icons';
import { PdfSummaryView } from '../components/proof';
import {
  Badge,
  Button,
  Confirm,
  CopyText,
  Disclosure,
  ErrorNotice,
  Group,
  KeyValue,
  Notice,
  Pad,
  Progress,
  Row,
  Segmented,
  useFilePicker,
} from '../components/ui';
import { fmtBytes, fmtDate, fmtTime, fmtUtc, safeFileName, saveBlob, saveJson, short, useAction, useLoad, useVault } from '../lib';
import { fileTile, storageExplainer } from './Files';

const EXPIRY = [
  { label: '1 hour', value: 3600 },
  { label: '1 day', value: 86_400 },
  { label: '1 week', value: 7 * 86_400 },
  { label: '30 days', value: 30 * 86_400 },
  { label: 'Never', value: 0 },
];

export function FileDetail({ commitment }: { commitment: Hex }) {
  const { session, version, changed } = useVault();
  const file = useLoad(() => session.loadFile(commitment), [commitment, session, version]);

  if (file.loading && !file.data) return <Progress label="Loading proof…" />;
  if (file.error || !file.data) return <Notice tone="error">{file.error ?? 'Not found'}</Notice>;
  const vf = file.data;
  const meta = vf.meta;
  const info = session.ctx.ledger.info;
  const tile = fileTile(vf);

  return (
    <div>
      <a className="back" href="#/files">
        <Icon name="chevronLeft" size={22} stroke={2.4} />
        Files
      </a>

      <Group footer="This shows that you had exactly this file no later than the time above. It does not show who wrote it or that its content is true.">
        <div className="hero-card">
          <IconTile name={tile.name} color={tile.color} size="xl" />
          <h1>{meta ? meta.name : 'Proof'}</h1>
          <span className="status-pill">
            <Icon name="shield" size={18} stroke={2.2} />
            Proven
          </span>
          <p className="muted">
            Recorded {fmtTime(vf.record.timestamp)}
            {meta && meta.kind === 'file' ? ` · ${fmtBytes(meta.size)}` : ''}
          </p>
        </div>
      </Group>
      {!meta ? (
        <div className="group">
          <Notice tone="error">The details of this proof could not be decrypted{vf.error ? `: ${vf.error}` : ''}.</Notice>
        </div>
      ) : null}

      {meta?.kind === 'file' ? <ProofActions vf={vf} /> : null}

      {meta?.note || meta?.tags.length ? (
        <Group header="Notes">
          {meta.note ? <Row title={meta.note} /> : null}
          {meta.tags.length ? (
            <Row title="Tags">
              <span className="tags">
                {meta.tags.map((t) => (
                  <Badge key={t}>{t}</Badge>
                ))}
              </span>
            </Row>
          ) : null}
        </Group>
      ) : null}

      {meta?.storage ? <Backup vf={vf} onChanged={changed} /> : null}

      {meta?.pdf ? (
        <Group header="PDF signatures">
          <Pad>
            <PdfSummaryView
              pdf={meta.pdf}
              reportedBy="Checked by your software when the proof was made. The signatures were made by others; your proof only shows you held this exact file."
            />
          </Pad>
        </Group>
      ) : null}

      {meta?.kind === 'batch' ? <FolderEntries vf={vf} /> : null}

      <Group>
        <Disclosure title="Technical details">
          <p className="footnote">{STATEMENT}</p>
          <KeyValue
            rows={[
              ['Recorded (UTC)', fmtUtc(vf.record.timestamp)],
              ['Fingerprint (SHA-256)', meta ? <CopyText key="fp" value={meta.fileHash} display={short(meta.fileHash, 12)} /> : '—'],
              ['Recorded by', <CopyText key="owner" value={vf.record.owner} display={`${short(vf.record.owner)} (your vault)`} />],
              ['Ledger', info.name + (info.testnet ? ' (test network, not for evidence)' : '')],
              ...(vf.txHash && info.explorerTx
                ? ([
                    [
                      'Public record',
                      <a key="tx" href={info.explorerTx(vf.txHash)} target="_blank" rel="noreferrer noopener">
                        Open in public explorer ↗
                      </a>,
                    ],
                  ] as [string, ReactNode][])
                : []),
              ...(meta?.storage
                ? ([['Backup reference', <CopyText key="ref" value={meta.storage.ref} display={short(meta.storage.ref, 12)} />]] as [
                    string,
                    ReactNode,
                  ][])
                : []),
            ]}
          />
        </Disclosure>
      </Group>
    </div>
  );
}

function ProofActions({ vf }: { vf: VaultFile }) {
  const { session } = useVault();
  const [match, setMatch] = useState<{ name: string; ok: boolean } | null>(null);
  const { error, run } = useAction();
  const name = vf.meta?.name ?? 'file';
  const pick = useFilePicker(([f]) => f && run(async () => setMatch({ name: f.name, ok: await session.matchesLocalCopy(vf, f) })), {
    multiple: false,
  });
  return (
    <Group header="Proof" footer="Give the proof file to anyone together with the original. They can check both, with or without Firstheld.">
      <Row
        icon="download"
        tone="accent"
        title="Download Proof File"
        onClick={() => saveJson(session.proofBundle(vf), `${safeFileName(name)}.proof.json`)}
      />
      <Row icon="scan" tone="accent" title="Check a Copy…" subtitle="See whether a file is exactly this one" onClick={pick} />
      {match ? (
        <Pad>
          <Notice tone={match.ok ? 'ok' : 'warn'}>
            {match.ok
              ? `“${match.name}” is exactly the proven file.`
              : `“${match.name}” is different from the proven file (even a single changed byte shows up here).`}
          </Notice>
        </Pad>
      ) : null}
      {error ? (
        <Pad>
          <ErrorNotice error={error} />
        </Pad>
      ) : null}
    </Group>
  );
}

function Backup({ vf, onChanged }: { vf: VaultFile; onChanged: () => void }) {
  const { session } = useVault();
  const s = vf.meta!.storage!;
  const [expiry, setExpiry] = useState(7 * 86_400);
  const [link, setLink] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const dl = useAction();
  const sh = useAction();
  const rot = useAction();
  const shares = useLoad(async () => (await session.listShares()).filter((x) => x.commitment === vf.commitment), [vf, link]);
  const provider = session.ctx.storageForRef(s.ref).info;
  const active = (shares.data ?? []).filter((x) => x.active).length;

  return (
    <>
      <Group header="Backup" footer={storageExplainer(provider)}>
        <Row icon="cloud" title="Saved in" detail={provider.label} />
        <Row icon="lock" title="Encrypted size" detail={fmtBytes(s.cipherSize)} />
        <Row
          icon="download"
          tone="accent"
          title="Download Original"
          detail={dl.busy ? <span className="spinner" /> : undefined}
          onClick={() => dl.run(async () => saveBlob(await session.decrypt(vf), vf.meta!.name))}
        />
        {dl.error ? (
          <Pad>
            <ErrorNotice error={dl.error} />
          </Pad>
        ) : null}
      </Group>

      <Group
        header="Share"
        footer="The link contains the key for this one file. Anyone with the link can open it until it expires or you revoke it. Revoking cannot take back a copy someone already downloaded."
      >
        <Pad>
          <p className="footnote">Link expires after</p>
          <Segmented label="Link expiry" options={EXPIRY} value={expiry} onChange={setExpiry} />
          <Button
            kind="secondary"
            block
            icon="link"
            busy={sh.busy}
            onClick={() =>
              sh.run(async () => {
                const now = await session.ctx.ledger.now();
                const r = await session.share(vf, expiry ? now + expiry : 0);
                setLink(r.url);
              })
            }
          >
            Create Link
          </Button>
          {link ? <CreatedLink url={link} name={vf.meta!.name} /> : null}
          <ErrorNotice error={sh.error} />
        </Pad>
        {(shares.data ?? []).map((x) => (
          <Row
            key={x.grantId}
            icon="link"
            title={`Created ${fmtDate(x.createdAt)}`}
            subtitle={x.expiresAt ? `Expires ${fmtTime(x.expiresAt)}` : 'Never expires'}
            detail={x.active ? <Badge tone="ok">Active</Badge> : <Badge>{x.revoked ? 'Revoked' : 'Expired'}</Badge>}
          />
        ))}
      </Group>

      <Group
        header="Advanced"
        footer={`Re-encrypts the file with a new key and saves a new encrypted copy; the proof keeps its original time.${active ? ` Revoke the ${active} active link(s) in Shared Links first.` : ''} Where the old copy cannot be deleted (permanent storage), someone who kept an old link could still decrypt that old copy with their own tools.`}
      >
        <Confirm
          confirmLabel="Re-encrypt with a New Key"
          onConfirm={() =>
            rot
              .run(async () => {
                await session.rotateKey(vf, setStep);
                setStep(null);
                onChanged();
              })
              .finally(() => setStep(null))
          }
          render={(open) => (
            <Row
              icon="refresh"
              tone="accent"
              title="Re-encrypt with a New Key"
              detail={rot.busy ? <span className="spinner" /> : undefined}
              onClick={open}
              disabled={rot.busy}
            />
          )}
        >
          This creates a new encrypted copy and replaces the key in your vault.
        </Confirm>
        {step || rot.error ? (
          <Pad>
            {step ? <Progress label={`${step}…`} /> : null}
            <ErrorNotice error={rot.error} />
          </Pad>
        ) : null}
      </Group>
    </>
  );
}

function CreatedLink({ url, name }: { url: string; name: string }) {
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator.share === 'function';
  return (
    <Notice tone="ok" title="Link created">
      <span className="mono footnote block">{short(url, 24)}</span>
      <span className="btn-group" style={{ marginTop: 10 }}>
        <Button
          size="sm"
          kind="secondary"
          icon={copied ? 'check' : 'copy'}
          onClick={async () => {
            await navigator.clipboard?.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? 'Copied' : 'Copy Link'}
        </Button>
        {canShare ? (
          <Button size="sm" kind="secondary" icon="share" onClick={() => navigator.share({ title: name, url }).catch(() => {})}>
            Share…
          </Button>
        ) : null}
      </span>
    </Notice>
  );
}

function FolderEntries({ vf }: { vf: VaultFile }) {
  const { session } = useVault();
  const m = useLoad<BatchManifest>(() => session.manifest(vf), [vf]);
  return (
    <Group
      header={`Files in this folder${m.data ? ` (${m.data.entries.length})` : ''}`}
      footer="One public record covers all these files. Each file can be proven on its own with its proof file, without revealing the others."
    >
      {m.loading ? (
        <Pad>
          <Progress label="Decrypting the folder list…" />
        </Pad>
      ) : null}
      {m.error ? (
        <Pad>
          <ErrorNotice error={m.error} />
        </Pad>
      ) : null}
      {m.data?.entries.map((e) => (
        <Row
          key={e.path}
          icon="doc"
          title={e.path}
          subtitle={fmtBytes(e.size)}
          detail={
            <button
              type="button"
              className="link-btn"
              onClick={async () => saveJson(await session.proofBundleFor(vf, e.path), `${safeFileName(e.path)}.proof.json`)}
            >
              Proof File
            </button>
          }
        />
      ))}
    </Group>
  );
}
