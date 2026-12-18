// O fim do ajuste (ajuste.mjs) rodando de verdade, com um GitHub falso: o comentário onde o pedido foi feito (no PR
// ou na issue), o aviso e as falhas que não publicam nada (segredo, saída fora do formato, "não consegui").

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { validarAjuste } from '../ajuste.mjs';
import { avisoAjuste, comentarioAjuste } from '../mensagens.mjs';
import { rodarScript } from './cli-decidir.mjs';
import { REPOSITORIO, prCru, saidaAjuste } from './fixtures.mjs';

const SCRIPT = fileURLToPath(new URL('../ajuste.mjs', import.meta.url));
const API = `/repos/${REPOSITORIO}`;
const ANTES = 'a'.repeat(40);
const DEPOIS = 'b'.repeat(40);
const RUN = `https://github.com/${REPOSITORIO}/actions/runs/77`;
const LINHA = `🛠 Esteira · ${REPOSITORIO} #7 Filtro de concluídas`;
const URL_ISSUE = `https://github.com/${REPOSITORIO}/issues/7`;
// Montado em pedaços: o arquivo nunca traz um token com o formato inteiro.
const TOKEN_FALSO = ['gh', 'p_', 'A1b2C3d4'.repeat(5)].join('');

function rodar({ saida = saidaAjuste(), topo = DEPOIS, env = {} } = {}) {
  return rodarScript({
    script: SCRIPT,
    config: false,
    env: {
      ONDE: 'pr', PR: '9', SHA_ANTES: ANTES, GITHUB_RUN_ID: '77',
      SAIDA: typeof saida === 'string' ? saida : JSON.stringify(saida),
      ...env,
    },
    rotas: {
      [`GET ${API}/pulls/9`]: prCru({ head: { ...prCru().head, sha: topo } }),
      [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro de concluídas' },
      [`POST ${API}/issues/9/comments`]: () => ({ status: 201, corpo: { id: 1 } }),
      [`POST ${API}/issues/7/comments`]: () => ({ status: 201, corpo: { id: 2 } }),
    },
  });
}

describe('ajuste.mjs (fim do ajuste, no PR)', () => {
  it('com commit novo: comenta no PR (marcador tipo=ajuste, "Ajustei") e o aviso diz "Ajustei"', async () => {
    const r = await rodar();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas.map((c) => `${c.metodo} ${c.caminho}`),
      [`GET ${API}/pulls/9`, `GET ${API}/issues/7`, `POST ${API}/issues/9/comments`]);
    assert.deepEqual(r.chamadas[2].corpo, { body: comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN }) });
    assert.equal(r.saidas.mudou, 'true');
    assert.equal(r.saidas.aviso, avisoAjuste({ linha: LINHA, pr: 9, urlPR: prCru().html_url, mudou: true, runUrl: RUN, saida: saidaAjuste() }));
    assert.equal(r.saidas.motivo, undefined);
  });

  it('sem commit novo (o topo é o que o portão leu, ou o SHA_ANTES não veio): "Respondi", nunca "Ajustei"', async () => {
    for (const [topo, antes] of [[ANTES, ANTES], [DEPOIS, '']]) {
      const r = await rodar({ topo, env: { SHA_ANTES: antes } });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.saidas.mudou, 'false');
      assert.deepEqual(r.chamadas[2].corpo, { body: comentarioAjuste(saidaAjuste(), { mudou: false, runUrl: RUN }) });
      assert.match(r.saidas.aviso, /Respondi no PR #9, sem commit novo/);
    }
  });

  it('segredo na saída, saída fora do formato ou "não consegui": falha com o motivo, sem chamar a API', async () => {
    const casos = [
      [saidaAjuste({ resumo: `a chave é ${TOKEN_FALSO}` }), /^a saída do ajuste parece conter um segredo \(token do GitHub\); não publiquei nada$/],
      // O segredo vence o formato: a busca é no texto cru, antes de ler o JSON.
      [`{ ${TOKEN_FALSO}`, /^a saída do ajuste parece conter um segredo/],
      ['', /^saída do ajuste inválida: o Claude não devolveu saída estruturada$/],
      ['{', /^saída do ajuste inválida: /],
      [saidaAjuste({ status: 'pronto' }), /^saída do ajuste inválida: \$\.status: valor fora da lista/],
      [saidaAjuste({ resumo: ' \n ' }), /^saída do ajuste inválida: resumo vazio$/],
      [saidaAjuste({ status: 'nao_consegui', resumo: 'faltou\nacesso' }), /^o Claude não conseguiu ajustar: faltou acesso$/],
    ];
    for (const [saida, motivo] of casos) {
      const r = await rodar({ saida });
      assert.equal(r.status, 1, String(motivo));
      assert.deepEqual(r.chamadas, [], String(motivo));
      assert.match(r.saidas.motivo, motivo);
      assert.equal(r.saidas.aviso, undefined);
    }
  });

  it('ONDE que não é pr nem issue, PR ou ISSUE (pela issue) que não é número: falha antes da API, sem motivo', async () => {
    const envs = [
      { ONDE: '' }, { ONDE: 'PR' }, { ONDE: 'issues' }, { PR: 'x' }, { PR: '0' },
      { ONDE: 'issue' }, { ONDE: 'issue', ISSUE: '' }, { ONDE: 'issue', ISSUE: '7a' }, { ONDE: 'issue', ISSUE: '0' },
    ];
    for (const env of envs) {
      const r = await rodar({ env });
      assert.equal(r.status, 1, JSON.stringify(env));
      assert.deepEqual(r.chamadas, [], JSON.stringify(env));
      assert.deepEqual(r.saidas, {}, JSON.stringify(env));
    }
  });

  it('erro da API ao comentar deixa o passo vermelho, sem aviso (o concluir pausa)', async () => {
    const r = await rodarScript({
      script: SCRIPT,
      config: false,
      env: { ONDE: 'pr', PR: '9', SHA_ANTES: ANTES, SAIDA: JSON.stringify(saidaAjuste()) },
      rotas: {
        [`GET ${API}/pulls/9`]: prCru({ head: { ...prCru().head, sha: DEPOIS } }),
        [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro de concluídas' },
        [`POST ${API}/issues/9/comments`]: () => ({ status: 500, corpo: { message: 'erro' } }),
      },
    });
    assert.equal(r.status, 1);
    assert.equal(r.saidas.aviso, undefined);
  });
});

