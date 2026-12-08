/** File list + adding files (proof only, or proof + encrypted backup). */
import { useMemo, useState } from 'react';
import { TURBO_FREE_MAX_ITEM_BYTES } from '../../adapters/storage/arweave';
import type { StorageInfo } from '../../adapters/types';
import { toHex } from '../../core/bytes';
import { FLAGS } from '../../core/proof/metadata';
import type { PreparedFile, VaultFile } from '../../vault/session';
import { Icon, IconTile, type TileColor } from '../components/icons';
import { InstallHint } from '../components/install';
import { PdfInspectionView } from '../components/proof';
import {
  Button,
  ChoiceRow,
  Disclosure,
  DropZone,
  EmptyState,
  ErrorNotice,
  FieldRow,
  Group,
  Notice,
  Pad,
  PageHeader,
  Progress,
  Row,
  Sheet,
  ToggleRow,
  useFilePicker,
} from '../components/ui';
import { fmtBytes, fmtTime, go, useAction, useLoad, useVault } from '../lib';

export function storageExplainer(info: StorageInfo) {
  switch (info.permanence) {
    case 'permanent':
      return 'Stored permanently on Arweave. It can never be deleted, even by you. It stays encrypted, but if today’s encryption were ever broken, the data would still be out there.';
    case 'pinned':
      return 'Stored on IPFS through your Pinata account, for as long as the account keeps it pinned.';
    default:
      return 'Kept in this browser only. Clearing site data or losing this device deletes the backup (your proof stays valid).';
  }
}

/** Icon for a proof in lists. */
export function fileTile(f: VaultFile): { name: 'folder' | 'doc' | 'lock'; color: TileColor } {
  if (f.record.mode === 2 || f.meta?.kind === 'batch') return { name: 'folder', color: 'teal' };
  if (f.meta?.mode === 'vault' || f.record.mode === 1) return { name: 'lock', color: 'indigo' };
  return { name: 'doc', color: 'blue' };
}

export function FilesView() {
  const { session, version, changed } = useVault();
  const [queue, setQueue] = useState<{ id: number; file: File }[]>([]);
  const [q, setQ] = useState('');
  const list = useLoad(() => session.listFiles(), [session, version]);
  const enqueue = (files: File[]) => setQueue((qq) => [...qq, ...files.map((file, i) => ({ id: Date.now() + i, file }))]);
  const pick = useFilePicker(enqueue);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return list.data ?? [];
    return (list.data ?? []).filter((f) => [f.meta?.name, f.meta?.note, ...(f.meta?.tags ?? [])].some((s) => s?.toLowerCase().includes(needle)));
  }, [list.data, q]);

  const empty = list.data && list.data.length === 0;
  const current = queue[0];
  const [over, setOver] = useState(false);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: drop target only; the Add button is the keyboard path
    <div
      className={`drop-page${over ? ' over' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (e.defaultPrevented) return; // already handled by an inner drop zone
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files);
        if (files.length) enqueue(files);
      }}
    >
      <PageHeader
        title="Files"
        action={
          <button type="button" className="icon-btn add-btn" onClick={pick} aria-label="Add files" title="Add files">
            <Icon name="plus" size={22} stroke={2.4} />
          </button>
        }
      />

      <InstallHint />
      {list.loading && !list.data ? <Progress label="Loading your proofs…" /> : null}
      <ErrorNotice error={list.error} />

      {empty ? (
        <EmptyState
          icon="shield"
          title="No proofs yet"
          text="Add a document to prove you had it today. It stays on this device unless you choose a backup."
          action={
            <Button size="lg" icon="plus" onClick={pick}>
              Add Files
            </Button>
          }
        />
      ) : null}

      {list.data && list.data.length > 0 ? (
        <>
          <div className="search-field">
            <Icon name="search" size={18} />
            <input type="search" placeholder="Search" aria-label="Search names, tags and notes" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Group header={`${list.data.length} ${list.data.length === 1 ? 'proof' : 'proofs'}`}>
            {filtered.map((f) => (
              <FileRow key={f.commitment} f={f} />
            ))}
            {filtered.length === 0 ? <Row title={<span className="muted">No matches</span>} /> : null}
          </Group>
        </>
      ) : null}

      {list.data && list.data.length > 0 ? (
        <div className="hide-touch">
          <DropZone
            compact
            onFiles={enqueue}
            label={
              <span className="row center-row">
                <Icon name="plus" size={18} stroke={2.2} />
                <span>
                  <strong>Drop files here</strong> or click to choose
                </span>
              </span>
            }
          />
        </div>
      ) : null}
      <p className="footnote center" style={{ marginTop: 10 }}>
        Files are fingerprinted on this device. Nothing is uploaded unless you choose an encrypted backup.
      </p>

      {current ? (
        <AddSheet
          key={current.id}
          file={current.file}
          position={queue.length > 1 ? `1 of ${queue.length}` : null}
          onClose={() => setQueue((qq) => qq.slice(1))}
          onAdded={() => changed()}
        />
      ) : null}
    </div>
  );
}

function FileRow({ f }: { f: VaultFile }) {
  const parts: string[] = [fmtTime(f.record.timestamp)];
  if (f.record.mode === 2) parts.push('Folder');
  else if (f.meta?.mode === 'vault' || f.record.mode === 1) parts.push('Backed up');
  if (f.record.flags & FLAGS.pdfHasSignatures) parts.push(f.record.flags & FLAGS.pdfSignaturesIntact ? 'Signed PDF' : 'PDF signature issue');
  if (f.record.flags & FLAGS.publicProof) parts.push('Public');
  if (f.meta?.tags.length) parts.push(f.meta.tags.join(', '));
  return (
    <Row
      href={`#/files/${f.commitment}`}
      tile={fileTile(f)}
      title={f.meta ? f.meta.name : <em className="muted">Details unavailable</em>}
      subtitle={parts.join(' · ')}
      chevron
    />
  );
}

