// A stored version read back as a theme the gate and the editor can take: its text files, its binary files and the
// gate's description of them. Every copy of a version (an editor save, a restore, the publish re-check) starts here,
// so none of them can forget the pictures: a copy built from `files` alone would be a store with broken images.
import { describeBinaries } from '../domain/binary-sniff.ts';
import type { GateTheme } from './gate/types.ts';
import type { ThemeVersions } from './save-version.ts';

export async function loadStoredTheme(versions: Pick<ThemeVersions, 'files' | 'binaries'>, storeId: string, versionId: string): Promise<GateTheme | undefined> {
  const [files, binaryContents] = await Promise.all([versions.files(storeId, versionId), versions.binaries(storeId, versionId)]);
  if (files === undefined || binaryContents === undefined) return undefined;
  // A stored version has no links and no templates beyond its own files: the gate finds the extra pages from the files themselves.
  return { files, binaries: describeBinaries(binaryContents), binaryContents, symlinks: [], extraTemplates: [] };
}