describe('ajuste.mjs pela issue (o pedido feito na issue)', () => {
  const naIssue = { ONDE: 'issue', ISSUE: '7' };

  it('com commit novo: comenta na issue, citando o PR, e o aviso diz "Ajustei o PR"', async () => {
    const r = await rodar({ env: naIssue });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas.map((c) => `${c.metodo} ${c.caminho}`),
      [`GET ${API}/pulls/9`, `GET ${API}/issues/7`, `POST ${API}/issues/7/comments`]);
    const corpo = comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN, citarPr: 9 });
    assert.deepEqual(r.chamadas[2].corpo, { body: corpo });
    assert.match(corpo, /^\*\*Ajustei\*\*: enviei commit novo no PR #9\.$/m);
    assert.equal(r.saidas.mudou, 'true');
    assert.equal(r.saidas.aviso, avisoAjuste({
      linha: LINHA, pr: 9, urlPR: prCru().html_url, mudou: true, runUrl: RUN, saida: saidaAjuste(), issue: 7, urlIssue: URL_ISSUE,
    }));
    assert.match(r.saidas.aviso, /^Ajustei o PR #9: /m);
  });

  it('sem commit novo: "Respondi" na issue, e o aviso aponta a issue', async () => {
    const r = await rodar({ topo: ANTES, env: naIssue });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.mudou, 'false');
    assert.equal(r.chamadas[2].caminho, `${API}/issues/7/comments`);
    assert.deepEqual(r.chamadas[2].corpo, { body: comentarioAjuste(saidaAjuste(), { mudou: false, runUrl: RUN, citarPr: 9 }) });
    assert.match(r.saidas.aviso, new RegExp(`Respondi na issue #7, sem commit novo: ${URL_ISSUE}\\.`));
  });

  it('as mesmas travas antes da API: segredo e "não consegui" não comentam nada na issue', async () => {
    for (const saida of [saidaAjuste({ resumo: `a chave é ${TOKEN_FALSO}` }), saidaAjuste({ status: 'nao_consegui' })]) {
      const r = await rodar({ saida, env: naIssue });
      assert.equal(r.status, 1);
      assert.deepEqual(r.chamadas, []);
      assert.ok(r.saidas.motivo);
    }
  });
});

describe('validarAjuste', () => {
  it('aceita a saída do schema e devolve o valor; recusa resumo vazio e campo faltando', () => {
    assert.deepEqual(validarAjuste(JSON.stringify(saidaAjuste())), { ok: true, valor: saidaAjuste() });
    assert.deepEqual(validarAjuste(saidaAjuste({ resumo: '' })), { ok: false, erros: ['resumo vazio'] });
    const { testes, ...semTestes } = saidaAjuste();
    assert.ok(testes);
    assert.deepEqual(validarAjuste(semTestes), { ok: false, erros: ['$.testes: obrigatório'] });
  });
});
