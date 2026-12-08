/** Local folders: check against existing proofs, or prove a whole folder with one record. */
import { useState } from 'react';
import { canPickDirectory, type LocalFile, pickDirectory } from '../../adapters/localfs/folders';
import type { FolderStatus } from '../../vault/session';
import { Badge, Button, EmptyState, ErrorNotice, Group, Notice, Pad, PageHeader, Progress, Row } from '../components/ui';
import { fmtBytes, go, useAction, useVault } from '../lib';

const STATUS: Record<FolderStatus, { label: string; tone: 'ok' | 'warn' | 'neutral' | 'bad' }> = {
  proven: { label: 'Proven', tone: 'ok' },
  'in-folder-proof': { label: 'In a folder proof', tone: 'ok' },
  changed: { label: 'Changed since proof', tone: 'bad' },
  'not-proven': { label: 'No proof yet', tone: 'neutral' },
};

export function FoldersView() {
  const { session, changed } = useVault();
  const [folder, setFolder] = useState<{ name: string; files: LocalFile[] } | null>(null);
  const [progress, setProgress] = useState<{ label: string; value: number } | null>(null);
  const [status, setStatus] = useState<{ path: string; status: FolderStatus; when?: number }[] | null>(null);
  const pick = useAction();
  const act = useAction();
  const total = folder?.files.reduce((n, f) => n + f.file.size, 0) ?? 0;

  const choose = () =>
    pick.run(async () => {
      const r = await pickDirectory();
      if (r) {
        setFolder(r);
        setStatus(null);
      }
    });

  return (
    <div>
      <PageHeader
        title="Folders"
        subtitle="See which files in a folder are already proven, or prove a whole folder at once. Files are only read on this device."
      />
      <ErrorNotice error={pick.error} />

      {!folder ? (
        <EmptyState
          icon="folder"
          title="Choose a folder"
          text={
            canPickDirectory()
              ? 'Nothing is uploaded.'
              : 'Your browser shows a simple folder dialog. Some browsers ask you to confirm an “upload”: files still stay on this device.'
          }
          action={
            <Button size="lg" icon="folder" busy={pick.busy} onClick={choose}>
              Choose Folder
            </Button>
          }
        />
      ) : (
        <>
          <Group>
            <Row
              tile={{ name: 'folder', color: 'teal' }}
              title={folder.name}
              subtitle={`${folder.files.length} files · ${fmtBytes(total)}`}
              detail={
                <Button kind="plain" size="sm" onClick={choose}>
                  Change
                </Button>
              }
            />
          </Group>
          {folder.files.length > 5000 ? (
            <div className="group">
              <Notice tone="warn">Large folder: checking may take a while.</Notice>
            </div>
          ) : null}

          <Group
            footer={`A folder proof is one public record for all files. The list of files is stored encrypted (${session.ctx.storage.info.label}); each file can later be proven on its own without revealing the others.`}
          >
            <Row
              icon="search"
              tone="accent"
              title="Check Against My Proofs"
              disabled={act.busy || folder.files.length === 0}
              onClick={() =>
                act
                  .run(async () => {
                    const r = await session.checkFolder(folder.files, (d, t) => setProgress({ label: `Checking ${d} of ${t}`, value: d / t }));
                    setStatus(r);
                  })
                  .finally(() => setProgress(null))
              }
            />
            <Row
              icon="shield"
              tone="accent"
              title="Prove the Whole Folder"
              disabled={act.busy || folder.files.length === 0}
              onClick={() =>
                act
                  .run(async () => {
                    const vf = await session.addFolderProof(folder.name, folder.files, (d, t) =>
                      setProgress({ label: `Fingerprinting ${d} of ${t}`, value: d / t }),
                    );
                    changed();
                    go(`files/${vf.commitment}`);
                  })
                  .finally(() => setProgress(null))
              }
            />
            {progress || act.error ? (
              <Pad>
                {progress ? <Progress value={progress.value} label={progress.label} /> : null}
                <ErrorNotice error={act.error} />
              </Pad>
            ) : null}
          </Group>

          {status ? (
            <Group
              header="Results"
              action={
                <span className="badges">
                  {(Object.keys(STATUS) as FolderStatus[]).map((k) => {
                    const n = status.filter((s) => s.status === k).length;
                    return n ? (
                      <Badge key={k} tone={STATUS[k].tone}>
                        {STATUS[k].label}: {n}
                      </Badge>
                    ) : null;
                  })}
                </span>
              }
            >
              {status.map((s) => (
                <Row
                  key={s.path}
                  title={s.path}
                  subtitle={s.when ? `Since ${new Date(s.when).toLocaleDateString()}` : undefined}
                  detail={<Badge tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Badge>}
                />
              ))}
            </Group>
          ) : null}
        </>
      )}
    </div>
  );
}