type Stage =
  | { k: 'hashing'; p: number }
  | { k: 'ready'; prepared: PreparedFile }
  | { k: 'adding'; prepared: PreparedFile; label: string; p?: number }
  | { k: 'done'; vf: VaultFile };

const STEP_LABEL = { encrypting: 'Encrypting on this device', uploading: 'Saving the encrypted copy', recording: 'Recording the proof' } as const;

function AddSheet({ file, position, onClose, onAdded }: { file: File; position: string | null; onClose: () => void; onAdded: () => void }) {
  const { session } = useVault();
  const [stage, setStage] = useState<Stage>({ k: 'hashing', p: 0 });
  const [mode, setMode] = useState<'proof' | 'vault'>('proof');
  const [publicProof, setPublicProof] = useState(false);
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const { error, run } = useAction();
  const storage = session.ctx.storage.info;

  // (re)hash when the public-proof choice changes: it changes the salt and thus the commitment
  const prep = useLoad(async () => {
    setStage({ k: 'hashing', p: 0 });
    const p = await session.prepare(file, { publicProof }, (x) => setStage({ k: 'hashing', p: x }));
    setStage({ k: 'ready', prepared: p });
    return p;
  }, [file, publicProof, session]);

  const add = (prepared: PreparedFile) =>
    run(async () => {
      const vf = await session.add(
        prepared,
        {
          mode,
          tags: tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        (step, p) => setStage({ k: 'adding', prepared, label: STEP_LABEL[step], ...(p === undefined ? {} : { p }) }),
      );
      setStage({ k: 'done', vf });
      onAdded();
    }).then(() => setStage((s) => (s.k === 'adding' ? { k: 'ready', prepared: s.prepared } : s)));

  const tooBigForFree = storage.id === 'arweave' && file.size > TURBO_FREE_MAX_ITEM_BYTES * 0.95;
  const busy = stage.k === 'adding';

  if (stage.k === 'done') {
    return (
      <Sheet title="Proof Recorded" onClose={onClose}>
        <div className="sheet-hero">
          <span className="seal">
            <Icon name="check" size={38} stroke={2.6} />
          </span>
          <h3>{file.name}</h3>
          <p className="muted">Recorded {fmtTime(stage.vf.record.timestamp)}</p>
        </div>
        <div className="btn-stack">
          <Button size="lg" block onClick={onClose}>
            Done
          </Button>
          <Button
            kind="plain"
            block
            onClick={() => {
              onClose();
              go(`files/${stage.vf.commitment}`);
            }}
          >
            View Proof
          </Button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="New Proof" onClose={busy ? () => {} : onClose} left={position ? <span className="footnote">{position}</span> : null}>
      <div className="sheet-hero">
        <IconTile name="doc" color="blue" size="xl" />
        <h3>{file.name}</h3>
        <p className="muted">{fmtBytes(file.size)}</p>
      </div>
      {prep.error ? <Notice tone="error">{prep.error}</Notice> : null}
      {stage.k === 'hashing' ? <Progress value={stage.p} label="Reading the file on this device…" /> : null}

      {stage.k === 'ready' || stage.k === 'adding' ? (
        stage.prepared.existing ? (
          <div className="stack">
            <Notice tone="info" title="Already proven">
              This exact file was recorded on {fmtTime(stage.prepared.existing.timestamp)}.
            </Notice>
            <Button
              size="lg"
              block
              onClick={() => {
                onClose();
                go(`files/${stage.prepared.commitment}`);
              }}
            >
              Open the Proof
            </Button>
          </div>
        ) : (
          <>
            <Group footer={mode === 'vault' ? storageExplainer(storage) : 'Only a fingerprint is recorded. Nobody can work out the file from it.'}>
              <ChoiceRow
                tile={{ name: 'shield', color: 'green' }}
                title="Proof only"
                subtitle="The file never leaves this device."
                selected={mode === 'proof'}
                onSelect={() => setMode('proof')}
              />
              <ChoiceRow
                tile={{ name: 'lock', color: 'indigo' }}
                title="Proof and backup"
                subtitle={`Encrypted here, then saved: ${storage.label}`}
                selected={mode === 'vault'}
                onSelect={() => setMode('vault')}
              />
            </Group>
            {mode === 'vault' && tooBigForFree ? (
              <div className="group">
                <Notice tone="warn">
                  This file is larger than the free permanent-storage allowance (about {fmtBytes(TURBO_FREE_MAX_ITEM_BYTES)} per file). Add storage
                  credit in Settings or pick another storage option.
                </Notice>
              </div>
            ) : null}

            <Group header="Optional" footer="Tags and notes are encrypted. Only you can read them.">
              <FieldRow label="Tags">
                <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="tax, 2026" />
              </FieldRow>
              <FieldRow label="Note">
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Add a note" />
              </FieldRow>
              <ToggleRow
                title="Public proof"
                subtitle="Anyone with the same file can find this proof, and see that you recorded it."
                checked={publicProof}
                onChange={setPublicProof}
              />
            </Group>

            {stage.prepared.pdf ? (
              <Group header="PDF signatures">
                {stage.prepared.pdf.signatures.length === 0 ? (
                  <Row title="No digital signatures" />
                ) : (
                  <Pad>
                    <PdfInspectionView pdf={stage.prepared.pdf} />
                  </Pad>
                )}
              </Group>
            ) : null}

            <div className="group">
              <div className="group-body">
                <Disclosure title="Technical details">
                  <p className="footnote">Fingerprint (SHA-256)</p>
                  <p className="mono">{toHex(stage.prepared.fileHash)}</p>
                </Disclosure>
              </div>
            </div>

            {stage.k === 'adding' ? (
              <div className="group">
                <Progress {...(stage.p === undefined ? {} : { value: stage.p })} label={`${stage.label}…`} />
              </div>
            ) : null}
            <ErrorNotice error={error} />
            <Button size="lg" block busy={busy} onClick={() => add(stage.prepared)}>
              {mode === 'vault' ? 'Record Proof and Back Up' : 'Record Proof'}
            </Button>
          </>
        )
      ) : null}
    </Sheet>
  );
}

export const openFile = (commitment: string) => go(`files/${commitment}`);
