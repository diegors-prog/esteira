import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTRATO,
  MAX_ANOTACOES_CONFIG,
  MODOS,
  decidir,
  erroDaCredencial,
  errosDoContrato,
  exigirBaseProtegida,
  filtroInicial,
  linhaDaDecisao,
  linhaPara,
  numeroDoEvento,
  pessoasCom,
  relatorioDeConfigInvalida,
  saidasDoConfig,
} from '../autorizar.mjs';
import { ErroDeConfig, resumoDosErros, validarConfig } from '../config.mjs';
import { marcadorBot } from '../lib.mjs';
import {
  BOT_ACTIONS,
  CONFIG,
  CONFIG_SO_RESPONDE,
  ESTRANHO,
  ISSUE_ABERTA,
  PESSOA_B,
  REPOSITORIO,
  TITULAR,
  comentario,
  eventoComentario,
  eventoDispatch,
  eventoLabel,
} from './fixtures.mjs';

const SCRIPT = fileURLToPath(new URL('../autorizar.mjs', import.meta.url));

const pausa = (etapa) => comentario(BOT_ACTIONS, `${marcadorBot('pausa', { etapa })}\nParei.`);
const perguntas = () => comentario(BOT_ACTIONS, `${marcadorBot('perguntas')}\n1. ?`);

function triagem(evento, { labels = [], comentarios = [], ator = TITULAR.login, issue = ISSUE_ABERTA, config = CONFIG } = {}) {
  return decidir({ modo: 'triagem', evento, config, labels, comentarios, ator, issue });
}

function implementar(evento, { labels = [], comentarios = [], ator = TITULAR.login, issue = ISSUE_ABERTA, config = CONFIG } = {}) {
  return decidir({ modo: 'implementar', evento, config, labels, comentarios, ator, issue });
}

describe('decidir · triagem', () => {
  it('label esteira:ideia posto por quem pode pedir → roda na rodada 1', () => {
    const r = triagem(eventoLabel('esteira:ideia'), { labels: ['esteira:ideia'] });
    assert.equal(r.rodar, true);
    assert.equal(r.acao, 'triar');
    assert.equal(r.issue, 7);
    assert.equal(r.rodada, 1);
  });
  it('estranho é ignorado em silêncio (label e comentário)', () => {
    assert.equal(triagem(eventoLabel('esteira:ideia', { sender: ESTRANHO })).rodar, false);
    const r = triagem(eventoComentario('minha resposta', { user: ESTRANHO }), { labels: ['esteira:perguntas'] });
    assert.equal(r.rodar, false);
    assert.equal(r.motivo, 'pessoa não autorizada');
  });
  it('bot e marcador da esteira saem cedo (anti-loop)', () => {
    assert.equal(triagem(eventoComentario('oi', { user: BOT_ACTIONS }), { labels: ['esteira:perguntas'] }).rodar, false);
    assert.equal(triagem(eventoLabel('esteira:ideia', { sender: BOT_ACTIONS })).rodar, false);
    const forjado = eventoComentario(`${marcadorBot('perguntas')}\nresposta`);
    assert.equal(triagem(forjado, { labels: ['esteira:perguntas'] }).motivo, 'comentário da esteira');
  });
  it('resposta em esteira:perguntas roda e conta a rodada', () => {
    const r = triagem(eventoComentario('2: sim'), { labels: ['esteira:perguntas'], comentarios: [perguntas()] });
    assert.equal(r.rodar, true);
    assert.equal(r.acao, 'resposta');
    assert.equal(r.rodada, 2);
  });
  it('comentário em esteira:proposta é ajuste; aprovação fica para o implementar', () => {
    assert.equal(triagem(eventoComentario('troca o botão de lugar'), { labels: ['esteira:proposta'] }).acao, 'ajustar_proposta');
    const r = triagem(eventoComentario('Aprovado!'), { labels: ['esteira:proposta'] });
    assert.equal(r.rodar, false);
    assert.equal(r.motivo, 'aprovação é do implementar');
  });
  it('comentário em PR é ignorado', () => {
    assert.equal(triagem(eventoComentario('oi', { pr: true }), { labels: ['esteira:perguntas'] }).rodar, false);
  });
  it('estado errado não roda (ideia, pr-aberto)', () => {
    assert.equal(triagem(eventoComentario('oi'), { labels: ['esteira:pr-aberto'] }).rodar, false);
    assert.equal(triagem(eventoComentario('oi'), { labels: [] }).rodar, false);
    assert.equal(triagem(eventoLabel('esteira:ideia'), { labels: ['esteira:ideia', 'esteira:implementando'] }).rodar, false);
  });
  it('issue fechada não roda', () => {
    const r = triagem(eventoComentario('oi'), { labels: ['esteira:perguntas'], issue: { ...ISSUE_ABERTA, estado: 'closed' } });
    assert.equal(r.rodar, false);
  });
  it('"tentar de novo" só retoma se a última pausa foi da triagem', () => {
    const ok = triagem(eventoComentario('Tentar de novo.'), { labels: ['esteira:pausada'], comentarios: [pausa('implementar'), pausa('triagem')] });
    assert.equal(ok.rodar, true);
    assert.equal(ok.acao, 'tentar_de_novo');
    const outra = triagem(eventoComentario('tentar de novo'), { labels: ['esteira:pausada'], comentarios: [pausa('implementar')] });
    assert.equal(outra.rodar, false);
    const semComando = triagem(eventoComentario('e aí?'), { labels: ['esteira:pausada'], comentarios: [pausa('triagem')] });
    assert.equal(semComando.rodar, false);
  });
  it('responder exige a permissão "responder"', () => {
    const resposta = eventoComentario('resposta', { user: PESSOA_B });
    const r = triagem(resposta, { labels: ['esteira:perguntas'], config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login });
    assert.equal(r.rodar, true);
    assert.equal(r.acao, 'resposta');
    // Quem não está no config não responde, mesmo sendo a pessoa de outro config.
    const fora = triagem(resposta, { labels: ['esteira:perguntas'], ator: PESSOA_B.login });
    assert.equal(fora.rodar, false);
    assert.equal(fora.motivo, 'pessoa não autorizada');
  });
  it('quem só responde não pede: label e disparo manual são ignorados', () => {
    const label = triagem(eventoLabel('esteira:ideia', { sender: PESSOA_B }), { config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login });
    assert.equal(label.motivo, 'pessoa não autorizada');
    const manual = triagem(eventoDispatch(7, PESSOA_B), { config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login });
    assert.equal(manual.motivo, 'pessoa não autorizada');
  });
  it('workflow_dispatch: pessoa com "pedir" roda; input inválido não', () => {
    assert.equal(triagem(eventoDispatch(7), { labels: ['esteira:ideia'] }).acao, 'manual');
    assert.equal(triagem(eventoDispatch(7, ESTRANHO), { ator: ESTRANHO.login }).rodar, false);
    assert.equal(filtroInicial({ modo: 'triagem', evento: eventoDispatch('7; echo'), config: CONFIG, ator: TITULAR.login }).rodar, false);
  });
  it('workflow_dispatch: "#7", como o GitHub mostra a issue, também roda', () => {
    assert.equal(triagem(eventoDispatch('#7')).acao, 'manual');
  });
});

