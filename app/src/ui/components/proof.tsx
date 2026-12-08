/** Presentation of PDF signature results and proof verification results. */
import type { AnchorRecord } from '../../adapters/types';
import { describeIntegrity, type Integrity, type PdfInspection, type PdfSummary } from '../../core/pdf/signatures';
import type { Check } from '../../core/proof/bundle';
import { FLAGS } from '../../core/proof/metadata';
import { fmtTime, fmtUtc } from '../lib';
import { Icon } from './icons';
import { Badge, Notice } from './ui';

const INTEGRITY_TEXT: Record<Integrity, string> = {
  intact: 'Unchanged since signing',
  broken: 'Does not match the document (modified or corrupted)',
  unsupported: 'Format not supported by this checker',
  error: 'Could not be checked',
};
const integrityTone = (i: Integrity) => (i === 'intact' ? 'ok' : i === 'broken' ? 'bad' : 'warn');

export function TrustDisclaimer() {
  return (
    <Notice tone="info" title="What this check does — and does not — tell you">
      Vaultmark checks on your device that each signature mathematically matches the document bytes. It does <strong>not</strong> check whether the
      signer’s certificate is trustworthy, was valid at signing time, or is a qualified signature under eIDAS. For a legal validation use the{' '}
      <a href="https://ec.europa.eu/digital-building-blocks/DSS/webapp-demo/validation" target="_blank" rel="noreferrer noopener">
        EU signature validation tool
      </a>{' '}
      or Adobe Acrobat.
    </Notice>
  );
}

/** Full result right after inspection (richer than the stored summary). */
export function PdfInspectionView({ pdf }: { pdf: PdfInspection }) {
  if (pdf.signatures.length === 0) {
    return <p className="muted">This PDF contains no digital signatures.</p>;
  }
  return (
    <div className="stack-s">
      {pdf.modifiedAfterLastSignature ? (
        <Notice tone="warn">Content was added after the last signature (for example a later edit or annotation).</Notice>
      ) : null}
      <ul className="sig-list">
        {pdf.signatures.map((s) => (
          <li key={s.index} className="sig">
            <div className="sig-head">
              <strong>{s.kind === 'document-timestamp' ? 'Document timestamp' : s.signer?.commonName || s.name || 'Unknown signer'}</strong>
              <Badge tone={integrityTone(s.integrity)}>
                {s.integrity === 'intact' ? 'Intact' : s.integrity === 'broken' ? 'Broken' : 'Not checked'}
              </Badge>
            </div>
            <div className="muted small">{describeIntegrity(s)}</div>
            {s.signer ? (
              <div className="small">
                Certificate issued by <strong>{s.signer.issuerCommonName || s.signer.issuer}</strong>
                {s.signer.selfSigned ? ' (self-signed)' : ''}
                {s.signer.claimsQualified ? (
                  <>
                    {' '}
                    ·{' '}
                    <Badge tone="neutral" title="The certificate says it is qualified. This was not checked against an EU trusted list.">
                      claims qualified status (unverified)
                    </Badge>
                  </>
                ) : null}
              </div>
            ) : null}
            {s.timestampTime ? (
              <div className="small">Timestamped by an authority at {new Date(s.timestampTime).toLocaleString()}</div>
            ) : s.claimedSigningTime ? (
              <div className="small">Signing time claimed by the signer: {new Date(s.claimedSigningTime).toLocaleString()}</div>
            ) : null}
            {s.reason ? <div className="small muted">Reason: {s.reason}</div> : null}
          </li>
        ))}
      </ul>
      <TrustDisclaimer />
    </div>
  );
}

/** Compact view of the summary stored in encrypted metadata / proof files. */
export function PdfSummaryView({ pdf, reportedBy }: { pdf: PdfSummary; reportedBy?: string }) {
  if (pdf.signatureCount === 0) return <p className="muted">No digital signatures in this PDF.</p>;
  return (
    <div className="stack-s">
      {reportedBy ? <p className="small muted">{reportedBy}</p> : null}
      {pdf.modifiedAfterLastSignature ? <Notice tone="warn">Content was added after the last signature.</Notice> : null}
      <ul className="sig-list">
        {pdf.signers.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed list from a stored summary, never reordered
          <li key={i} className="sig">
            <div className="sig-head">
              <strong>{s.kind === 'document-timestamp' ? 'Document timestamp' : s.cn}</strong>
              <Badge tone={integrityTone(s.integrity)}>{INTEGRITY_TEXT[s.integrity]}</Badge>
            </div>
            <div className="small muted">
              Issued by {s.issuer}
              {s.time ? ` · ${new Date(s.time).toLocaleString()}` : ''}
            </div>
          </li>
        ))}
      </ul>
      {pdf.signatureCount > pdf.signers.length ? <p className="small muted">…and {pdf.signatureCount - pdf.signers.length} more</p> : null}
      <p className="small muted">Checked {new Date(pdf.checkedAt).toLocaleString()}.</p>
      <TrustDisclaimer />
    </div>
  );
}

export function ChecksView({ checks }: { checks: Check[] }) {
  return (
    <ul className="checks">
      {checks.map((c) => (
        <li key={c.id} className={`check ${c.ok === null ? 'skip' : c.ok ? 'pass' : 'fail'}`}>
          <span className="check-icon" aria-hidden>
            <Icon name={c.ok === null ? 'info' : c.ok ? 'check' : 'x'} size={14} stroke={3} />
          </span>
          <span>
            {c.label}
            {c.id === 'time' && c.detail ? (
              <span title={c.detail}>: {new Date(c.detail).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}</span>
            ) : null}
            {c.detail && c.id !== 'time' ? <span className="small muted block">{c.detail}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function FlagBadges({ record, mode }: { record: AnchorRecord; mode?: 'proof' | 'vault' }) {
  return (
    <span className="badges">
      {record.mode === 2 ? (
        <Badge tone="accent">Folder proof</Badge>
      ) : mode === 'vault' || record.mode === 1 ? (
        <Badge tone="accent">Encrypted backup</Badge>
      ) : (
        <Badge>Proof only</Badge>
      )}
      {record.flags & FLAGS.pdfHasSignatures ? (
        <Badge tone={record.flags & FLAGS.pdfSignaturesIntact ? 'ok' : 'warn'} title="Reported by your software when the proof was made">
          {record.flags & FLAGS.pdfSignaturesIntact ? 'Signed PDF' : 'PDF signature issue'}
        </Badge>
      ) : null}
      {record.flags & FLAGS.identityVerified ? (
        <Badge tone="ok" title="A pseudonymous identity was linked when this proof was recorded">
          Identity linked
        </Badge>
      ) : null}
      {record.flags & FLAGS.publicProof ? (
        <Badge tone="warn" title="Anyone with the same file can find this proof">
          Public proof
        </Badge>
      ) : null}
    </span>
  );
}

export function RecordedAt({ record }: { record: AnchorRecord }) {
  return (
    <span>
      {fmtTime(record.timestamp)} <span className="muted small">({fmtUtc(record.timestamp)})</span>
    </span>
  );
}
