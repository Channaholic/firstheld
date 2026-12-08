/** Optional pseudonymous identity link (zero-knowledge passport check). */
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import type { IdentityProgress } from '../../adapters/types';
import { Icon } from '../components/icons';
import { Button, Confirm, CopyText, ErrorNotice, Group, Notice, Pad, PageHeader, Progress, Row } from '../components/ui';
import { short, useAction, useLoad, useVault } from '../lib';

const STAGE: Record<IdentityProgress['stage'], string> = {
  'waiting-for-scan': 'Scan the code with the ZKPassport app on your phone',
  scanned: 'Scanned. Follow the steps in the app (hold your passport to the phone)…',
  'generating-proof': 'Your phone is creating the proof…',
  verifying: 'Checking the proof and recording the link…',
  done: 'Done',
};

export function IdentityView() {
  const { session, version, changed } = useVault();
  const status = useLoad(() => session.identityStatus(), [session, version]);
  const [progress, setProgress] = useState<IdentityProgress | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const { busy, error, run } = useAction();
  const identity = session.ctx.identity;
  const enabled = !!identity && session.ctx.ledger.info.identityEnabled;

  useEffect(() => {
    if (progress?.url) QRCode.toDataURL(progress.url, { margin: 1, width: 240 }).then(setQr, () => setQr(null));
    else setQr(null);
  }, [progress?.url]);
  useEffect(() => () => abort.current?.abort(), []);

  return (
    <div>
      <PageHeader title="Identity" subtitle="Optional. Show that your proofs come from a real, unique person, without revealing who you are." />

      <Group header="How it works" footer="You check your passport chip with your phone. Vaultmark records only a random-looking identifier.">
        <Row
          tile={{ name: 'check', color: 'green' }}
          title="Recorded publicly"
          subtitle="An identifier made from your document for this app, and that your proofs from now on carry it. One passport links to one vault at a time."
        />
        <Row
          tile={{ name: 'x', color: 'red' }}
          title="Never recorded or sent to Vaultmark"
          subtitle="Your name, date of birth, nationality, document number or photo."
        />
        <Row tile={{ name: 'info', color: 'gray' }} title="Not proven" subtitle="That you wrote a document, or that its content is true." />
      </Group>

      {!enabled ? (
        <Notice tone="info">Identity linking is not available in this version of the app.</Notice>
      ) : status.loading ? (
        <Progress label="Checking…" />
      ) : status.data ? (
        <Group footer="Unlinking stops new proofs from carrying the identifier. Existing proofs keep it; public records cannot be erased.">
          <div className="hero-card">
            <span className="seal">
              <Icon name="idcard" size={34} stroke={1.9} />
            </span>
            <h1>Identity linked</h1>
          </div>
          <Row title="Identifier" detail={<CopyText value={status.data} display={short(status.data, 8)} />} />
          <Confirm
            danger
            confirmLabel="Unlink Identity"
            busy={busy}
            onConfirm={() =>
              run(async () => {
                await session.unlinkIdentity();
                changed();
              })
            }
            render={(open) => <Row icon="x" tone="danger" title="Unlink" onClick={open} />}
          >
            Unlink your identity from this vault?
          </Confirm>
        </Group>
      ) : (
        <>
          <Group header="Where your data goes" footer={identity!.label}>
            {identity!.disclosures.map((d) => (
              <Row key={d} icon="info" title={<span className="small">{d}</span>} />
            ))}
          </Group>
          {progress || qr ? (
            <Group>
              <Pad>
                {progress ? <Progress label={STAGE[progress.stage]} /> : null}
                {qr ? (
                  <div className="qr">
                    <img src={qr} alt="QR code for the ZKPassport app" width={240} height={240} />
                    <a className="small" href={progress?.url} target="_blank" rel="noreferrer noopener">
                      On your phone? Open the app directly
                    </a>
                  </div>
                ) : null}
              </Pad>
            </Group>
          ) : null}
          <ErrorNotice error={error} />
          <div className="btn-stack">
            <Button
              size="lg"
              block
              icon="idcard"
              busy={busy}
              onClick={() =>
                run(async () => {
                  abort.current = new AbortController();
                  await session.verifyIdentity(setProgress, abort.current.signal);
                  changed();
                }).finally(() => setProgress(null))
              }
            >
              Link Identity
            </Button>
            {busy ? (
              <Button kind="plain" block onClick={() => abort.current?.abort()}>
                Cancel
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