describe('decidir · implementar', () => {
  it('aprovação com acento e pontuação, de quem pode aprovar, em proposta → roda', () => {
    for (const texto of ['Aprovado!', 'aprovada.', 'APROVO', 'Pode implementar 🚀', 'aprovado, pode ir']) {
      const r = implementar(eventoComentario(texto), { labels: ['esteira:proposta', 'tamanho:M'] });
      assert.equal(r.rodar, true, texto);
      assert.equal(r.acao, 'aprovar');
    }
  });
  it('"não aprovado" não conta', () => {
    assert.equal(implementar(eventoComentario('não aprovado'), { labels: ['esteira:proposta'] }).rodar, false);
  });
  it('quem só responde não aprova; estranho também não', () => {
    const soResponde = implementar(eventoComentario('aprovado', { user: PESSOA_B }), {
      labels: ['esteira:proposta'], config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login,
    });
    assert.equal(soResponde.rodar, false);
    assert.equal(soResponde.motivo, 'pessoa não autorizada');
    const manual = implementar(eventoDispatch(7, PESSOA_B), {
      labels: ['esteira:proposta'], config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login,
    });
    assert.equal(manual.rodar, false);
    assert.equal(implementar(eventoComentario('aprovado', { user: ESTRANHO }), { labels: ['esteira:proposta'] }).rodar, false);
  });
  it('estado errado não implementa', () => {
    assert.equal(implementar(eventoComentario('aprovado'), { labels: ['esteira:perguntas'] }).rodar, false);
    assert.equal(implementar(eventoComentario('aprovado'), { labels: ['esteira:pr-aberto'] }).rodar, false);
  });
  it('"tentar de novo" retoma só pausa do implementar', () => {
    const ok = implementar(eventoComentario('tenta de novo'), { labels: ['esteira:pausada'], comentarios: [pausa('implementar')] });
    assert.equal(ok.rodar, true);
    assert.equal(ok.acao, 'tentar_de_novo');
    assert.equal(implementar(eventoComentario('tenta de novo'), { labels: ['esteira:pausada'], comentarios: [pausa('triagem')] }).rodar, false);
  });
  it('disparo interno do github-actions[bot] só vale para bloqueada', () => {
    const evento = eventoDispatch(7, BOT_ACTIONS);
    const ok = implementar(evento, { labels: ['esteira:bloqueada'], ator: BOT_ACTIONS.login });
    assert.equal(ok.rodar, true);
    assert.equal(ok.acao, 'desbloquear');
    assert.equal(implementar(evento, { labels: ['esteira:proposta'], ator: BOT_ACTIONS.login }).rodar, false);
  });
  it('workflow_dispatch por pessoa: com "aprovar" em proposta roda; estranho não', () => {
    assert.equal(implementar(eventoDispatch(7), { labels: ['esteira:proposta'] }).acao, 'manual');
    assert.equal(implementar(eventoDispatch(7, ESTRANHO), { labels: ['esteira:proposta'], ator: ESTRANHO.login }).rodar, false);
    assert.equal(implementar(eventoDispatch(7), { labels: ['esteira:pr-aberto'] }).rodar, false);
  });
  it('workflow_dispatch por pessoa destrava issue presa em esteira:implementando; o bot não', () => {
    assert.equal(implementar(eventoDispatch(7), { labels: ['esteira:implementando'] }).acao, 'manual');
    const bot = eventoDispatch(7, BOT_ACTIONS);
    assert.equal(implementar(bot, { labels: ['esteira:implementando'], ator: BOT_ACTIONS.login }).rodar, false);
  });
  it('evento de label não é do implementar', () => {
    assert.equal(implementar(eventoLabel('esteira:ideia')).rodar, false);
  });
});

