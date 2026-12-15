import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commitsOrfaos, montarAlertaMain } from '../guarda-main.mjs';
import { labelsFaltando } from '../labels.mjs';
import { LABEL_ALERTA, lerMarcadorBot } from '../lib.mjs';
import { TITULAR } from './fixtures.mjs';

describe('guarda da main', () => {
  it('commit sem PR mergeado na main é órfão', () => {
    const commits = [{ id: 'a1', message: 'via PR' }, { id: 'b2', message: 'direto' }, { id: 'c3', message: 'PR aberto só' }];
    const prs = new Map([
      ['a1', [{ merged_at: '2026-12-12T10:00:00Z', base: { ref: 'main' } }]],
      ['b2', []],
      ['c3', [{ merged_at: null, base: { ref: 'main' } }]],
    ]);
    assert.deepEqual(commitsOrfaos(commits, prs, 'main').map((c) => c.id), ['b2', 'c3']);
  });
  it('alerta com marcador, primeira linha do aviso e link da issue', () => {
    const { titulo, corpo, aviso } = montarAlertaMain({
      orfaos: [{ id: 'b2c3d4e5f6', message: 'hotfix direto\n\ndetalhes' }],
      forcado: false,
      quem: TITULAR.login,
      runUrl: 'https://run',
      urlIssue: 'https://issue',
    });
    assert.equal(titulo, 'Push na main sem PR (1 commit)');
    assert.equal(lerMarcadorBot(corpo).tipo, 'alerta');
    assert.match(corpo, /`b2c3d4e` hotfix direto/);
    assert.equal(aviso.split('\n')[0], '🛠 Esteira · main');
    assert.ok(aviso.endsWith('https://issue'));
  });
});

describe('labels', () => {
  it('só cria o que falta (sem diferenciar maiúsculas)', () => {
    const faltando = labelsFaltando([{ name: 'ESTEIRA:IDEIA' }], [{ nome: 'esteira:ideia' }, LABEL_ALERTA]);
    assert.deepEqual(faltando.map((l) => l.nome), ['esteira:alerta']);
  });
});
