import { basename, resolve } from 'node:path';

// Не сохраняем содержимое ошибок, пользовательские данные и вывод фикстур.
export default async function* q1Events(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    yield JSON.stringify({
      name: data.name,
      depth: data.nesting,
      location: data.file && basename(data.file) + ':' + Number(data.line || 0),
      state: data.skip || data.todo ? 'skip' : type === 'test:pass' ? 'pass' : 'fail',
      fileOnly: Boolean(data.file && resolve(data.name) === resolve(data.file)),
    }) + '\n';
  }
}
