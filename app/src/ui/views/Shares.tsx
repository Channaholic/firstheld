/** Every share link created on this device, with status and revocation. */
import { Badge, Button, Confirm, CopyText, EmptyState, ErrorNotice, Group, PageHeader, Progress, Row } from '../components/ui';
import { fmtDate, fmtTime, short, useAction, useLoad, useVault } from '../lib';

export function SharesView() {
  const { session, version, changed } = useVault();
  const shares = useLoad(() => session.listShares(), [session, version]);
  const { error, run } = useAction();
  return (
    <div>
      <PageHeader title="Shared Links" />
      {shares.loading && !shares.data ? <Progress label="Loading…" /> : null}
      <ErrorNotice error={shares.error ?? error} />
      {shares.data?.length === 0 ? (
        <EmptyState icon="link" title="No shared links" text="Open a file that has a backup to share it with someone." />
      ) : null}
      {shares.data && shares.data.length > 0 ? (
        <Group
          header="Created on this device"
          footer="Expiry and revocation are recorded publicly and enforced by the Firstheld viewer. They cannot take back a file someone already downloaded. To make an old link useless even with other tools, open the file and re-encrypt it with a new key."
        >
          {shares.data.map((s) => (
            <Row
              key={s.grantId}
              tile={{ name: 'link', color: s.active ? 'green' : 'gray' }}
              title={<a href={`#/files/${s.commitment}`}>{s.name}</a>}
              subtitle={`Created ${fmtDate(s.createdAt)} · ${s.expiresAt ? `${s.active ? 'expires' : 'expired'} ${fmtTime(s.expiresAt)}` : 'never expires'}`}
              detail={s.active ? <Badge tone="ok">Active</Badge> : <Badge>{s.revoked ? 'Revoked' : 'Expired'}</Badge>}
            >
              {s.active ? (
                <span className="row wrap" style={{ marginTop: 6 }}>
                  <CopyText value={s.url} display={short(s.url, 10)} />
                  <Confirm
                    danger
                    confirmLabel="Revoke Link"
                    onConfirm={() =>
                      run(async () => {
                        await session.revokeShare(s.grantId);
                        changed();
                      })
                    }
                    render={(open) => (
                      <Button kind="danger" size="sm" onClick={open}>
                        Revoke
                      </Button>
                    )}
                  >
                    The Firstheld viewer will refuse this link from now on.
                  </Confirm>
                </span>
              ) : null}
            </Row>
          ))}
        </Group>
      ) : null}
    </div>
  );
}
