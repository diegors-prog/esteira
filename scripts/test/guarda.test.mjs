import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commitsOrfaos, montarAlertaMain } from '../guarda-main.mjs';
import { labelsFaltando } from '../labels.mjs';
import { LABEL_ALERTA, lerMarcadorBot } from '../lib.mjs';
import { REPOSITORIO, TITULAR } from './fixtures.mjs';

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

describe('labels', () => {
  it('só cria o que falta (sem diferenciar maiúsculas)', () => {
    const faltando = labelsFaltando([{ name: 'ESTEIRA:IDEIA' }], [{ nome: 'esteira:ideia' }, LABEL_ALERTA]);
    assert.deepEqual(faltando.map((l) => l.nome), ['esteira:alerta']);
  });
});
