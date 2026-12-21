// @ts-nocheck
import { execFile } from 'node:child_process';

const missing = new Set();

function convert(command: string, args: string[], input: Buffer): Promise<Buffer | null> {
  return new Promise(resolve => {
    const child = execFile(command, args, {
      encoding: 'buffer', windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024
    }, (error, output) => {
      if (error?.code === 'ENOENT') missing.add(command);
      resolve(error ? null : output);
    });
    // 编码器提前退出时，写端可能先收到 EPIPE。以退出结果为准。
    child.stdin?.on('error', () => {}).end(input);
  });
}

export async function encodeWebp(input: Buffer, kind: 'profileIcon' | 'backgroundArt'): Promise<Buffer | null> {
  const avatar = kind === 'profileIcon';
  const quality = avatar ? '92' : '90';
  const ffmpeg = process.env.LOL_CARD_FFMPEG || 'ffmpeg';
  const cwebpArgs = avatar
    ? ['-quiet', '-q', quality, '-m', '6', '-resize', '160', '160', '-o', '-', '--', '-']
    : ['-quiet', '-q', quality, '-m', '6', '-sharp_yuv', '-o', '-', '--', '-'];
  const ffmpegArgs = [
    '-v', 'error', '-f', 'image2pipe', '-i', 'pipe:0', '-frames:v', '1',
    ...(avatar ? ['-vf', 'scale=160:160:flags=lanczos'] : []),
    '-c:v', 'libwebp', '-quality', quality, '-compression_level', '6', '-f', 'webp', 'pipe:1'
  ];
  const codecs = [
    ['cwebp', cwebpArgs],
    [ffmpeg, ffmpegArgs]
  ];
  for (const [command, args] of codecs) {
    if (missing.has(command)) continue;
    const bytes = await convert(command, args, input);
    if (bytes?.length > 20 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length) return bytes;
  }
  return null;
}

export async function optimizeImage(uri: string | null, kind: 'profileIcon' | 'backgroundArt', encode: (input: Buffer, kind: 'profileIcon' | 'backgroundArt') => Promise<Buffer | null> = encodeWebp): Promise<string | null> {
  if (!/^data:image\/(?:png|jpeg);base64,/.test(uri)) return uri;
  const input = Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');
  const output = await encode(input, kind).catch(() => null);
  if (!output || output.length >= input.length) return uri;
  const webp = 'data:image/webp;base64,' + output.toString('base64');
  return webp.length < uri.length ? webp : uri;
}




