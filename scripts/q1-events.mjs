import { resolve } from 'node:path';

// Сохраняем только результат, глубину и имя. Вывод тестов и данные фикстур сюда не попадают.
export default async function* q1Events(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    yield JSON.stringify({
      name: data.name,
      depth: data.nesting,
      state: data.skip || data.todo ? 'skip' : type === 'test:pass' ? 'pass' : 'fail',
      fileOnly: Boolean(data.file && resolve(data.name) === resolve(data.file)),
    }) + '\n';
  }
}