describe('decidir · ajustar', () => {
  const pr = { numero: 9, estado: 'open', branch: 'esteira/7-filtro', mesmoRepo: true, corpo: 'texto\n\nCloses #7' };
  const evento = (body, user = TITULAR) => eventoComentario(body, { user, numero: 9, pr: true });
  const ajustar = (ev, prDados = pr) => decidir({ modo: 'ajustar', evento: ev, config: CONFIG, ator: TITULAR.login, pr: prDados });

  it('@claude de quem pode responder num PR da esteira (esteira/<n>-<slug>) → roda e acha a issue', () => {
    const r = ajustar(evento('@claude troca o texto do botão'));
    assert.equal(r.rodar, true);
    assert.equal(r.pr, 9);
    assert.equal(r.issue, 7);
  });
  it('sem @claude, estranho, bot, fork ou branch de fora → não roda', () => {
    assert.equal(ajustar(evento('troca o texto')).rodar, false);
    assert.equal(ajustar(evento('@claude oi', ESTRANHO)).rodar, false);
    assert.equal(ajustar(evento('@claude oi', BOT_ACTIONS)).rodar, false);
    assert.equal(ajustar(evento('@claude oi'), { ...pr, mesmoRepo: false }).rodar, false);
    assert.equal(ajustar(evento('@claude oi'), { ...pr, branch: 'main' }).rodar, false);
  });
  it('branch que não é esteira/<n>-<slug> (as feature/ e fix/ de antes, a base) → não roda, com o motivo', () => {
    for (const branch of ['feature/7-filtro', 'fix/7-filtro', 'main', 'trunk', 'esteira/x', '']) {
      const r = ajustar(evento('@claude oi'), { ...pr, branch });
      assert.equal(r.rodar, false, branch);
      assert.equal(r.motivo, 'branch não é da esteira (esteira/<n>-<slug>)', branch);
    }
  });
});

