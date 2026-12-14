import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRATO,
  decidir,
  erroDaCredencial,
  errosDoContrato,
  filtroInicial,
  linhaDaDecisao,
  numeroDoEvento,
  pessoasCom,
} from '../autorizar.mjs';
import { marcadorBot } from '../lib.mjs';
import {
  BOT_ACTIONS,
  CONFIG,
  DIEGO,
  ESTRANHO,
  ISSUE_ABERTA,
  comentario,
  eventoComentario,
  eventoDispatch,
  eventoLabel,
} from './fixtures.mjs';

const pausa = (etapa) => comentario(BOT_ACTIONS, `${marcadorBot('pausa', { etapa })}\nParei.`);
const perguntas = () => comentario(BOT_ACTIONS, `${marcadorBot('perguntas')}\n1. ?`);

function triagem(evento, { labels = [], comentarios = [], ator = DIEGO.login, issue = ISSUE_ABERTA } = {}) {
  return decidir({ modo: 'triagem', evento, config: CONFIG, labels, comentarios, ator, issue });
}

function implementar(evento, { labels = [], comentarios = [], ator = DIEGO.login, issue = ISSUE_ABERTA } = {}) {
  return decidir({ modo: 'implementar', evento, config: CONFIG, labels, comentarios, ator, issue });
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
    const r = triagem(eventoComentario('resposta', { user: { login: 'so-responde', type: 'User' } }), { labels: ['esteira:perguntas'] });
    assert.equal(r.rodar, true);
  });
  it('workflow_dispatch: pessoa com "pedir" roda; input inválido não', () => {
    assert.equal(triagem(eventoDispatch(7), { labels: ['esteira:ideia'] }).acao, 'manual');
    assert.equal(triagem(eventoDispatch(7, ESTRANHO), { ator: ESTRANHO.login }).rodar, false);
    assert.equal(filtroInicial({ modo: 'triagem', evento: eventoDispatch('7; echo'), config: CONFIG, ator: DIEGO.login }).rodar, false);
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
    const soResponde = { login: 'so-responde', type: 'User' };
    assert.equal(implementar(eventoComentario('aprovado', { user: soResponde }), { labels: ['esteira:proposta'] }).rodar, false);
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
  const pr = { numero: 9, estado: 'open', branch: 'feature/7-filtro', mesmoRepo: true, corpo: 'texto\n\nCloses #7' };
  const evento = (body, user = DIEGO) => eventoComentario(body, { user, numero: 9, pr: true });
  const ajustar = (ev, prDados = pr) => decidir({ modo: 'ajustar', evento: ev, config: CONFIG, ator: DIEGO.login, pr: prDados });

  it('@claude de quem pode responder num PR feature/ → roda e acha a issue', () => {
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
        head_branch: 'feature/7-filtro',
        head_sha: 'abc',
        head_repository: { full_name: 'dono/repo' },
        head_commit: { message: 'feat: filtro' },
        actor: { login: 'claude[bot]', type: 'Bot' },
        ...extra,
      },
    },
  });
  const pr = { numero: 9, estado: 'open', branch: 'feature/7-filtro', mesmoRepo: true, corpo: 'Closes #7' };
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

describe('pessoasCom', () => {
  it('lista os logins com a permissão, na ordem da config', () => {
    assert.deepEqual(pessoasCom(CONFIG, 'responder'), ['diegors-prog', 'so-responde']);
    assert.deepEqual(pessoasCom(CONFIG, 'aprovar'), ['diegors-prog']);
    assert.deepEqual(pessoasCom({ pessoas: {} }, 'responder'), []);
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
