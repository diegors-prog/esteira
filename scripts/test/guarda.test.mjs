import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { commitsOrfaos, montarAlertaDivergencia, montarAlertaMain } from '../guarda-main.mjs';
import { labelsFaltando } from '../labels.mjs';
import { LABEL_ALERTA, lerMarcadorBot } from '../lib.mjs';
import { rodarScript } from './cli-decidir.mjs';
import { CONFIG, REPOSITORIO, TITULAR } from './fixtures.mjs';

const SCRIPT_GUARDA = fileURLToPath(new URL('../guarda-main.mjs', import.meta.url));
const API = `/repos/${REPOSITORIO}`;

const ORFAO = { id: 'b2c3d4e5f6', message: 'hotfix direto\n\ndetalhes' };

/** Alerta de um push na base 'trunk' do repositório de teste; extra troca qualquer campo. */
function alerta(extra = {}) {
  return montarAlertaMain({
    orfaos: [ORFAO],
    forcado: false,
    quem: TITULAR.login,
    runUrl: 'https://run',
    urlIssue: 'https://issue',
    repositorio: REPOSITORIO,
    base: 'trunk',
    ...extra,
  });
}

describe('guarda da base', () => {
  it('commit sem PR mergeado na base é órfão', () => {
    const commits = [{ id: 'a1', message: 'via PR' }, { id: 'b2', message: 'direto' }, { id: 'c3', message: 'PR aberto só' },
      { id: 'd4', message: 'PR mergeado em outra branch' }];
    const prs = new Map([
      ['a1', [{ merged_at: '2026-12-12T10:00:00Z', base: { ref: 'trunk' } }]],
      ['b2', []],
      ['c3', [{ merged_at: null, base: { ref: 'trunk' } }]],
      ['d4', [{ merged_at: '2026-12-12T10:00:00Z', base: { ref: 'develop' } }]],
    ]);
    assert.deepEqual(commitsOrfaos(commits, prs, 'trunk').map((c) => c.id), ['b2', 'c3', 'd4']);
    assert.deepEqual(commitsOrfaos(commits, prs, 'develop').map((c) => c.id), ['a1', 'b2', 'c3']);
  });
  it('a base é obrigatória: não há uma branch padrão no código', () => {
    for (const base of [undefined, '', null, 7]) {
      assert.throws(() => commitsOrfaos([], new Map(), base), /falta a base/, String(base));
    }
  });
  it('alerta com marcador, a base no título e na dica, a 1ª linha com repositório e base, e o link da issue', () => {
    const { titulo, corpo, aviso } = alerta();
    assert.equal(titulo, 'Push na trunk sem PR (1 commit)');
    assert.equal(lerMarcadorBot(corpo).tipo, 'alerta');
    assert.match(corpo, /`b2c3d4e` hotfix direto/);
    assert.ok(corpo.includes('\nDica: ligue a proteção de branch da trunk (grátis em repositório público).\n'));
    assert.deepEqual(aviso.split('\n'), [
      '🛠 Esteira · pessoa-a/app-exemplo trunk',
      'Push na trunk sem PR (1 commit) (por pessoa-a).',
      '1 commit(s) fora de PR.',
      'https://issue',
    ]);
  });
  it('a mensagem do commit órfão não marca ninguém nem fecha issue (linhaLivre); o autor do push é marcado de propósito', () => {
    const { corpo } = alerta({ orfaos: [{ id: 'abc1234def', message: '@fulano fixes #3 `x <b>\n\ncorpo @outro' }] });
    assert.ok(corpo.includes('\n- `abc1234` <code>@fulano</code> fixes → #3 \\`x &lt;b>\n'), corpo);
    assert.ok(!corpo.includes('@outro'), corpo);
    assert.ok(corpo.includes(`** por @${TITULAR.login}.`), corpo);
  });
  it('push forçado, outra base e mais de um commit', () => {
    const forcado = alerta({ forcado: true, base: 'develop', orfaos: [] });
    assert.equal(forcado.titulo, 'Push forçado na develop');
    assert.deepEqual(forcado.aviso.split('\n'), [
      '🛠 Esteira · pessoa-a/app-exemplo develop',
      'Push forçado na develop (por pessoa-a).',
      'https://issue',
    ]);
    assert.equal(alerta({ orfaos: [ORFAO, { id: 'c3d4e5f6a7', message: 'outro' }] }).titulo, 'Push na trunk sem PR (2 commits)');
  });
  it('com a base main, os textos são os de antes, agora com o repositório na 1ª linha', () => {
    const { titulo, corpo, aviso } = alerta({ base: 'main' });
    assert.equal(titulo, 'Push na main sem PR (1 commit)');
    assert.ok(corpo.includes('Dica: ligue a proteção de branch da main (grátis em repositório público).'));
    assert.equal(aviso.split('\n')[0], '🛠 Esteira · pessoa-a/app-exemplo main');
  });
  it('sem repositório ou com base inválida, lança antes de montar o alerta', () => {
    assert.throws(() => alerta({ repositorio: undefined }), /repositório inválido/);
    assert.throws(() => alerta({ repositorio: 'sem-barra' }), /repositório inválido/);
    for (const base of [undefined, '', 'a b', 'x\ny', '-x', 'a..b']) {
      assert.throws(() => alerta({ base }), /base inválida/, String(base));
    }
  });
});

