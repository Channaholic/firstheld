/** Public pages that need no vault: proof verification and the share-link viewer. */
import { useState } from 'react';
import type { GrantRecord } from '../../adapters/types';
import type { AppConfig, UserSettings } from '../../config';
import { fromB64u, toHex } from '../../core/bytes';
import { decryptBlob } from '../../core/crypto/stream';
import { type ProofBundle, type VerificationReport, verifyProofBundle } from '../../core/proof/bundle';
import { sha256Blob } from '../../core/proof/hash';
import { decodeShare, grantIdOf, type SharePayload } from '../../core/share';
import { ledgerFor, storageForRef } from '../../vault/wiring';
import { Icon, IconTile } from '../components/icons';
import { ChecksView, PdfSummaryView } from '../components/proof';
import { Badge, Button, CopyText, Disclosure, DropZone, ErrorNotice, Group, Notice, Pad, PageHeader, Progress, Row } from '../components/ui';
import { fmtBytes, fmtTime, saveBlob, short, useAction, useLoad } from '../lib';

// ------------------------------------------------------------------ verify

export function VerifyView({ config }: { config: AppConfig }) {
  const [file, setFile] = useState<File | null>(null);
  const [bundle, setBundle] = useState<ProofBundle | null>(null);
  const [report, setReport] = useState<VerificationReport | null>(null);
  const { busy, error, setError, run } = useAction();

  const loadProof = async (f: File) => {
    setReport(null);
    try {
      const b = JSON.parse(await f.text()) as ProofBundle;
      if (b?.type !== 'firstheld-proof') throw new Error('This is not a Firstheld proof file');
      setBundle(b);
    } catch (e) {
      setBundle(null);
      setError(e instanceof SyntaxError ? 'This is not a Firstheld proof file' : (e as Error).message);
    }
  };

  return (
    <div>
      <PageHeader
        title="Check a Proof"
        subtitle="You need the original file and its proof file (.proof.json). Both stay on this device: only the proof’s public record is looked up."
      />
      <div className="grid2 group">
        <DropZone
          tile
          multiple={false}
          onFiles={([f]) => {
            if (f) {
              setFile(f);
              setReport(null);
            }
          }}
          label={<DropTile icon="doc" title="Original File" value={file?.name} />}
        />
        <DropZone
          tile
          multiple={false}
          accept=".json,application/json"
          onFiles={([f]) => f && loadProof(f)}
          label={<DropTile icon="shield" title="Proof File" value={bundle ? 'Proof loaded' : undefined} />}
        />
      </div>
      <ErrorNotice error={error} />
      <div className="group">
        <Button
          size="lg"
          block
          disabled={!bundle || busy}
          busy={busy}
          onClick={() =>
            run(async () => {
              if (!bundle) return;
              const reader = config.network === 'demo' || config.deployment ? ledgerFor(config, null) : undefined;
              setReport(await verifyProofBundle(bundle, { ...(file ? { file } : {}), ...(reader ? { reader } : {}) }));
            })
          }
        >
          Check
        </Button>
      </div>
      {report && bundle ? (
        <>
          <Group footer="A valid proof shows that this exact file existed no later than the time above, and that the account below recorded it. It does not show who wrote it or that its content is true.">
            <div className="hero-card">
              <span className={`seal${report.ok ? '' : ' bad'}`}>
                <Icon name={report.ok ? 'check' : 'x'} size={38} stroke={2.6} />
              </span>
              <h1>{report.ok ? 'Proof is valid' : 'Proof could not be confirmed'}</h1>
              <p className="lead">
                {report.ok
                  ? report.ledgerRecord
                    ? `This exact file was recorded no later than ${fmtTime(report.ledgerRecord.timestamp)}.`
                    : 'This exact file matches the proof.'
                  : 'At least one check failed. See below.'}
              </p>
            </div>
          </Group>
          {bundle.network.chainId === 0 ? (
            <div className="group">
              <Notice tone="warn">This proof was made in demo mode. It can only be confirmed in the browser that created it.</Notice>
            </div>
          ) : null}
          <Group header="Checks">
            <Pad>
              <ChecksView checks={report.checks} />
            </Pad>
          </Group>
          <Group footer="The proof file also lists step-by-step commands to check it with standard tools, without this website.">
            {report.ledgerRecord ? <Row title="Recorded" detail={fmtTime(report.ledgerRecord.timestamp)} /> : null}
            <Row title="Account" detail={<CopyText value={bundle.owner} display={short(bundle.owner)} />} />
            <Disclosure title="Exact statement">
              <p className="footnote">{bundle.statement}</p>
            </Disclosure>
            {bundle.pdf ? (
              <Disclosure title="PDF signature information">
                <PdfSummaryView
                  pdf={bundle.pdf}
                  reportedBy="Reported by the owner’s software when the proof was made. It is not part of the public record."
                />
              </Disclosure>
            ) : null}
          </Group>
        </>
      ) : null}
    </div>
  );
}

function DropTile({ icon, title, value }: { icon: 'doc' | 'shield'; title: string; value?: string | undefined }) {
  return (
    <span className={`drop-tile${value ? ' drop-filled' : ''}`}>
      <Icon name={value ? 'check' : icon} size={34} stroke={1.7} className="drop-icon" />
      <strong className="block">{title}</strong>
      <span className="block small">{value ?? 'Drop here or click to choose'}</span>
    </span>
  );
}

