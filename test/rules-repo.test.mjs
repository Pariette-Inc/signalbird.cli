// Kural deposu (PROTOCOL.md §9.1): projenin CLAUDE.md'si `@../<depo>/…` ile
// yandaki depoyu yükler. O depo hedef dalı taşımasa da okunmak üzere gelir.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitUrlRewriteEnv, makeRepo, sh, tmp } from './helpers.mjs';

const base = tmp();
Object.assign(process.env, gitUrlRewriteEnv(base), { SIGNALBIRD_HOME: join(base, 'home'), SIGNALBIRD_CONFIG: join(base, 'home', 'config.json') });

const { prepare, finalize, removeJob, readMarker } = await import('../src/fix/workspace.mjs');
const { buildPrompt } = await import('../src/fix/prompt.mjs');

/** Uzak depoya dosya ekler (geliştiricinin yerel klonu eski kalır). */
function pushFile(name, file, text, branches) {
  const seed = join(base, 'seed', name);
  writeFileSync(join(seed, file), text);
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', file);
  for (const b of branches) sh(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${b}`);
}

const { project } = makeRepo(base, 'shop.api', { branches: ['main', 'test'] });
makeRepo(base, 'shop.web', { branches: ['main', 'test'] });
makeRepo(base, 'shop.docs', { branches: ['main'] });
makeRepo(base, 'shopcms', { branches: ['main'] }); // kural deposu: adı klasörle aynı değil
const foreign = makeRepo(base, 'foreign', { branches: ['main'] });
sh(foreign.local, 'remote', 'set-url', 'origin', 'https://github.com/Baskasi/foreign.git');

pushFile('shop.api', 'CLAUDE.md', '# shop.api\n\n@../shopcms/AGENTS.md\n@../shopcms/yok.md\n@../foreign/AGENTS.md\n@../../disari/x.md\n@../olmayan/AGENTS.md\n', ['main', 'test']);
pushFile('shopcms', 'AGENTS.md', 'KURAL 1\n', ['main']);

const workdir = join(base, 'work');
const link = { root: project, base: null, repos: null };
const job = (code, target_base) => ({ id: code, code, source: 'manual', title: 'x', description: 'y', target_base });
const never = () => assert.fail('PR açılmamalı');

test('hedef dalı taşımayan kural deposu okunmak üzere gelir, iş reposu olmaz', () => {
  const logs = [];
  const ws = prepare({ job: job('SBF-R1', 'test'), link, workdir, log: (m) => logs.push(m) });
  assert.deepEqual(ws.repos.map((r) => r.name), ['shop.api', 'shop.web']);
  assert.deepEqual(ws.refs.map((r) => [r.name, r.base, r.files]), [['shopcms', 'main', ['AGENTS.md']]]);
  // Uzaktaki güncel hâl; yerel klonda bu dosya hiç yok.
  assert.equal(readFileSync(join(ws.repos[0].clone, '..', 'shopcms', 'AGENTS.md'), 'utf8'), 'KURAL 1\n');
  assert.ok(!existsSync(join(ws.dir, 'foreign')) && !existsSync(join(ws.dir, 'shop.docs')));
  assert.match(logs.join('\n'), /foreign: başka bir GitHub hesabına ait/);
  assert.match(logs.join('\n'), /olmayan: kural deposu bu bilgisayarda yok/);

  const prompt = buildPrompt({ job: job('SBF-R1', 'test'), ws });
  assert.match(prompt, /\.\/shopcms\/AGENTS\.md/);
  assert.match(prompt, /YALNIZ OKU/);

  // Ajan kural kopyasını değiştirse de PR açılmaz ve klasör kalmaz.
  writeFileSync(join(ws.refs[0].clone, 'AGENTS.md'), 'bozuk\n');
  const fin = finalize({ job: job('SBF-R1'), ws, title: 't', body: 'b', openPr: never });
  assert.deepEqual(fin, { prs: [], problems: [], touched: [] });
  assert.ok(!existsSync(ws.dir));
});

test('repos kısıtında kural deposu yine gelir, tek repoda yol doğru yazılır', () => {
  const ws = prepare({ job: job('SBF-R2', null), link: { ...link, repos: ['shop.api'] }, workdir });
  assert.deepEqual(ws.repos.map((r) => r.name), ['shop.api']);
  assert.deepEqual(ws.refs.map((r) => r.name), ['shopcms']);
  assert.match(buildPrompt({ job: job('SBF-R2'), ws }), /- \.\/shop\.api {2}\(/);
});

test('hedef dal seçilmemişse kural deposu eskisi gibi iş reposudur', () => {
  const ws = prepare({ job: job('SBF-R3', null), link, workdir });
  assert.ok(ws.repos.some((r) => r.name === 'shopcms'));
  assert.deepEqual(ws.refs, []);
});

test('kural deposu, dalı olmayan işi kurtarmaz', () => {
  assert.throws(() => prepare({ job: job('SBF-R4', 'live'), link, workdir }), /"live" dalı/);
});

test('CLAUDE.md kural deposu istemiyorsa fazladan klon yok', () => {
  const ws = prepare({ job: job('SBF-R5', 'test'), link: { ...link, repos: ['shop.web'] }, workdir });
  assert.deepEqual(ws.refs, []);
  assert.ok(!existsSync(join(ws.dir, 'shopcms')));
});

test('yarım kalan işte değişmiş kural kopyası temizliği engellemez, takipte yenilenir', () => {
  const j = job('SBF-R6', 'test');
  let ws = prepare({ job: j, link, workdir });
  writeFileSync(join(ws.refs[0].clone, 'AGENTS.md'), 'bozuk\n');
  ws = prepare({ job: j, link, workdir });
  assert.equal(readFileSync(join(ws.refs[0].clone, 'AGENTS.md'), 'utf8'), 'KURAL 1\n');

  writeFileSync(join(ws.refs[0].clone, 'AGENTS.md'), 'bozuk\n');
  assert.deepEqual(readMarker(ws.dir).refs, ['shopcms']);
  assert.deepEqual(removeJob(workdir, j.code).kept, []);
  assert.ok(!existsSync(ws.dir));
});

test('hedef dal kaldırılınca kural kopyası temiz iş kopyasına döner', () => {
  const j = job('SBF-R7', 'test');
  const first = prepare({ job: j, link, workdir });
  writeFileSync(join(first.refs[0].clone, 'AGENTS.md'), 'bozuk\n');
  const ws = prepare({ job: { ...j, target_base: null }, link, workdir });
  const meta = ws.repos.find((r) => r.name === 'shopcms');
  assert.equal(readFileSync(join(meta.clone, 'AGENTS.md'), 'utf8'), 'KURAL 1\n');
  assert.equal(sh(meta.clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'janet/SBF-R7');
});