describe('decidir · corrigir-ci', () => {
  const wr = (extra = {}) => ({
    nome: 'workflow_run',
    payload: {
      action: 'completed',
      repository: { full_name: 'dono/repo' },
      workflow_run: {
        conclusion: 'failure',
        event: 'push',
        head_branch: 'esteira/7-filtro',
        head_sha: 'abc',
        head_repository: { full_name: 'dono/repo' },
        head_commit: { message: 'feat: filtro' },
        actor: { login: 'claude[bot]', type: 'Bot' },
        ...extra,
      },
    },
  });
  const pr = { numero: 9, estado: 'open', branch: 'esteira/7-filtro', mesmoRepo: true, corpo: 'Closes #7' };
  const corrigir = (evento, extra = {}) => decidir({ modo: 'corrigir-ci', evento, config: CONFIG, pr, topoAtual: 'abc', comentarios: [], ...extra });

  it('falha de push do app do Claude numa branch da esteira → corrige', () => {
    const r = corrigir(wr());
    assert.equal(r.rodar, true);
    assert.equal(r.acao, 'corrigir');
    assert.equal(r.pr, 9);
  });
  it('trailer Esteira-Correcao: ci no topo → só avisa', () => {
    const r = corrigir(wr({ head_commit: { message: 'fix: teste\n\nEsteira-Correcao: ci' } }));
    assert.equal(r.rodar, false);
    assert.equal(r.acao, 'avisar_de_novo');
  });
  it('fork, sucesso, push de estranho ou commit antigo → ignora', () => {
    assert.equal(corrigir(wr({ head_repository: { full_name: 'outro/repo' } })).rodar, false);
    assert.equal(corrigir(wr({ conclusion: 'success' })).rodar, false);
    assert.equal(corrigir(wr({ actor: ESTRANHO })).rodar, false);
    assert.equal(corrigir(wr(), { topoAtual: 'def' }).rodar, false);
    assert.equal(corrigir(wr(), { pr: null }).rodar, false);
  });
  it('CI de branch que não é esteira/<n>-<slug> → ignora, com o motivo', () => {
    for (const branch of ['feature/7-filtro', 'fix/7-filtro', 'main', 'trunk', undefined]) {
      const r = corrigir(wr({ head_branch: branch }));
      assert.equal(r.rodar, false, String(branch));
      assert.equal(r.acao, 'ignorar', String(branch));
      assert.equal(r.motivo, 'branch não é da esteira (esteira/<n>-<slug>)', String(branch));
    }
  });
  it('teto de correções por PR', () => {
    const feitas = [1, 2, 3].map(() => comentario(BOT_ACTIONS, marcadorBot('ci', { acao: 'corrigi' })));
    assert.equal(corrigir(wr(), { comentarios: feitas }).acao, 'avisar_de_novo');
  });
});

describe('numeroDoEvento', () => {
  it('lê da issue ou do input, e recusa input sujo', () => {
    assert.equal(numeroDoEvento(eventoComentario('x', { numero: 3 })), 3);
    assert.equal(numeroDoEvento(eventoDispatch(' 12 ')), 12);
    assert.equal(numeroDoEvento(eventoDispatch('12abc')), null);
  });
  it('aceita um # na frente do número e nada além disso', () => {
    assert.equal(numeroDoEvento(eventoDispatch('#12')), 12);
    assert.equal(numeroDoEvento(eventoDispatch(' #12 ')), 12);
    for (const sujo of ['##12', '#', '#0', '# 12', '12#', '#12abc', '#-1']) {
      assert.equal(numeroDoEvento(eventoDispatch(sujo)), null, sujo);
    }
  });
});

describe('linhaDaDecisao', () => {
  it('quando roda, é só a linha do log', () => {
    assert.equal(linhaDaDecisao('triagem', { rodar: true, acao: 'manual', motivo: '' }), 'triagem: RODAR (manual)');
  });
  it('quando não roda, vira anotação com o motivo', () => {
    assert.equal(
      linhaDaDecisao('triagem', { rodar: false, acao: 'ignorar', motivo: 'input issue inválido' }),
      '::notice::triagem: não roda (ignorar: input issue inválido)',
    );
  });
  it('o motivo não abre outro comando do Actions', () => {
    const linha = linhaDaDecisao('triagem', { rodar: false, acao: 'ignorar', motivo: 'a\r\n::error::b 100%' });
    assert.ok(!/[\r\n]/.test(linha), linha);
    assert.equal(linha, '::notice::triagem: não roda (ignorar: a%0D%0A::error::b 100%25)');
  });
});

