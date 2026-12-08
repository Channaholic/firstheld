/**
 * Local folders without cloud OAuth: File System Access API where available (Chromium),
 * otherwise `<input webkitdirectory>` (all engines). Files are only read; nothing is uploaded
 * unless the user chooses vault mode for a file.
 */

export interface LocalFile {
  path: string;
  file: File;
}

export const canPickDirectory = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

type DirHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
};

export async function pickDirectory(): Promise<{ name: string; files: LocalFile[] } | null> {
  if (canPickDirectory()) {
    try {
      const dir = (await (window as unknown as { showDirectoryPicker: (o: object) => Promise<DirHandle> }).showDirectoryPicker({
        mode: 'read',
      })) as DirHandle;
      return { name: dir.name, files: await walk(dir, '') };
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return null;
      throw e;
    }
  }
  return pickWithInput();
}

async function walk(dir: DirHandle, prefix: string, depth = 0): Promise<LocalFile[]> {
  const out: LocalFile[] = [];
  if (depth > 8) return out;
  for await (const entry of dir.values()) {
    if (entry.name.startsWith('.')) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'file') out.push({ path, file: await (entry as FileSystemFileHandle).getFile() });
    else out.push(...(await walk(entry as DirHandle, path, depth + 1)));
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function pickWithInput(): Promise<{ name: string; files: LocalFile[] } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.multiple = true;
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
        .filter((f) => !f.name.startsWith('.'))
        .map((file) => ({ path: (file as File & { webkitRelativePath: string }).webkitRelativePath || file.name, file }));
      const name = files[0]?.path.split('/')[0] ?? 'Folder';
      resolve(files.length ? { name, files: files.map((f) => ({ ...f, path: f.path.split('/').slice(1).join('/') || f.path })) } : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}
