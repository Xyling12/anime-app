// Межрепозиторная проверка восьми пользовательских текстов без сборки Next и сетевых запросов.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createLegalHandlers, LEGAL_UPDATED } from '../server/legal-pages.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = path.resolve(root, '../anipulse-web');
const webRequire = createRequire(path.join(web, 'package.json'));
const ts = webRequire('typescript');
const { renderToStaticMarkup } = webRequire('react-dom/server');
const legal = {
  operatorName: 'Оператор <QA>', operatorAddress: '', operatorInn: '',
  serverCountry: 'Российская Федерация', contact: 'qa@example.invalid', updated: LEGAL_UPDATED,
};

// Страницы и источник реквизитов настоящие. Зависимости Next и HTTP заменены локально.
function renderModule(file, bindings, globals = {}) {
  const fileName = path.join(web, 'src', file);
  const compiled = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName, reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS, esModuleInterop: true,
    },
  });
  assert.equal(compiled.diagnostics.length, 0, file);
  const exports = {};
  runInNewContext(compiled.outputText, {
    ...globals, exports,
    require(name) {
      if (name === 'react/jsx-runtime') return webRequire(name);
      if (name === 'next/link') return 'a';
      if (name === '@/lib/meta') return { SITE_URL: 'https://example.invalid', pageMeta: x => x };
      if (name === '@/lib/app-meta') return { safeJsonLd: JSON.stringify };
      assert.ok(Object.hasOwn(bindings, name), 'Неожиданная зависимость ' + name);
      return bindings[name];
    },
  }, { filename: fileName });
  return exports;
}

const layout = renderModule('components/LegalLayout.tsx', {});
function webSource(reply) {
  return renderModule('lib/legal.ts', { './api': { GATEWAY_INTERNAL: 'https://example.invalid/' } }, {
    AbortSignal, fetch: async url => {
      assert.equal(url, 'https://example.invalid/legal');
      return reply();
    },
  });
}

function gatewayInfo(config) {
  const handlers = createLegalHandlers({
    loadJson: (_, defaults) => config === undefined ? defaults : config,
    jsonRes: (_, status, info) => { assert.equal(status, 200); return info; },
  });
  return handlers.handleLegalInfo({ setHeader() {} });
}

async function webPage(route, source) {
  const page = renderModule('app/' + route + '/page.tsx', {
    '@/components/LegalLayout': layout, '@/lib/legal': source,
  });
  return renderToStaticMarkup(await page.default());
}

async function webDocument(route) {
  const html = await webPage(route, webSource(() => Response.json(gatewayInfo(legal))));
  assert.ok(html.includes('Оператор &lt;QA&gt;') && html.includes('mailto:' + legal.contact), route);
  assert.ok(html.includes(LEGAL_UPDATED), route);
  const body = html.match(/<article\b[^>]*>([\s\S]+?)<\/article>/)?.[1];
  assert.ok(body, route);
  return body;
}

function gatewayPage(name, config) {
  const handlers = createLegalHandlers({ loadJson: () => config });
  let body;
  handlers[name]({
    writeHead(status, headers) {
      assert.equal(status, 200);
      assert.match(headers['Content-Type'], /^text\/html/);
    },
    end(html) { body = html; },
  });
  return body;
}

function gatewayDocument(name) {
  const body = gatewayPage(name, legal);
  assert.ok(body.includes(LEGAL_UPDATED), name);
  assert.ok(body.includes('Оператор &lt;QA&gt;') && body.includes('mailto:' + legal.contact), name);
  return body;
}

const tvPage = file => readFileSync(path.join(root, 'store-assets/yandex-tv', file), 'utf8');

export const policies = {
  web: await webDocument('privacy'),
  gateway: gatewayDocument('handlePrivacyPage'),
  tv: tvPage('privacy.html'),
};
export const consents = {
  webConsent: await webDocument('personal-data-consent'),
  gatewayConsent: gatewayDocument('handleConsentPage'),
};
export const terms = {
  webTerms: await webDocument('terms'),
  gatewayTerms: gatewayDocument('handleTermsPage'),
  tvTerms: tvPage('eula.html'),
};
export { gatewayInfo, gatewayPage, legal, webPage, webSource };