describe('linhaPara (1ª linha dos avisos de um PR)', () => {
  // A API de mentira responde pelo fim da URL (o começo depende do GITHUB_API_URL); o resto é 404.
  function apiFalsa(respostas) {
    return async (url) => {
      const fim = Object.keys(respostas).find((caminho) => url.endsWith(caminho));
      if (fim === undefined) return { ok: false, status: 404, text: async () => '{"message":"Not Found"}' };
      return { ok: true, status: 200, text: async () => JSON.stringify(respostas[fim]) };
    };
  }
  async function comRepositorio(fazer) {
    const anterior = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = REPOSITORIO;
    try {
      return await fazer();
    } finally {
      if (anterior === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = anterior;
    }
  }
  const PR = { numero: 13, titulo: 'feat: filtro', corpo: 'Closes #12' };
  const opcoes = (respostas) => ({ fetch: apiFalsa(respostas), token: 'teste' });

  it('com "Closes #n" e a issue existindo: a linha da issue, com o repositório', async () => {
    const issue = { '/repos/pessoa-a/app-exemplo/issues/12': { number: 12, title: 'Filtro de concluídas' } };
    const linha = await comRepositorio(() => linhaPara(PR, opcoes(issue)));
    assert.equal(linha, '🛠 Esteira · pessoa-a/app-exemplo #12 Filtro de concluídas');
  });
  it('sem "Closes", ou com a issue sumida (404): a linha do PR, com o repositório', async () => {
    const semCloses = await comRepositorio(() => linhaPara({ ...PR, corpo: 'Texto.' }, opcoes({})));
    const sumida = await comRepositorio(() => linhaPara(PR, opcoes({})));
    for (const linha of [semCloses, sumida]) assert.equal(linha, '🛠 Esteira · pessoa-a/app-exemplo PR #13 feat: filtro');
  });
  it('outro erro da API não vira a linha do PR: lança', async () => {
    const fetch = async () => ({ ok: false, status: 500, text: async () => 'erro' });
    await comRepositorio(() => assert.rejects(linhaPara(PR, { fetch, token: 'teste' }), /-> 500/));
  });
});

describe('pessoasCom', () => {
  it('lista os logins com a permissão', () => {
    assert.deepEqual(pessoasCom(CONFIG, 'responder'), ['pessoa-a']);
    assert.deepEqual(pessoasCom(CONFIG, 'aprovar'), ['pessoa-a']);
    assert.deepEqual(pessoasCom(CONFIG_SO_RESPONDE, 'responder'), ['pessoa-b']);
    assert.deepEqual(pessoasCom(CONFIG_SO_RESPONDE, 'aprovar'), []);
    assert.deepEqual(pessoasCom({ pessoas: {} }, 'responder'), []);
  });
  it('na ordem da config', () => {
    const duas = { pessoas: { 'pessoa-b': { pode: ['responder'] }, 'pessoa-a': { pode: ['pedir', 'responder'] } } };
    assert.deepEqual(pessoasCom(duas, 'responder'), ['pessoa-b', 'pessoa-a']);
    assert.deepEqual(pessoasCom(duas, 'pedir'), ['pessoa-a']);
  });
});

describe('contrato do chamador', () => {
  const certo = {
    modo: 'triagem',
    chamador: CONTRATO,
    workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/main',
    repositorio: 'dono/repo',
    base: 'main',
    padrao: 'main',
  };

  it('chamador na versão do contrato, com o nome fixo, na branch padrão: nenhum erro', () => {
    assert.deepEqual(errosDoContrato(certo), []);
    assert.equal(CONTRATO, '1');
  });

  it('chamador desatualizado (o padrão do input é "0")', () => {
    for (const chamador of ['0', '', undefined, '2', '1 ']) {
      const erros = errosDoContrato({ ...certo, chamador });
      assert.equal(erros.length, 1, String(chamador));
      assert.match(erros[0], /chamador desatualizado/);
    }
  });

  it('chamador de outra branch, com outro nome, de outro fluxo ou de refs/pull', () => {
    for (const workflowRef of [
      'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/teste',
      'dono/repo/.github/workflows/triagem.yml@refs/heads/main',
      'dono/repo/.github/workflows/esteira-implementar.yml@refs/heads/main',
      'dono/repo/.github/workflows/esteira-triagem.yml@refs/pull/3/merge',
      'outro/repo/.github/workflows/esteira-triagem.yml@refs/heads/main',
      '',
    ]) {
      const erros = errosDoContrato({ ...certo, workflowRef });
      assert.equal(erros.length, 1, workflowRef);
      assert.match(erros[0], /fora da branch padrão/);
    }
  });

  it('base do config diferente da branch padrão do repositório', () => {
    const erros = errosDoContrato({
      ...certo, base: 'develop', workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/develop',
    });
    assert.equal(erros.length, 1);
    assert.match(erros[0], /não é a branch padrão do repositório \(main\)/);
  });

  it('o número do chamador é cortado na mensagem', () => {
    const [erro] = errosDoContrato({ ...certo, chamador: 'x'.repeat(500) });
    assert.ok(erro.length < 200);
  });
});

describe('credencial do Claude', () => {
  it('ok não tem erro; falta e quebra dizem o que fazer; qualquer outro valor conta como falta', () => {
    assert.equal(erroDaCredencial('ok'), '');
    assert.match(erroDaCredencial('quebra'), /quebra de linha/);
    assert.match(erroDaCredencial('falta'), /falta o segredo CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(erroDaCredencial(undefined), /falta o segredo/);
    assert.match(erroDaCredencial('OK'), /falta o segredo/);
  });
});

describe('exigirBaseProtegida (o ruleset da base, antes de uma obra)', () => {
  // A API de mentira devolve as regras e guarda as URLs pedidas (o começo da URL depende do GITHUB_API_URL).
  function apiDeRegras(regras, urls) {
    return async (url) => {
      urls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify(regras) };
    };
  }
  async function comRepositorio(fazer) {
    const anterior = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_REPOSITORY = REPOSITORIO;
    try {
      return await fazer();
    } finally {
      if (anterior === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = anterior;
    }
  }
  const comChecks = (nomes) => ({ type: 'required_status_checks', parameters: {
    required_status_checks: nomes.map((context) => ({ context, integration_id: 15368 })) } });
  const PROTEGIDA = [
    { type: 'non_fast_forward' },
    { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true,
      dismiss_stale_reviews_on_push: true } },
    comChecks(CONFIG.ci.checks),
  ];
  const opcoes = (regras, urls) => ({ fetch: apiDeRegras(regras, urls), token: 'teste' });
  const exigir = (base, regras, urls = []) => comRepositorio(
    () => exigirBaseProtegida(base, CONFIG.ci.checks, opcoes(regras, urls)),
  );

  it('base protegida, com os checks de ci.checks: passa, e a API é perguntada pela base do config', async () => {
    const urls = [];
    await exigir(CONFIG.branches.base, PROTEGIDA, urls);
    await exigir('release/1.0', PROTEGIDA, urls);
    assert.equal(urls.length, 2);
    assert.ok(urls[0].endsWith('/repos/pessoa-a/app-exemplo/rules/branches/trunk'), urls[0]);
    assert.ok(urls[1].endsWith('/repos/pessoa-a/app-exemplo/rules/branches/release/1.0'), urls[1]);
  });

  it('falta no ruleset: lança com a base e o que falta, sem apontar para uma documentação que não existe', async () => {
    const semPin = PROTEGIDA.map((r) => (r.type === 'required_status_checks' ? comChecks(['unidade', 'lint']) : r));
    await assert.rejects(exigir('trunk', semPin), (erro) => {
      assert.equal(erro.message, 'a base trunk não está protegida por ruleset (falta: check obrigatório esteira-pin). '
        + 'A esteira não acorda o Claude com escrita sem isso: a base precisa de PR obrigatório com 1 aprovação de code '
        + 'owner, aprovação velha descartada a cada push, os checks de ci.checks do config e bloqueio de force push.');
      assert.doesNotMatch(erro.message, /README|passo 4|\bmain\b/);
      return true;
    });
    await assert.rejects(exigir('trunk', []),
      /\(falta: pull_request, non_fast_forward, check obrigatório unidade, check obrigatório lint, check obrigatório esteira-pin\)\./);
    // Os checks de outro repositório não servem: valem os do config.
    await assert.rejects(exigir('trunk', [...PROTEGIDA.slice(0, 2), comChecks(['testes', 'actionlint'])]),
      /\(falta: check obrigatório unidade, check obrigatório lint, check obrigatório esteira-pin\)\./);
  });

  it('base fora da regra de branches.base: lança antes de chamar a API', async () => {
    for (const base of ['', 'a b', '-x', 'a..b', 'x\ny', undefined, null, 7]) {
      const urls = [];
      await assert.rejects(exigir(base, PROTEGIDA, urls),
        /^Error: exigirBaseProtegida: base inválida \(precisa ser o branches\.base do config\)$/, String(base));
      assert.deepEqual(urls, [], String(base));
    }
  });

  it('sem a lista ci.checks, lança: nenhum check vem fixo do código', async () => {
    for (const checks of [undefined, null, []]) {
      await assert.rejects(comRepositorio(() => exigirBaseProtegida('trunk', checks, opcoes(PROTEGIDA, []))),
        /checks precisa ser a lista ci\.checks do config/, String(checks));
    }
  });

  it('o portão pergunta pela base e pelos checks do config (o main não roda aqui com a API de verdade)', () => {
    const chamadas = [...readFileSync(SCRIPT, 'utf8').matchAll(/(?<!function )\bexigirBaseProtegida\(([^)]*)\)/g)].map((m) => m[1]);
    assert.deepEqual(chamadas, ['config.branches.base, config.ci.checks']);
  });
});

