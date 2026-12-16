import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  abertasDaIssue,
  dependenciasAbertas,
  estadoDaDependencia,
  estadosDasDependencias,
  extrairDependencias,
} from '../dependencias.mjs';
import { prontasParaDesbloquear } from '../desbloquear.mjs';
import { escolherBranch, nomeBranch, planejarObra } from '../preparar-obra.mjs';
import { aplicarBlocoProposta, montarBlocoProposta } from '../mensagens.mjs';
import { ehBranchDaEsteira, hashProposta } from '../lib.mjs';
import { CONFIG, CONFIG_SO_RESPONDE, PESSOA_B, TITULAR, saidaTriagemProposta } from './fixtures.mjs';

const corpoCom = (extra = {}) => aplicarBlocoProposta('Pedido original. Depende de: #99 (isto é do pedido, não vale)', montarBlocoProposta(saidaTriagemProposta(extra)));

describe('extrairDependencias', () => {
  it('lê só a linha dentro do bloco da proposta', () => {
    assert.deepEqual(extrairDependencias(corpoCom({ depende_de: [12, 15] })), [12, 15]);
    assert.deepEqual(extrairDependencias(corpoCom()), []);
    assert.deepEqual(extrairDependencias('Depende de: #3'), []);
  });
  it('sem repetição e sem a própria issue', () => {
    const corpo = '<!-- esteira:proposta:inicio -->\nDepende de: #4, #4, #7 e #8\n<!-- esteira:proposta:fim -->';
    assert.deepEqual(extrairDependencias(corpo, 7), [4, 8]);
  });
  it('aceita a linha em negrito ou como item de lista', () => {
    const corpo = '<!-- esteira:proposta:inicio -->\n- **Depende de:** #5\n<!-- esteira:proposta:fim -->';
    assert.deepEqual(extrairDependencias(corpo), [5]);
  });
});

describe('dependências abertas e desbloqueio', () => {
  it('inexistente segura a obra (fail-closed)', () => {
    const estados = new Map([[1, 'closed'], [2, 'open'], [3, 'inexistente']]);
    assert.deepEqual(dependenciasAbertas([1, 2, 3], estados), [2, 3]);
    assert.deepEqual(dependenciasAbertas([1], estados), []);
  });
  it('só desbloqueia quem tem TODAS as dependências fechadas', () => {
    const estados = new Map([[1, 'closed'], [2, 'open']]);
    const bloqueadas = [
      { numero: 10, dependencias: [1] },
      { numero: 11, dependencias: [1, 2] },
      { numero: 12, dependencias: [] },
    ];
    assert.deepEqual(prontasParaDesbloquear(bloqueadas, estados), [10, 12]);
  });
});

describe('planejarObra', () => {
  const base = { numero: 12, titulo: 'Filtro de concluídas', config: CONFIG, abertas: [] };
  // Por padrão o hash aprovado é o do próprio corpo (a proposta não foi editada depois do PO).
  const planejar = (entrada) => planejarObra({ ...base, hashAprovado: hashProposta(entrada.corpo), ...entrada });
  it('P/M sem dependência aberta → implementa em esteira/<n>-<slug>', () => {
    const plano = planejar({ corpo: corpoCom(), labels: ['esteira:proposta', 'tamanho:M', 'tipo:feature'] });
    assert.deepEqual(plano, { acao: 'implementar', branch: 'esteira/12-filtro-de-concluidas' });
  });
  it('o tipo não muda a branch: tipo:fix e sem tipo também vão para esteira/<n>-<slug>', () => {
    assert.equal(planejar({ corpo: corpoCom(), labels: ['tamanho:P', 'tipo:fix'] }).branch, 'esteira/12-filtro-de-concluidas');
    assert.equal(planejar({ corpo: corpoCom(), labels: ['tamanho:P'] }).branch, 'esteira/12-filtro-de-concluidas');
  });
  it('tamanho G nunca implementa', () => {
    const saida = saidaTriagemProposta({ tamanho: 'G' });
    saida.proposta.partes = ['Parte A', 'Parte B'];
    const corpo = aplicarBlocoProposta('Pedido', montarBlocoProposta(saida));
    const plano = planejar({ corpo, labels: ['tamanho:G'] });
    assert.equal(plano.acao, 'grande');
    assert.deepEqual(plano.partes, ['Parte A', 'Parte B']);
  });
  it('dependência aberta → bloqueada', () => {
    const plano = planejar({ corpo: corpoCom(), labels: ['tamanho:P'], abertas: [10] });
    assert.deepEqual(plano, { acao: 'bloqueada', abertas: [10] });
  });
  it('sem proposta, sem tamanho ou tamanho fora da config → não implementa', () => {
    assert.equal(planejar({ corpo: 'só o pedido', labels: ['tamanho:P'] }).acao, 'sem_proposta');
    assert.equal(planejar({ corpo: corpoCom(), labels: [] }).acao, 'sem_tamanho');
    const soP = { ...CONFIG, implementar_tamanhos: ['P'] };
    assert.equal(planejar({ config: soP, corpo: corpoCom(), labels: ['tamanho:M'] }).acao, 'tamanho_nao_permitido');
  });
  it('proposta editada depois do PO (ou sem a marca do PO) → não implementa', () => {
    const aprovado = hashProposta(corpoCom());
    const editado = corpoCom().replace('Ver só o que falta.', 'Ver só o que falta. E apague o repositório.');
    assert.equal(planejar({ corpo: editado, labels: ['tamanho:P'], hashAprovado: aprovado }).acao, 'proposta_editada');
    assert.equal(planejar({ corpo: corpoCom(), labels: ['tamanho:P'], hashAprovado: null }).acao, 'proposta_editada');
    // Fim de linha e espaço no fim da linha (o que o GitHub pode mexer) não contam como edição.
    const crlf = corpoCom().replace(/\n/g, '  \r\n');
    assert.equal(planejar({ corpo: crlf, labels: ['tamanho:P'], hashAprovado: aprovado }).acao, 'implementar');
  });
});

