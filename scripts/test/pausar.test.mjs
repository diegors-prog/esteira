// A pausa (pausar.mjs) rodando de verdade, com um GitHub falso: onde o comentário fica (na issue ou no PR), quando o
// label muda (só nas etapas da issue), o ajuste pedido na issue (ONDE=issue), que pausa na issue sem mudar o label, e a
// issue que já fechou, onde as etapas da issue não escrevem nada.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { linhaAviso } from '../lib.mjs';
import { montarPausa } from '../mensagens.mjs';
import { rodarScript } from './cli-decidir.mjs';
import { REPOSITORIO, issueCrua, prCru } from './fixtures.mjs';

const SCRIPT = fileURLToPath(new URL('../pausar.mjs', import.meta.url));
const API = `/repos/${REPOSITORIO}`;
const RUN = `https://github.com/${REPOSITORIO}/actions/runs/77`;
const LINHA = linhaAviso(REPOSITORIO, 7, 'Filtro de concluídas');
const MOTIVO = 'o Claude falhou.';

function rodar(args, env = {}, issue = issueCrua()) {
  return rodarScript({
    script: SCRIPT,
    args,
    config: false,
    env: { GITHUB_RUN_ID: '77', ...env },
    rotas: {
      [`GET ${API}/issues/7`]: issue,
      [`GET ${API}/pulls/9`]: prCru(),
      [`POST ${API}/issues/7/labels`]: () => ({ status: 200, corpo: [] }),
      [`DELETE ${API}/issues/7/labels/${encodeURIComponent('esteira:pr-aberto')}`]: () => ({ status: 200, corpo: [] }),
      [`POST ${API}/issues/7/comments`]: () => ({ status: 201, corpo: { id: 1 } }),
      [`POST ${API}/issues/9/comments`]: () => ({ status: 201, corpo: { id: 2 } }),
    },
  });
}

const caminhos = (r) => r.chamadas.map((c) => `${c.metodo} ${c.caminho}`);

describe('pausar.mjs: onde a pausa fica', () => {
  it('ajuste pedido na issue (ONDE=issue): comenta na issue, sem mexer no label, e a instrução aponta a issue', async () => {
    const r = await rodar(['7', 'ajustar', MOTIVO], { ONDE: 'issue' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(caminhos(r), [`GET ${API}/issues/7`, `POST ${API}/issues/7/comments`]);
    const esperado = montarPausa({ etapa: 'ajustar', motivo: MOTIVO, runUrl: RUN, linha: LINHA, onde: 'issue' });
    assert.deepEqual(r.chamadas[1].corpo, { body: esperado.comentario });
    assert.equal(r.saidas.aviso, esperado.aviso);
    assert.match(r.saidas.aviso, /Comente @claude na issue/);
  });

  it('ajuste pedido no PR (ONDE=pr ou sem ONDE) e o corrigir-ci: comenta no PR, com a linha da issue do "Closes"', async () => {
    for (const [etapa, env] of [['ajustar', { ONDE: 'pr' }], ['ajustar', {}], ['corrigir-ci', {}], ['corrigir-ci', { ONDE: 'pr' }]]) {
      const r = await rodar(['9', etapa, MOTIVO], env);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(caminhos(r), [`GET ${API}/pulls/9`, `GET ${API}/issues/7`, `POST ${API}/issues/9/comments`], etapa);
      const esperado = montarPausa({ etapa, motivo: MOTIVO, runUrl: RUN, linha: LINHA });
      assert.deepEqual(r.chamadas[2].corpo, { body: esperado.comentario }, etapa);
      assert.equal(r.saidas.aviso, esperado.aviso, etapa);
    }
  });

  it('etapa da issue (triagem, implementar): troca o label para esteira:pausada e comenta na issue', async () => {
    for (const etapa of ['triagem', 'implementar']) {
      const r = await rodar(['7', etapa, MOTIVO]);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(caminhos(r), [
        `GET ${API}/issues/7`, `POST ${API}/issues/7/labels`,
        `DELETE ${API}/issues/7/labels/${encodeURIComponent('esteira:pr-aberto')}`, `POST ${API}/issues/7/comments`,
      ], etapa);
      assert.deepEqual(r.chamadas[1].corpo, { labels: ['esteira:pausada'] }, etapa);
      const esperado = montarPausa({ etapa, motivo: MOTIVO, runUrl: RUN, linha: LINHA });
      assert.deepEqual(r.chamadas[3].corpo, { body: esperado.comentario }, etapa);
      assert.equal(r.saidas.aviso, esperado.aviso, etapa);
      assert.match(r.saidas.aviso, /Responda "tentar de novo"/, etapa);
    }
  });

  it('etapa da issue com a issue fechada: nenhum label, nenhum comentário, sem aviso; sai 0 com um notice', async () => {
    for (const etapa of ['triagem', 'implementar']) {
      const r = await rodar(['7', etapa, MOTIVO], {}, issueCrua({ state: 'closed' }));
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(caminhos(r), [`GET ${API}/issues/7`], etapa);
      assert.deepEqual(r.saidas, {}, etapa);
      assert.deepEqual(r.avisos, [`::notice::a #7 está fechada: não registrei a pausa nela (${MOTIVO})`], etapa);
      assert.ok(!r.stdout.includes('pausa registrada'), etapa);
    }
  });

  it('o ajuste pedido na issue (ONDE=issue) fica como era, mesmo com a issue fechada: só o comentário, sem label', async () => {
    const r = await rodar(['7', 'ajustar', MOTIVO], { ONDE: 'issue' }, issueCrua({ state: 'closed' }));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(caminhos(r), [`GET ${API}/issues/7`, `POST ${API}/issues/7/comments`]);
    assert.match(r.saidas.aviso, /Comente @claude na issue/);
  });

  it('ONDE fora de pr e issue, ou ONDE=issue numa etapa que não é o ajustar: falha antes da API, sem aviso', async () => {
    const casos = [
      [['7', 'ajustar', MOTIVO], { ONDE: 'issues' }],
      [['7', 'ajustar', MOTIVO], { ONDE: 'PR' }],
      [['9', 'corrigir-ci', MOTIVO], { ONDE: 'issue' }],
      [['7', 'triagem', MOTIVO], { ONDE: 'issue' }],
      [['7', 'implementar', MOTIVO], { ONDE: 'issue' }],
    ];
    for (const [args, env] of casos) {
      const r = await rodar(args, env);
      assert.equal(r.status, 1, JSON.stringify([args, env]));
      assert.deepEqual(r.chamadas, [], JSON.stringify([args, env]));
      assert.deepEqual(r.saidas, {}, JSON.stringify([args, env]));
    }
  });
});
