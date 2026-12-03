'use strict';

// A minimal zip reader built on node:zlib, independent of the zip library the CLI uses, so that tests check the
// packages Flow writes against the zip format itself. Stored (0) and deflated (8) entries only; no zip64.

const zlib = require('node:zlib');

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

/** Answers a Map of entry name to its uncompressed bytes; throws when the archive is not a well-formed zip. */
function readZip(bytes) {
    const buffer = Buffer.from(bytes);
    let end = -1;
    for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 22 - 0xffff); offset -= 1) {
        if (buffer.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) {
            end = offset;
            break;
        }
    }
    if (end < 0) throw new Error('no end of central directory');
    const count = buffer.readUInt16LE(end + 10);
    let offset = buffer.readUInt32LE(end + 16);
    const entries = new Map();
    for (let index = 0; index < count; index += 1) {
        if (buffer.readUInt32LE(offset) !== CENTRAL_FILE_HEADER) throw new Error(`bad central header at ${offset}`);
        const method = buffer.readUInt16LE(offset + 10);
        const crc = buffer.readUInt32LE(offset + 16);
        const compressedSize = buffer.readUInt32LE(offset + 20);
        const size = buffer.readUInt32LE(offset + 24);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const commentLength = buffer.readUInt16LE(offset + 32);
        const localOffset = buffer.readUInt32LE(offset + 42);
        const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        offset += 46 + nameLength + extraLength + commentLength;

        if (buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) throw new Error(`bad local header for ${name}`);
        const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
        const raw = buffer.subarray(dataStart, dataStart + compressedSize);
        let data;
        if (method === 0) data = Buffer.from(raw);
        else if (method === 8) data = zlib.inflateRawSync(raw);
        else throw new Error(`unsupported method ${method} for ${name}`);
        if (data.length !== size) throw new Error(`size mismatch for ${name}`);
        if (zlib.crc32(data) !== crc) throw new Error(`crc mismatch for ${name}`);
        if (!name.endsWith('/')) entries.set(name, data);
    }
    return entries;
}

module.exports = { readZip };
