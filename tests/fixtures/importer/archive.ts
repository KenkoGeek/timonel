import { pack, type Header } from 'tar-stream';
import { gzipSync } from 'node:zlib';

type Entry = Readonly<{
  name: string;
  content?: string | Uint8Array;
  type?: Header['type'];
  linkname?: string;
}>;

export const chartMetadata = 'apiVersion: v2\nname: worker\nversion: 1.2.3\n';

export async function tarBytes(entries: readonly Entry[]): Promise<Buffer> {
  const writer = pack();
  const collected = (async () => {
    const chunks: Buffer[] = [];
    for await (const value of writer) {
      if (!Buffer.isBuffer(value)) throw new Error('Unexpected tar fixture output');
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  })();
  for (const entry of entries) {
    writer.entry(
      {
        name: entry.name,
        mtime: new Date(0),
        ...(entry.type === undefined ? {} : { type: entry.type }),
        ...(entry.linkname === undefined ? {} : { linkname: entry.linkname }),
      },
      entry.content ?? '',
    );
  }
  writer.finalize();
  return collected;
}

export async function chartArchive(entries: readonly Entry[] = []): Promise<Buffer> {
  return gzipSync(
    await tarBytes([{ name: 'worker/Chart.yaml', content: chartMetadata }, ...entries]),
  );
}