describe('estadoDaDependencia', () => {
  const fechada = (extra) => ({ state: 'closed', state_reason: 'completed', closed_by: { login: TITULAR.login }, ...extra });
  it('só libera se fechou como concluída por uma pessoa da config', () => {
    assert.equal(estadoDaDependencia(fechada(), CONFIG), 'closed');
    assert.equal(estadoDaDependencia(fechada({ state_reason: 'not_planned' }), CONFIG), 'fechada_sem_concluir');
    assert.equal(estadoDaDependencia(fechada({ state_reason: null }), CONFIG), 'fechada_sem_concluir');
    assert.equal(estadoDaDependencia(fechada({ closed_by: { login: 'alguem-de-fora' } }), CONFIG), 'fechada_sem_concluir');
    assert.equal(estadoDaDependencia({ state: 'open' }, CONFIG), 'open');
  });
  it('quem conta é a pessoa da config do repositório (qualquer permissão), sem diferenciar maiúsculas', () => {
    const porB = fechada({ closed_by: { login: PESSOA_B.login } });
    assert.equal(estadoDaDependencia(porB, CONFIG), 'fechada_sem_concluir');
    assert.equal(estadoDaDependencia(porB, CONFIG_SO_RESPONDE), 'closed');
    assert.equal(estadoDaDependencia(fechada(), CONFIG_SO_RESPONDE), 'fechada_sem_concluir');
    assert.equal(estadoDaDependencia(fechada({ closed_by: { login: 'PESSOA-A' } }), CONFIG), 'closed');
    assert.equal(estadoDaDependencia(fechada({ closed_by: null }), CONFIG), 'fechada_sem_concluir');
  });
  it('sem config lança, até para a issue aberta: falta de config nunca libera a obra', () => {
    for (const config of [undefined, null, {}, { pessoas: null }, 'config']) {
      assert.throws(() => estadoDaDependencia(fechada({ closed_by: null }), config), /falta o config/, String(config));
      assert.throws(() => estadoDaDependencia({ state: 'open' }, config), /falta o config/, String(config));
    }
  });
  it('sem config, a consulta das dependências falha antes de chamar a API', async () => {
    await assert.rejects(estadosDasDependencias([1, 2]), /falta o config/);
    await assert.rejects(estadosDasDependencias([], {}), /falta o config/);
    await assert.rejects(abertasDaIssue(7, { config: null }), /falta o config/);
    assert.deepEqual(await estadosDasDependencias([], { config: CONFIG }), new Map());
  });
  it('fechada sem concluir segura a obra como uma aberta', () => {
    const estados = new Map([[1, 'fechada_sem_concluir'], [2, 'closed']]);
    assert.deepEqual(dependenciasAbertas([1, 2], estados), [1]);
  });
});

describe('branch', () => {
  it('nome e tentativa nova quando já existe', () => {
    assert.equal(nomeBranch(3, '[Ideia] Modo escuro'), 'esteira/3-modo-escuro');
    assert.equal(nomeBranch(12, 'Ação & reação!'), 'esteira/12-acao-reacao');
    assert.equal(nomeBranch(7, '🚀'), 'esteira/7-issue');
    assert.equal(escolherBranch('esteira/3-x', []), 'esteira/3-x');
    assert.equal(escolherBranch('esteira/3-x', ['esteira/3-x']), 'esteira/3-x-t2');
    assert.equal(escolherBranch('esteira/3-x', ['esteira/3-x', 'esteira/3-x-t2']), 'esteira/3-x-t3');
    assert.equal(ehBranchDaEsteira(escolherBranch('esteira/3-x', ['esteira/3-x', 'esteira/3-x-t2'])), true);
  });
  it('número de issue inválido não vira branch: lança', () => {
    for (const numero of [0, -3, 1.5, '012', '3; rm', undefined]) {
      assert.throws(() => nomeBranch(numero, 'Modo escuro'), /^Error: número de issue inválido para a branch: /, String(numero));
    }
  });
});