// ------------------------------------------------------------------ share viewer

type GrantState = 'active' | 'revoked' | 'expired' | 'unknown' | 'invalid';

export function ShareView({ config, settings, fragment }: { config: AppConfig; settings: UserSettings; fragment: string }) {
  const [opened, setOpened] = useState<{ blob: Blob; url: string } | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const check = useLoad(async () => {
    const p = decodeShare(fragment);
    const ledger = ledgerFor(config, null);
    if (p.net !== ledger.info.chainId) {
      throw new Error('This link was created for a different network than this app version uses.');
    }
    const [grant, now, anchor] = await Promise.all([ledger.getGrant(grantIdOf(p.t)), ledger.now(), ledger.getAnchor(p.c)]);
    return { p, grant, now, anchor, state: grantState(p, grant, now) };
  }, [fragment]);

  if (check.loading) return <Progress label="Checking the link…" />;
  if (check.error || !check.data) return <Notice tone="error">{check.error ?? 'Invalid link'}</Notice>;
  const { p, grant, anchor, state } = check.data;

  const open = () =>
    run(async () => {
      setStep('Downloading the encrypted file');
      const enc = await storageForRef(p.r, settings, config).get(p.r);
      setStep('Decrypting on this device');
      const plain = await decryptBlob(fromB64u(p.k), enc, p.m);
      setStep('Checking integrity');
      if (toHex(await sha256Blob(plain)).toLowerCase() !== p.h.toLowerCase()) {
        throw new Error('The decrypted file does not match its recorded fingerprint. Do not trust it.');
      }
      // text previews: declare UTF-8, otherwise the iframe guesses a legacy encoding
      const view = p.m === 'text/plain' ? new Blob([plain], { type: 'text/plain;charset=utf-8' }) : plain;
      setOpened({ blob: plain, url: URL.createObjectURL(view) });
    }).finally(() => setStep(null));

  const previewable = /^(image\/(png|jpeg|gif|webp)|text\/plain)$/.test(p.m);

  return (
    <div>
      <Group footer="The key to this file is in the link itself (after the “#”), which browsers never send to any server. The file is decrypted in your browser.">
        <div className="hero-card">
          <IconTile name="doc" color="blue" size="xl" />
          <h1>{p.n}</h1>
          <p className="muted">Shared with you</p>
        </div>
        <Row title="Link" detail={<ShareBadge state={state} grant={grant} />} />
        <Row title="Proven" detail={anchor ? fmtTime(anchor.timestamp) : 'No proof found'} />
        <Row title="Shared by" detail={<span className="mono">{short(p.o)}</span>} />
      </Group>
      {anchor && anchor.owner.toLowerCase() !== p.o.toLowerCase() ? (
        <div className="group">
          <Notice tone="warn">The proof belongs to a different account than the one that shared this link.</Notice>
        </div>
      ) : null}
      {state === 'active' ? (
        <div className="stack">
          {step ? <Progress label={`${step}…`} /> : null}
          {!opened ? (
            <Button size="lg" block busy={busy} onClick={open}>
              Open File
            </Button>
          ) : (
            <>
              <Notice tone="ok">Decrypted on this device. The fingerprint matches the proof.</Notice>
              <Button size="lg" block icon="download" onClick={() => saveBlob(opened.blob, p.n)}>
                Download ({fmtBytes(opened.blob.size)})
              </Button>
              {previewable ? (
                p.m.startsWith('image/') ? (
                  <img className="preview" src={opened.url} alt={p.n} />
                ) : (
                  <iframe className="preview" src={opened.url} title={p.n} sandbox="" />
                )
              ) : null}
            </>
          )}
        </div>
      ) : (
        <Notice tone="warn">
          {state === 'revoked' ? 'The owner revoked this link.' : state === 'expired' ? 'This link has expired.' : 'This link is not valid.'}
        </Notice>
      )}
      <ErrorNotice error={error} />
      {config.network === 'demo' ? (
        <p className="footnote center" style={{ marginTop: 16 }}>
          Demo mode: links only work in the browser that created them.
        </p>
      ) : null}
    </div>
  );
}

function grantState(p: SharePayload, g: GrantRecord | null, now: number): GrantState {
  if (!g) return 'unknown';
  if (g.grantor.toLowerCase() !== p.o.toLowerCase()) return 'invalid';
  if (g.revoked) return 'revoked';
  if (g.expiresAt !== 0 && now >= g.expiresAt) return 'expired';
  return 'active';
}

function ShareBadge({ state, grant }: { state: GrantState; grant: GrantRecord | null }) {
  if (state === 'active')
    return (
      <span>
        <Badge tone="ok">Active</Badge>{' '}
        <span className="small muted">{grant?.expiresAt ? `until ${fmtTime(grant.expiresAt)}` : 'never expires'}</span>
      </span>
    );
  return <Badge tone="bad">{state === 'revoked' ? 'Revoked' : state === 'expired' ? 'Expired' : 'Not valid'}</Badge>;
}
