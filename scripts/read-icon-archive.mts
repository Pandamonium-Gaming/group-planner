import { createReadStream } from 'node:fs';
import { MAX_GROUP_ICON_BYTES } from '../src/server/groups/icon-validation.ts';

const PREFIX = '{"format":1,"objects":[';
const MAX_RECORD_LENGTH = Math.ceil(MAX_GROUP_ICON_BYTES / 3) * 4 + 4096;

export async function* readIconArchive(path: string): AsyncGenerator<unknown> {
  let state: 'prefix' | 'first' | 'next' | 'record' | 'separator' | 'suffix' | 'done' = 'prefix';
  let prefixPosition = 0;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let finished = false;
  let length = 0;
  let parts: string[] = [];
  for await (const chunk of createReadStream(path, { encoding: 'utf8' })) {
    let start = state === 'record' ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const character = chunk[i];
      if (state === 'prefix') {
        if (character !== PREFIX[prefixPosition++]) throw new Error('Invalid online icon archive');
        if (prefixPosition === PREFIX.length) state = 'first';
        continue;
      }
      if (state === 'first' || state === 'next') {
        if (character === ']' && state === 'first') {
          state = 'suffix';
          continue;
        }
        if (character !== '{') throw new Error('Invalid online icon archive');
        state = 'record';
        start = i;
        depth = 0;
        quoted = false;
        escaped = false;
        length = 0;
        parts = [];
      }
      if (state === 'record') {
        if (++length > MAX_RECORD_LENGTH) throw new Error('Online icon archive entry is too large');
        if (quoted) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') quoted = false;
        } else if (character === '"') quoted = true;
        else if (character === '{') depth++;
        else if (character === '}' && --depth === 0) {
          parts.push(chunk.slice(start, i + 1));
          state = 'separator';
          start = -1;
          yield JSON.parse(parts.join('')) as unknown;
          parts = [];
        }
        continue;
      }
      if (state === 'separator') {
        if (character === ',') state = 'next';
        else if (character === ']') state = 'suffix';
        else throw new Error('Invalid online icon archive');
        continue;
      }
      if (state === 'suffix') {
        if (character !== '}') throw new Error('Invalid online icon archive');
        state = 'done';
        finished = true;
        continue;
      }
      throw new Error('Invalid online icon archive');
    }
    if (state === 'record') parts.push(chunk.slice(start));
  }
  if (!finished) throw new Error('Incomplete online icon archive');
}