describe('alerta "chamador e config divergem"', () => {
  it('título com os dois nomes, corpo com marcador, a correção e a execução, e o aviso com a branch do push', () => {
    const { titulo, corpo, aviso } = montarAlertaDivergencia({
      branch: 'main', base: 'trunk', runUrl: 'https://run', urlIssue: 'https://issue', repositorio: REPOSITORIO,
    });
    assert.equal(titulo, 'A guarda roda na main, mas a base do config é trunk');
    assert.equal(lerMarcadorBot(corpo).tipo, 'alerta');
    assert.ok(corpo.includes('**Chamador e config divergem.** O push foi na main, e o `branches.base` do '
      + '`.esteira/config.json` é a trunk.'), corpo);
    assert.ok(corpo.includes('A guarda não conferiu os commits deste push.'), corpo);
    assert.ok(corpo.endsWith('\n[Execução](https://run)'), corpo);
    assert.deepEqual(aviso.split('\n'), [
      '🛠 Esteira · pessoa-a/app-exemplo main',
      'Chamador e config divergem: a guarda roda na main, mas a base do config é trunk.',
      'https://issue',
    ]);
    assert.ok(!montarAlertaDivergencia({ branch: 'main', base: 'trunk', repositorio: REPOSITORIO }).corpo.includes('Execução'));
  });
  it('um nome inválido (o do push ou o do config) lança antes de montar o alerta', () => {
    for (const nome of [undefined, '', 'a b', 'x\ny', '-x', 'a..b']) {
      assert.throws(() => montarAlertaDivergencia({ branch: nome, base: 'trunk', repositorio: REPOSITORIO }), /base inválida/, String(nome));
      assert.throws(() => montarAlertaDivergencia({ branch: 'main', base: nome, repositorio: REPOSITORIO }), /base inválida/, String(nome));
    }
    assert.throws(() => montarAlertaDivergencia({ branch: 'main', base: 'trunk' }), /repositório inválido/);
  });
});

describe('guarda pelo CLI (GitHub falso): o freio, o config e a base do config', () => {
  /** Um push na branch `ref`, com um commit que veio de PR (as rotas dizem se veio). */
  const eventoPush = ({ ref = 'refs/heads/trunk', forced = false } = {}) => ({
    nome: 'push',
    payload: { ref, before: 'a'.repeat(40), after: 'b'.repeat(40), forced, commits: [{ id: 'c1', message: 'via PR' }], sender: TITULAR },
  });
  const comPr = { [`GET ${API}/commits/c1/pulls`]: [{ merged_at: '2026-12-12T10:00:00Z', base: { ref: 'trunk' } }] };
  const abreIssue = (url) => ({
    [`GET ${API}/labels?per_page=100&page=1`]: [{ name: LABEL_ALERTA.nome }],
    [`POST ${API}/issues`]: { html_url: url },
  });
  const rodar = (extra) => rodarScript({ script: SCRIPT_GUARDA, ...extra });
  const issueAberta = (r) => r.chamadas.find((c) => c.metodo === 'POST' && c.caminho === `${API}/issues`);

  it('com o freio ligado, sai 0 sem chamar o GitHub, com o aviso vazio', async () => {
    const r = await rodar({ evento: eventoPush(), env: { ESTEIRA_DESLIGADA: 'true' }, rotas: comPr });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas, []);
    assert.equal(r.saidas.aviso, '');
    assert.equal(r.saidas.canal, undefined);
    assert.ok(r.stdout.includes('freio ligado (variável ESTEIRA_DESLIGADA): nada conferido'), r.stdout);
  });

  it('push na base, tudo de PR: aviso vazio e o canal do config', async () => {
    const r = await rodar({ evento: eventoPush(), rotas: comPr });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.aviso, '');
    assert.equal(r.saidas.canal, CONFIG.aviso.canal);
    assert.equal(issueAberta(r), undefined);
  });

  it('push numa branch que não é a base do config: alerta "chamador e config divergem", sem conferir os commits', async () => {
    const r = await rodar({ evento: eventoPush({ ref: 'refs/heads/main' }), rotas: { ...comPr, ...abreIssue('https://issue/1') } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(issueAberta(r).corpo.title, 'A guarda roda na main, mas a base do config é trunk');
    assert.deepEqual(issueAberta(r).corpo.labels, [LABEL_ALERTA.nome]);
    assert.ok(!r.chamadas.some((c) => c.caminho.includes('/commits/')), 'não confere os commits');
    assert.deepEqual(r.saidas.aviso.split('\n'), [
      '🛠 Esteira · pessoa-a/app-exemplo main',
      'Chamador e config divergem: a guarda roda na main, mas a base do config é trunk.',
      'https://issue/1',
    ]);
    assert.equal(r.saidas.canal, CONFIG.aviso.canal);
  });

  it('um config que não dá para ler (ausente ou inválido) não cala a guarda: o push forçado vira alerta, sem canal', async () => {
    for (const config of [false, '{"versao": 2}', 'não é JSON']) {
      const r = await rodar({ config, evento: eventoPush({ forced: true }), rotas: { ...comPr, ...abreIssue('https://issue/2') } });
      assert.equal(r.status, 0, `${config}: ${r.stderr}`);
      assert.ok(r.stdout.includes('::warning::não consegui ler o .esteira/config.json; a guarda confere os commits sem ele e sem aviso'),
        String(config));
      assert.equal(issueAberta(r).corpo.title, 'Push forçado na trunk', String(config));
      assert.equal(r.saidas.canal, '', String(config));
      assert.match(r.saidas.aviso, /^🛠 Esteira · pessoa-a\/app-exemplo trunk\nPush forçado na trunk \(por pessoa-a\)\./, String(config));
    }
  });
});

describe('labels', () => {
  it('só cria o que falta (sem diferenciar maiúsculas)', () => {
    const faltando = labelsFaltando([{ name: 'ESTEIRA:IDEIA' }], [{ nome: 'esteira:ideia' }, LABEL_ALERTA]);
    assert.deepEqual(faltando.map((l) => l.nome), ['esteira:alerta']);
  });
});
