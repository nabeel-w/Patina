// Writes a ZIP file, which is what a 3MF file is, without holding its contents in memory.
import { type FileHandle, open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { crc32, createDeflateRaw } from "node:zlib";

/** `text` gives the contents in pieces, so that a large one never has to be held whole. */
export type ZipEntry = { name: string; text: Iterable<string> };

/** Larger files need another form of ZIP, which not every slicer reads. */
const MOST = 0xffff_ffff;

export class ZipTooLarge extends Error {}

/** Times in a ZIP file have no time zone. This one keeps UTC, so that the same export gives the same bytes anywhere. */
function dosTime(when: Date): number {
  const date = ((when.getUTCFullYear() - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate();
  const time = (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1);
  return ((date << 16) | time) >>> 0;
}

/** The part that a file's own header and its line in the list at the end have in common. */
function facts(time: number, crc: number, packed: number, size: number, name: Buffer): Buffer {
  const it = Buffer.alloc(26);
  it.writeUInt16LE(20, 0); // The version needed to read it, 2.0.
  it.writeUInt16LE(0x0800, 2); // The name is UTF-8.
  it.writeUInt16LE(8, 4); // Deflate.
  it.writeUInt32LE(time, 6);
  it.writeUInt32LE(crc, 10);
  it.writeUInt32LE(packed, 14);
  it.writeUInt32LE(size, 18);
  it.writeUInt16LE(name.length, 22);
  return it;
}

const signature = (value: number) => {
  const it = Buffer.alloc(4);
  it.writeUInt32LE(value);
  return it;
};

export async function writeZip(path: string, entries: ZipEntry[], when: Date): Promise<void> {
  const file = await open(path, "w");
  try {
    await writeEntries(file, entries, dosTime(when));
  } finally {
    await file.close();
  }
}

async function writeEntries(file: FileHandle, entries: ZipEntry[], time: number) {
  let position = 0;
  const put = async (data: Uint8Array) => {
    for (let done = 0; done < data.length; )
      done += (await file.write(data, done, data.length - done, position + done)).bytesWritten;
    position += data.length;
    if (position > MOST) throw new ZipTooLarge();
  };
  const list: Buffer[] = [];
  for (const { name: text, text: pieces } of entries) {
    const name = Buffer.from(text, "utf8");
    const start = position;
    const headerLength = 4 + 26 + name.length;
    position += headerLength; // Written last, because the sizes aren't known before.
    let crc = 0;
    let size = 0;
    const contents = function* () {
      for (const piece of pieces) {
        const bytes = Buffer.from(piece, "utf8");
        crc = crc32(bytes, crc);
        size += bytes.length;
        if (size > MOST) throw new ZipTooLarge();
        yield bytes;
      }
    };
    await pipeline(contents, createDeflateRaw(), async (packed: AsyncIterable<Buffer>) => {
      for await (const bytes of packed) await put(bytes);
    });
    const end = position;
    const shared = facts(time, crc, end - start - headerLength, size, name);
    position = start;
    await put(Buffer.concat([signature(0x04034b50), shared, name]));
    position = end;
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(start, 10);
    const madeBy = Buffer.from([20, 0]);
    list.push(Buffer.concat([signature(0x02014b50), madeBy, shared, rest, name]));
  }
  const listStart = position;
  for (const it of list) await put(it);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(list.length, 4);
  end.writeUInt16LE(list.length, 6);
  end.writeUInt32LE(position - listStart, 8);
  end.writeUInt32LE(listStart, 12);
  await put(Buffer.concat([signature(0x06054b50), end]));
}