describe('saidasDoConfig', () => {
  it('triagem: base, rodadas, Node, modelo da triagem, canal e o config normalizado em JSON de uma linha', () => {
    const saidas = saidasDoConfig(CONFIG, 'triagem');
    assert.deepEqual(saidas, {
      base: 'trunk',
      max_rodadas: '2',
      config: JSON.stringify(CONFIG),
      node: '22',
      modelo: 'sonnet',
      canal: 'nenhum',
    });
    assert.ok(!/[\r\n]/.test(saidas.config), saidas.config);
    assert.deepEqual(JSON.parse(saidas.config), CONFIG);
  });

  it('obras (implementar, ajustar e corrigir-ci): o mesmo, com o modelo da obra', () => {
    const triagem = saidasDoConfig(CONFIG, 'triagem');
    for (const modo of MODOS.filter((m) => m !== 'triagem')) {
      assert.deepEqual(saidasDoConfig(CONFIG, modo), { ...triagem, modelo: 'opus' }, modo);
    }
  });

  it('cada valor vem do config: nada fica fixo no código', () => {
    const { erros, config } = validarConfig({
      ...CONFIG,
      branches: { base: 'develop' },
      stack: { node: '24' },
      modelos: { triagem: 'haiku', obra: 'claude-opus-5-5' },
      rodadas_perguntas: 4,
      aviso: { canal: 'telegram', origens: {} },
    });
    assert.deepEqual(erros, []);
    assert.deepEqual(saidasDoConfig(config, 'triagem'), {
      base: 'develop',
      max_rodadas: '4',
      config: JSON.stringify(config),
      node: '24',
      modelo: 'haiku',
      canal: 'telegram',
    });
    assert.equal(saidasDoConfig(config, 'corrigir-ci').modelo, 'claude-opus-5-5');
  });

  it('o config sai normalizado mesmo fora de ordem; config inválido (inclusive da v1) lança ErroDeConfig', () => {
    const foraDeOrdem = Object.fromEntries(Object.entries(CONFIG).reverse());
    assert.equal(saidasDoConfig(foraDeOrdem, 'triagem').config, JSON.stringify(CONFIG));
    for (const ruim of [{ ...CONFIG, versao: 1 }, { ...CONFIG, branch_base: 'trunk' }, null, undefined]) {
      assert.throws(() => saidasDoConfig(ruim, 'triagem'), ErroDeConfig, JSON.stringify(ruim));
    }
  });

  it('modo desconhecido lança', () => {
    for (const modo of ['', 'obra', 'TRIAGEM', undefined]) {
      assert.throws(() => saidasDoConfig(CONFIG, modo), /modo desconhecido/, String(modo));
    }
  });
});

describe('relatorioDeConfigInvalida', () => {
  it('uma anotação escapada por erro, o resumo da execução e a frase fixa com o total', () => {
    const erros = ['versao: precisa ser 2', 'a 100%\r\n::warning::x'];
    const r = relatorioDeConfigInvalida(erros);
    assert.deepEqual(r.anotacoes, [
      '::error::config inválida: versao: precisa ser 2',
      '::error::config inválida: a 100%25%0D%0A::warning::x',
    ]);
    assert.equal(r.mensagem, 'config inválida (2 erro(s); veja o resumo da execução)');
    assert.equal(r.resumo, resumoDosErros(erros));
    assert.match(r.resumo, /^### Config inválida\n/);
  });

  it('muitos erros: 9 anotações, porque a frase final também é um ::error:: e o GitHub mostra 10 por passo', () => {
    const erros = Array.from({ length: 60 }, (_, i) => `erro ${i + 1}`);
    const r = relatorioDeConfigInvalida(erros);
    assert.equal(MAX_ANOTACOES_CONFIG, 10);
    assert.equal(r.anotacoes.length, MAX_ANOTACOES_CONFIG - 1);
    assert.equal(r.anotacoes.at(-1), '::error::config inválida: erro 9');
    assert.equal(r.mensagem, 'config inválida (60 erro(s); veja o resumo da execução)');
    assert.match(r.resumo, /\nerro 50\n\(\+10\)\n```\n$/);
  });
});

/** Saídas gravadas no GITHUB_OUTPUT (nome<<DELIMITADOR, valor, DELIMITADOR). */
function lerSaidas(texto) {
  const saidas = {};
  const linhas = texto.split('\n');
  for (let i = 0; i < linhas.length; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)<<(ESTEIRA_[0-9a-f-]+)$/.exec(linhas[i]);
    if (!m) continue;
    const valor = [];
    for (i += 1; i < linhas.length && linhas[i] !== m[2]; i++) valor.push(linhas[i]);
    saidas[m[1]] = valor.join('\n');
  }
  return saidas;
}

describe('decidir pelo CLI de verdade (config da branch padrão)', () => {
  // Sem token e sem rede. O config é lido antes do evento e da API: um inválido falha antes de tudo (nem há
  // GITHUB_EVENT_PATH), e um válido com uma pessoa de fora para no filtro barato, sem chamar a API.
  /** conteudo: o texto do .esteira/config.json; undefined = sem o arquivo; null = uma pasta no lugar dele. */
  function rodarDecidir(conteudo, evento) {
    const pasta = mkdtempSync(join(tmpdir(), 'esteira-decidir-'));
    try {
      if (conteudo === null) mkdirSync(join(pasta, '.esteira', 'config.json'), { recursive: true });
      else if (conteudo !== undefined) {
        mkdirSync(join(pasta, '.esteira'));
        writeFileSync(join(pasta, '.esteira', 'config.json'), conteudo);
      }
      const resumo = join(pasta, 'resumo.md');
      const saida = join(pasta, 'saida.txt');
      const env = { ...process.env, GITHUB_STEP_SUMMARY: resumo, GITHUB_OUTPUT: saida, GITHUB_REPOSITORY: REPOSITORIO };
      for (const nome of ['GITHUB_EVENT_PATH', 'GITHUB_EVENT_NAME', 'GITHUB_ACTOR', 'GITHUB_TOKEN', 'ESTEIRA_TOKEN', 'NODE_TEST_CONTEXT']) {
        delete env[nome];
      }
      if (evento) {
        env.GITHUB_EVENT_PATH = join(pasta, 'evento.json');
        env.GITHUB_EVENT_NAME = evento.nome;
        writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify(evento.payload));
      }
      const r = spawnSync(process.execPath, [SCRIPT, 'triagem'], { cwd: pasta, env, encoding: 'utf8' });
      const conteudoDe = (arquivo) => (existsSync(arquivo) ? readFileSync(arquivo, 'utf8') : '');
      const anotacoes = (texto) => String(texto ?? '').split('\n').filter((linha) => linha.startsWith('::error::'));
      return {
        status: r.status,
        stderr: String(r.stderr ?? ''),
        erros: anotacoes(r.stderr),
        total: anotacoes(r.stdout).length + anotacoes(r.stderr).length,
        resumo: conteudoDe(resumo),
        output: conteudoDe(saida),
      };
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  }

  it('config válido e pessoa de fora: não roda, sem API, e as saídas do config vão para o GITHUB_OUTPUT', () => {
    const r = rodarDecidir(JSON.stringify(CONFIG), eventoComentario('oi', { user: ESTRANHO }));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.erros, []);
    assert.equal(r.resumo, '');
    const saidas = lerSaidas(r.output);
    assert.equal(saidas.rodar, 'false');
    assert.equal(saidas.motivo, 'pessoa não autorizada');
    assert.equal(saidas.pessoas_responder, 'pessoa-a');
    for (const [nome, valor] of Object.entries(saidasDoConfig(CONFIG, 'triagem'))) assert.equal(saidas[nome], valor, nome);
    assert.equal(saidas.config, JSON.stringify(CONFIG));
    assert.equal(saidas.canal, 'nenhum');
  });

  it('12 erros: sai 1 com 10 ::error:: (9 erros e a frase final), o resumo traz todos e nenhuma saída é gravada', () => {
    const extras = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`extra${i + 1}`, i]));
    const r = rodarDecidir(JSON.stringify({ ...CONFIG, ...extras }));
    assert.equal(r.status, 1);
    assert.equal(r.total, MAX_ANOTACOES_CONFIG);
    assert.deepEqual(r.erros, [
      ...Array.from({ length: 9 }, (_, i) => `::error::config inválida: chave desconhecida: "extra${i + 1}"`),
      '::error::config inválida (12 erro(s); veja o resumo da execução)',
    ]);
    assert.match(r.resumo, /^### Config inválida\n\n```text\n/);
    for (let i = 1; i <= 12; i++) assert.ok(r.resumo.includes(`\nchave desconhecida: "extra${i}"\n`), `extra${i}`);
    assert.equal(r.output, '');
  });

  it('config da v1, ou sem o arquivo: 1 erro, que diz o que fazer, e nenhuma saída', () => {
    const v1 = rodarDecidir(JSON.stringify({ versao: 1, pessoas: {}, branch_base: 'trunk', max_rodadas_perguntas: 2 }));
    assert.equal(v1.status, 1);
    assert.deepEqual(v1.erros, [
      '::error::config inválida: versao: a versão 1 não é aceita; veja o exemplo da v2 em modelos/config.json do núcleo',
      '::error::config inválida (1 erro(s); veja o resumo da execução)',
    ]);
    assert.match(v1.resumo, /veja o exemplo da v2 em modelos\/config\.json/);
    assert.equal(v1.output, '');

    const sem = rodarDecidir(undefined);
    assert.equal(sem.status, 1);
    assert.deepEqual(sem.erros, [
      '::error::config inválida: falta o .esteira/config.json na branch padrão',
      '::error::config inválida (1 erro(s); veja o resumo da execução)',
    ]);
    assert.equal(sem.output, '');
  });

  it('erro que não é de config (uma pasta no lugar do arquivo) sobe como está: sem resumo e sem saída', () => {
    const r = rodarDecidir(null);
    assert.equal(r.status, 1);
    assert.equal(r.erros.length, 1, r.erros.join('\n'));
    assert.match(r.erros[0], /^::error::EISDIR/);
    assert.equal(r.resumo, '');
    assert.equal(r.output, '');
  });
});
