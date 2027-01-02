import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ATUALIZAR,
  CONTRATO,
  ESTADO_PR_ABERTO,
  FLUXOS,
  MAX_ANOTACOES_CONFIG,
  MODOS,
  MODOS_COM_ALVO,
  MOTIVO_PESSOA,
  arquivoDoChamador,
  botsDeEnvioDoConfig,
  erroDaChaveDaApp,
  errosAntesDeRodar,
  errosDeCredencial,
  podeAcionar,
  decidir,
  divergenciaDaCi,
  erroDaCredencial,
  errosDoContrato,
  exigirBaseProtegida,
  filtroInicial,
  linhaDaDecisao,
  linhaPara,
  motivoDaPessoa,
  motivoDoComentario,
  numeroDoEvento,
  pessoasCom,
  relatorioDeConfigInvalida,
  saidasDoConfig,
} from '../autorizar.mjs';
import { ErroDeConfig, resumoDosErros, validarConfig } from '../config.mjs';
import {
  FREIO, MOTIVO_FREIO, MOTIVO_REEXECUCAO, ehLoginDeBot, ehPrDaEsteira, ehTitular, freioLigado, marcadorBot,
  motivoDaReexecucao, motivoForaDaEsteira, nomeSeguro, unicoPrDaEsteira,
} from '../lib.mjs';
import { montarCorpoPR } from '../mensagens.mjs';
import {
  BOT_ACTIONS,
  CONFIG,
  CONFIG_SO_RESPONDE,
  CRIADO_EM,
  ESTRANHO,
  ID_COMENTARIO,
  ISSUE_ABERTA,
  PESSOA_B,
  REPOSITORIO,
  TITULAR,
  comentario,
  comentarioDaApi,
  eventoComentario,
  eventoDispatch,
  eventoLabel,
  issueCrua,
  prCru,
  saidaImplementacao,
} from './fixtures.mjs';
import { MOTIVOS, motivoDoAlvo } from '../alvo.mjs';
import { LIMPAR, montarAmbiente, PREFIXOS_LIMPOS, rodarDecidir, vaiLimpo } from './cli-decidir.mjs';

const SCRIPT = fileURLToPath(new URL('../autorizar.mjs', import.meta.url));

const pausa = (etapa) => comentario(BOT_ACTIONS, `${marcadorBot('pausa', { etapa })}\nParei.`);
const perguntas = () => comentario(BOT_ACTIONS, `${marcadorBot('perguntas')}\n1. ?`);

/** O motivo (motivoDaPessoa) do titular sem a permissão pedida: nada de lembrar do titular a ele mesmo. */
const semPermissao = (login, permissao) => `pessoa não autorizada: ${login} não está em pessoas do `
  + `.esteira/config.json com a permissão ${permissao}`;
/** O motivo de quem está fora do config, com a credencial assinatura: também o lembrete do titular. */
const foraDoConfig = (login, permissao) => `${semPermissao(login, permissao)}; com a credencial assinatura, só o `
  + 'titular (auth.titular) aciona';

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
    assert.equal(r.motivo, foraDoConfig('alguem-de-fora', 'responder'));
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
    assert.equal(fora.motivo, foraDoConfig('pessoa-b', 'responder'));
  });
  it('quem só responde não pede: label e disparo manual são ignorados', () => {
    const label = triagem(eventoLabel('esteira:ideia', { sender: PESSOA_B }), { config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login });
    assert.equal(label.motivo, semPermissao('pessoa-b', 'pedir'));
    const manual = triagem(eventoDispatch(7, PESSOA_B), { config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login });
    assert.equal(manual.motivo, semPermissao('pessoa-b', 'pedir'));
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
    assert.equal(soResponde.motivo, semPermissao('pessoa-b', 'aprovar'));
    const manual = implementar(eventoDispatch(7, PESSOA_B), {
      labels: ['esteira:proposta'], config: CONFIG_SO_RESPONDE, ator: PESSOA_B.login,
    });
    assert.equal(manual.rodar, false);
    assert.equal(manual.motivo, semPermissao('pessoa-b', 'aprovar'));
    assert.equal(implementar(eventoComentario('aprovado', { user: ESTRANHO }), { labels: ['esteira:proposta'] }).rodar, false);
  });
  it('o Run workflow do implementar exige "aprovar": com pedir e responder, o titular só dispara a triagem', () => {
    // Um config válido: na assinatura, o titular pode ter só parte das permissões.
    const semAprovar = { ...CONFIG, pessoas: { 'pessoa-a': { pode: ['pedir', 'responder'] } } };
    assert.deepEqual(validarConfig(semAprovar).erros, []);
    assert.equal(triagem(eventoDispatch(7), { labels: ['esteira:ideia'], config: semAprovar }).acao, 'manual');
    const manual = implementar(eventoDispatch(7), { labels: ['esteira:proposta'], config: semAprovar });
    assert.equal(manual.rodar, false);
    assert.equal(manual.motivo, semPermissao('pessoa-a', 'aprovar'));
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
  const evento = (body, user = TITULAR) => eventoComentario(body, { user, numero: 9, pr: true });
  const ajustar = (ev, pr = prCru(), comentarioAgora = comentarioDaApi()) => decidir({
    modo: 'ajustar', evento: ev, config: CONFIG, ator: TITULAR.login, pr, comentario: comentarioAgora,
  });
  const comHead = (extra) => prCru({ head: { ...prCru().head, ...extra } });

  it('@claude de quem pode responder num PR da esteira → roda, com onde, o PR, a issue da branch, a branch e o topo', () => {
    const r = ajustar(evento('@claude troca o texto do botão'));
    assert.deepEqual(r, {
      rodar: true, acao: 'ajustar', motivo: '', rodada: null, onde: 'pr', pr: 9, issue: 7, branch: 'esteira/7-filtro',
      sha: 'a'.repeat(40),
    });
  });
  it('o comentário relido na API: apagado, ou editado depois do evento → não roda, com o motivo e o PR', () => {
    const editado = 'o comentário do pedido foi editado; comente de novo';
    const casos = [
      [null, 'o comentário do pedido foi apagado'],
      [comentarioDaApi({ updated_at: '2026-12-18T10:00:05Z' }), editado],
      [comentarioDaApi({ updated_at: undefined }), editado],
      [comentarioDaApi({ created_at: undefined, updated_at: undefined }), editado],
      [comentarioDaApi({ created_at: '', updated_at: '' }), editado],
    ];
    for (const [agora, motivo] of casos) {
      const r = ajustar(evento('@claude troca'), prCru(), agora);
      assert.deepEqual(r, { rodar: false, acao: 'ignorar', motivo, rodada: null, issue: null, pr: 9 }, JSON.stringify(agora));
    }
    assert.equal(motivoDoComentario(comentarioDaApi()), '');
    assert.equal(motivoDoComentario(comentarioDaApi({ created_at: CRIADO_EM, updated_at: CRIADO_EM })), '');
  });
  it('PR sem o commit do topo em 40 hex minúsculos → não roda, com o motivo', () => {
    for (const sha of [undefined, '', 'abc', 'A'.repeat(40), 'g'.repeat(40), `${'a'.repeat(40)}\n`]) {
      const r = ajustar(evento('@claude troca'), comHead({ sha }));
      assert.deepEqual(r, {
        rodar: false, acao: 'ignorar', motivo: 'o PR veio sem o commit do topo', rodada: null, issue: null, pr: 9,
      }, String(sha));
    }
  });
  it('evento sem o número do comentário, ou com um que não é inteiro positivo → não roda, no filtro', () => {
    for (const id of [undefined, null, 0, -1, 1.5, '4401', 2 ** 53, Number.NaN]) {
      const ev = evento('@claude troca');
      ev.payload.comment.id = id;
      const r = ajustar(ev);
      assert.equal(r.motivo, 'o evento veio sem o número do comentário', String(id));
      assert.equal(r.rodar, false);
    }
    assert.equal(ajustar(eventoComentario('@claude troca', { numero: 9, pr: true, id: 1 })).rodar, true);
  });
  it('o gatilho não diferencia maiúsculas: @Claude e @CLAUDE rodam', () => {
    for (const texto of ['@Claude troca o texto', 'oi\n@CLAUDE.', '@claude: troca']) {
      assert.equal(ajustar(evento(texto)).rodar, true, texto);
    }
  });
  it('sem o gatilho da regra (e-mail, @claudebot, só citado, entre crases) → não roda, "sem @claude"', () => {
    for (const texto of ['troca o texto', 'fulano@claude.invalid', '@claudebot faz', '> @claude antigo\n\nvaleu', 'use `@claude`']) {
      const r = ajustar(evento(texto));
      assert.equal(r.rodar, false, texto);
      assert.equal(r.motivo, 'sem @claude', texto);
    }
  });
  it('estranho, bot e marcador da esteira → não roda', () => {
    assert.equal(ajustar(evento('@claude oi', ESTRANHO)).motivo, foraDoConfig('alguem-de-fora', 'responder'));
    assert.equal(ajustar(evento('@claude oi', BOT_ACTIONS)).motivo, 'autor é bot');
    assert.equal(ajustar(evento('<!-- esteira:bot tipo=pr -->\n@claude oi')).motivo, 'comentário da esteira');
  });
  it('comentário numa linha do código → não roda, sem chegar ao contrato', () => {
    const revisao = { nome: 'pull_request_review_comment', payload: { ...evento('@claude oi').payload } };
    assert.equal(ajustar(revisao).motivo, 'evento não tratado: pull_request_review_comment');
  });
  it('evento sem o número da issue (ou do PR), ou com um que não é inteiro positivo → não roda, no filtro', () => {
    for (const numero of [undefined, null, 0, -1, 1.5, '9', 2 ** 53, Number.NaN]) {
      for (const pr of [true, false]) {
        const ev = eventoComentario('@claude troca', { pr });
        ev.payload.issue.number = numero;
        const r = ajustar(ev);
        assert.equal(r.motivo, 'o evento veio sem o número da issue', `${numero} ${pr}`);
        assert.equal(r.rodar, false);
      }
    }
  });
  it('PR que não é da esteira → não roda, com o motivo de motivoForaDaEsteira, e sem branch nem issue', () => {
    const casos = [
      [null, 'PR não encontrado'],
      [prCru({ state: 'closed' }), 'PR não está aberto'],
      [comHead({ repo: { full_name: 'outra/app-exemplo' } }), 'PR de fork'],
      [prCru({ user: { ...TITULAR } }), 'PR não foi aberto pela esteira'],
      [prCru({ body: 'Closes #7' }), 'PR sem o marcador da esteira'],
      [comHead({ ref: 'feature/7-filtro' }), 'branch não é da esteira (esteira/<n>-<slug>)'],
      [prCru({ base: { ...prCru().base, ref: 'outra' } }), 'PR não é para a base do config (trunk)'],
      [prCru({ body: '<!-- esteira:bot tipo=pr -->\nCloses #8' }), 'o PR não fecha a issue da branch (falta "Closes #7")'],
    ];
    for (const [pr, motivo] of casos) {
      const r = ajustar(evento('@claude oi'), pr);
      assert.equal(r.rodar, false, motivo);
      assert.equal(r.motivo, motivo);
      assert.equal(r.branch, undefined, motivo);
      assert.equal(r.issue, null, motivo);
    }
  });
  it('branch que não é esteira/<n>-<slug> (as feature/ e fix/ de antes, a base) → não roda, com o motivo', () => {
    for (const ref of ['feature/7-filtro', 'fix/7-filtro', 'main', 'trunk', 'esteira/x', '']) {
      const r = ajustar(evento('@claude oi'), comHead({ ref }));
      assert.equal(r.rodar, false, ref);
      assert.equal(r.motivo, 'branch não é da esteira (esteira/<n>-<slug>)', ref);
    }
  });
});

describe('decidir · ajustar pela issue', () => {
  const evento = (body, user = TITULAR) => eventoComentario(body, { user, numero: 7 });
  const ajustar = (ev, { issueDaApi = issueCrua(), prs = [prCru()], comentario: agora = comentarioDaApi() } = {}) => decidir({
    modo: 'ajustar', evento: ev, config: CONFIG, ator: TITULAR.login, issueDaApi, prs, comentario: agora,
  });
  // Um PR de pessoa e um PR da esteira de outra issue: nenhum dos dois é o PR da issue #7.
  const daPessoa = () => prCru({ number: 3, user: { ...TITULAR } });
  const deOutraIssue = () => prCru({
    number: 12, head: { ...prCru().head, ref: 'esteira/8-outra' }, body: '<!-- esteira:bot tipo=pr -->\nCloses #8\n',
  });

  it('@claude na issue em esteira:pr-aberto → roda pela issue, no topo do único PR da esteira dela', () => {
    const r = ajustar(evento('@claude troca o texto do botão'), { prs: [daPessoa(), prCru(), deOutraIssue()] });
    assert.deepEqual(r, {
      rodar: true, acao: 'ajustar', motivo: '', rodada: null, onde: 'issue', pr: 9, issue: 7, branch: 'esteira/7-filtro',
      sha: 'a'.repeat(40),
    });
    assert.equal(ESTADO_PR_ABERTO, 'esteira:pr-aberto');
  });
  it('labels em texto (o outro formato da API) também valem', () => {
    assert.equal(ajustar(evento('@claude troca'), { issueDaApi: issueCrua({ labels: ['esteira:pr-aberto'] }) }).rodar, true);
  });
  it('issue que não existe, que a API diz ser PR, fechada ou fora de esteira:pr-aberto → não roda, com o motivo', () => {
    const foraDoEstado = 'a issue não está em esteira:pr-aberto';
    const casos = [
      [null, 'issue não encontrada'],
      [issueCrua({ pull_request: { url: 'x' } }), 'é um PR, não uma issue'],
      [issueCrua({ state: 'closed' }), 'issue fechada'],
      [issueCrua({ labels: [{ name: 'esteira:implementando' }] }), foraDoEstado],
      [issueCrua({ labels: [{ name: 'esteira:pausada' }] }), foraDoEstado],
      [issueCrua({ labels: [] }), foraDoEstado],
      [issueCrua({ labels: undefined }), foraDoEstado],
    ];
    for (const [issueDaApi, motivo] of casos) {
      const r = ajustar(evento('@claude troca'), { issueDaApi });
      assert.deepEqual(r, { rodar: false, acao: 'ignorar', motivo, rodada: null, issue: 7 }, motivo);
    }
  });
  it('nenhum PR da esteira aberto para a issue, ou mais de um → não roda, com o motivo de unicoPrDaEsteira', () => {
    const nenhum = 'nenhum PR da esteira aberto para a issue #7';
    const segundo = prCru({ number: 10, head: { ...prCru().head, ref: 'esteira/7-outro' } });
    const casos = [
      [[], nenhum],
      [null, nenhum],
      [[daPessoa(), deOutraIssue()], nenhum],
      [[prCru({ state: 'closed' })], nenhum],
      [[prCru(), segundo], 'mais de um PR da esteira aberto para a issue #7 (#9, #10): feche os que sobram'],
    ];
    for (const [prs, motivo] of casos) {
      const r = ajustar(evento('@claude troca'), { prs });
      assert.deepEqual(r, { rodar: false, acao: 'ignorar', motivo, rodada: null, issue: 7 }, motivo);
    }
  });
  it('o comentário relido na API: apagado ou editado → não roda, com a issue e o PR', () => {
    const casos = [
      [null, 'o comentário do pedido foi apagado'],
      [comentarioDaApi({ updated_at: '2026-12-18T10:00:05Z' }), 'o comentário do pedido foi editado; comente de novo'],
    ];
    for (const [agora, motivo] of casos) {
      const r = ajustar(evento('@claude troca'), { comentario: agora });
      assert.deepEqual(r, { rodar: false, acao: 'ignorar', motivo, rodada: null, issue: 7, pr: 9 }, motivo);
    }
  });
  it('o PR da issue sem o commit do topo em 40 hex minúsculos → não roda, com a issue e o PR', () => {
    for (const sha of [undefined, 'A'.repeat(40), `${'a'.repeat(40)}\n`]) {
      const r = ajustar(evento('@claude troca'), { prs: [prCru({ head: { ...prCru().head, sha } })] });
      assert.deepEqual(r, {
        rodar: false, acao: 'ignorar', motivo: 'o PR veio sem o commit do topo', rodada: null, issue: 7, pr: 9,
      }, String(sha));
    }
  });
  it('o filtro é o mesmo do PR: estranho, bot, marcador, sem gatilho e o número do comentário', () => {
    assert.equal(ajustar(evento('@claude oi', ESTRANHO)).motivo, foraDoConfig('alguem-de-fora', 'responder'));
    assert.equal(ajustar(evento('@claude oi', BOT_ACTIONS)).motivo, 'autor é bot');
    assert.equal(ajustar(evento('<!-- esteira:bot tipo=pausa etapa=ajustar -->\n@claude oi')).motivo, 'comentário da esteira');
    assert.equal(ajustar(evento('troca o texto')).motivo, 'sem @claude');
    const semId = evento('@claude troca');
    semId.payload.comment.id = '4401';
    assert.equal(ajustar(semId).motivo, 'o evento veio sem o número do comentário');
  });
  it('com o PR na entrada, mas o evento numa issue, decide pela issue (o evento diz onde foi o pedido)', () => {
    const r = decidir({
      modo: 'ajustar', evento: evento('@claude troca'), config: CONFIG, ator: TITULAR.login, pr: prCru(),
      comentario: comentarioDaApi(),
    });
    assert.deepEqual(r, { rodar: false, acao: 'ignorar', motivo: 'issue não encontrada', rodada: null, issue: 7 });
  });
});

describe('ehPrDaEsteira (ajustar e corrigir-ci)', () => {
  const comHead = (extra) => prCru({ head: { ...prCru().head, ...extra } });

  it('o PR que o abrir-pr monta (corpo de montarCorpoPR) é da esteira e devolve a issue da branch', () => {
    const corpo = montarCorpoPR(saidaImplementacao(), 7);
    assert.equal(ehPrDaEsteira(prCru({ body: corpo }), CONFIG), 7);
    assert.equal(motivoForaDaEsteira(prCru({ body: corpo }), CONFIG), '');
  });
  it('fechamentos no texto do Claude não mudam a issue: chegam neutralizados, antes do "Closes #n"', () => {
    const corpo = montarCorpoPR(saidaImplementacao({ resumo: 'Fixes #99, closes: #98.', como: 'Resolves #97' }), 7);
    assert.equal(ehPrDaEsteira(prCru({ body: corpo }), CONFIG), 7);
  });
  it('branch com -tN, corpo com CRLF (editado na web) e PR em rascunho continuam da esteira', () => {
    assert.equal(ehPrDaEsteira(comHead({ ref: 'esteira/7-filtro-t2' }), CONFIG), 7);
    assert.equal(ehPrDaEsteira(prCru({ body: prCru().body.replace(/\n/g, '\r\n') }), CONFIG), 7);
    assert.equal(ehPrDaEsteira(prCru({ draft: true }), CONFIG), 7);
  });
  it('autor: só o github-actions[bot] do tipo Bot', () => {
    for (const user of [{ ...TITULAR }, { login: 'claude[bot]', type: 'Bot' }, { login: 'github-actions[bot]', type: 'User' }, null]) {
      assert.equal(ehPrDaEsteira(prCru({ user }), CONFIG), null, JSON.stringify(user));
    }
  });
  it('marcador tipo=pr na 1ª linha (outro tipo ou mais abaixo não vale)', () => {
    for (const body of ['Closes #7', `${marcadorBot('ci')}\nCloses #7`, `oi\n${marcadorBot('pr')}\nCloses #7`, null]) {
      assert.equal(motivoForaDaEsteira(prCru({ body }), CONFIG), 'PR sem o marcador da esteira', String(body));
    }
  });
  it('fork (outro repositório ou o fork apagado) e fechado', () => {
    assert.equal(ehPrDaEsteira(comHead({ repo: { full_name: 'outra/app-exemplo' } }), CONFIG), null);
    assert.equal(ehPrDaEsteira(comHead({ repo: null }), CONFIG), null);
    assert.equal(motivoForaDaEsteira(prCru({ head: { ...prCru().head, repo: null }, base: { ref: CONFIG.branches.base, repo: null } }), CONFIG), 'PR de fork');
    assert.equal(ehPrDaEsteira(prCru({ state: 'closed' }), CONFIG), null);
  });
  it('prefixo + número: esteira/<n>-<slug> inteiro', () => {
    for (const ref of ['esteira/07-filtro', 'esteira/7-Filtro', 'esteira/7', 'esteira/7-', 'esteira/0-x', 'x/esteira/7-filtro', undefined]) {
      assert.equal(ehPrDaEsteira(comHead({ ref }), CONFIG), null, String(ref));
    }
  });
  it('Closes: o primeiro fechamento do corpo é o da issue da branch', () => {
    const marcador = marcadorBot('pr');
    assert.equal(ehPrDaEsteira(prCru({ body: `${marcador}\nCloses #8` }), CONFIG), null);
    assert.equal(ehPrDaEsteira(prCru({ body: `${marcador}\nTexto.` }), CONFIG), null);
    // Um fechamento escrito à mão antes do da esteira tira o PR da esteira (falha fechada, com o motivo).
    assert.equal(ehPrDaEsteira(prCru({ body: `${marcador}\nFixes #12\nCloses #7` }), CONFIG), null);
    assert.equal(ehPrDaEsteira(prCru({ body: `${marcador}\nCloses #9, closes #7` }), CONFIG), null);
    assert.equal(ehPrDaEsteira(prCru({ body: `${marcador}\nfixes: #7` }), CONFIG), 7);
  });
  it('base diferente da do config', () => {
    assert.equal(ehPrDaEsteira(prCru({ base: { ...prCru().base, ref: 'main' } }), CONFIG), null);
  });
  it('sem config (ou sem branches.base), lança: o PR nunca é aceito por falta de config', () => {
    for (const config of [undefined, null, {}, { branches: {} }, { branches: { base: '' } }]) {
      assert.throws(() => ehPrDaEsteira(prCru(), config), /falta o config \(branches\.base\)/, JSON.stringify(config));
    }
  });
});

describe('unicoPrDaEsteira (o PR da issue e o PR da branch)', () => {
  const daIssue = (n, numeroPR, ref) => prCru({
    number: numeroPR, body: `${marcadorBot('pr')}\nCloses #${n}`, head: { ...prCru().head, ref },
  });
  const doDono = prCru({ number: 20, user: { ...TITULAR }, head: { ...prCru().head, ref: 'feature/7-x' } });

  it('um só PR da esteira para a issue: ele, entre PRs de outras issues e do dono', () => {
    const r = unicoPrDaEsteira([daIssue(8, 10, 'esteira/8-x'), prCru(), doDono], CONFIG, { issue: 7 });
    assert.equal(r.pr.number, 9);
    assert.equal(r.issue, 7);
    assert.equal(r.motivo, '');
  });
  it('nenhum ou dois PRs da esteira para a issue: não escolhe, e diz por quê', () => {
    assert.equal(unicoPrDaEsteira([doDono, prCru({ state: 'closed' })], CONFIG, { issue: 7 }).motivo,
      'nenhum PR da esteira aberto para a issue #7');
    assert.equal(unicoPrDaEsteira([prCru(), daIssue(7, 11, 'esteira/7-filtro-t2')], CONFIG, { issue: 7 }).motivo,
      'mais de um PR da esteira aberto para a issue #7 (#9, #11): feche os que sobram');
    assert.equal(unicoPrDaEsteira(undefined, CONFIG, { issue: 7 }).pr, null);
  });
  it('o mesmo PR duas vezes na lista (paginada) conta uma; dois PRs diferentes seguem sendo dois', () => {
    const r = unicoPrDaEsteira([prCru(), doDono, prCru()], CONFIG, { issue: 7 });
    assert.deepEqual({ numero: r.pr?.number, issue: r.issue, motivo: r.motivo }, { numero: 9, issue: 7, motivo: '' });
    assert.equal(unicoPrDaEsteira([prCru(), prCru()], CONFIG, { branch: 'esteira/7-filtro' }).pr.number, 9);
    assert.equal(unicoPrDaEsteira([prCru(), daIssue(7, 11, 'esteira/7-filtro-t2'), prCru()], CONFIG, { issue: 7 }).motivo,
      'mais de um PR da esteira aberto para a issue #7 (#9, #11): feche os que sobram');
  });
  it('pela branch: só o PR daquela branch', () => {
    const lista = [prCru(), daIssue(7, 11, 'esteira/7-filtro-t2')];
    assert.equal(unicoPrDaEsteira(lista, CONFIG, { branch: 'esteira/7-filtro-t2' }).pr.number, 11);
    assert.equal(unicoPrDaEsteira(lista, CONFIG, { branch: 'esteira/9-y' }).motivo, 'nenhum PR da esteira aberto para a branch');
  });
});

describe('decidir · corrigir-ci', () => {
  const SHA_CI = 'c'.repeat(40);
  const wr = (extra = {}) => ({
    nome: 'workflow_run',
    payload: {
      action: 'completed',
      repository: { full_name: 'dono/repo' },
      workflow_run: {
        conclusion: 'failure',
        event: 'push',
        head_branch: 'esteira/7-filtro',
        head_sha: SHA_CI,
        id: 4242,
        head_repository: { full_name: 'dono/repo' },
        head_commit: { message: 'feat: filtro' },
        actor: { login: 'app-de-envio[bot]', type: 'Bot' },
        ...extra,
      },
    },
  });
  const BOTS = ['app-de-envio[bot]'];
  /** O motivo do push de um bot que não é o da App de envio: aponta para o app.slug, não para pessoas. */
  const botDeFora = (login) => `push de pessoa não autorizada: ${login} não é o bot da App de envio (app.slug do `
    + '.esteira/config.json)';
  const corrigir = (evento, extra = {}) => decidir({
    modo: 'corrigir-ci', evento, config: CONFIG, botsDeEnvio: BOTS, prs: [prCru()], topoAtual: SHA_CI, comentarios: [], ...extra,
  });

  it('falha de push da App de envio numa branch da esteira → corrige, com o commit e o run da CI', () => {
    const r = corrigir(wr());
    assert.equal(r.rodar, true);
    assert.equal(r.acao, 'corrigir');
    assert.equal(r.pr, 9);
    assert.equal(r.issue, 7);
    assert.equal(r.sha, SHA_CI);
    assert.equal(r.runId, 4242);
  });
  it('evento sem o commit (40 hexadecimais) ou sem o número do run → ignora, com o motivo', () => {
    const motivo = 'o evento da CI veio sem o commit ou sem o número do run';
    for (const extra of [{ head_sha: 'abc' }, { head_sha: SHA_CI.toUpperCase() }, { head_sha: undefined }, { id: undefined },
      { id: '4242' }, { id: 0 }, { id: -1 }, { id: 1.5 }]) {
      const r = corrigir(wr(extra), { topoAtual: extra.head_sha ?? SHA_CI });
      assert.equal(r.rodar, false, JSON.stringify(extra));
      assert.equal(r.motivo, motivo, JSON.stringify(extra));
      assert.equal(r.sha, undefined);
    }
  });
  it('só avisar de novo, ou ignorar: sem o commit e sem o run (nada para o job claude baixar)', () => {
    const deNovo = corrigir(wr({ head_commit: { message: 'fix: teste\n\nEsteira-Correcao: ci' } }));
    assert.equal(deNovo.acao, 'avisar_de_novo');
    assert.equal(deNovo.sha, undefined);
    assert.equal(deNovo.runId, undefined);
    assert.equal(corrigir(wr(), { topoAtual: 'd'.repeat(40) }).sha, undefined);
  });
  it('o app do Claude não é mais quem envia: claude[bot] é recusado, e sem a lista de bots de envio a App também', () => {
    assert.equal(corrigir(wr({ actor: { login: 'claude[bot]', type: 'Bot' } })).motivo, botDeFora('claude[bot]'));
    assert.equal(corrigir(wr(), { botsDeEnvio: undefined }).motivo, botDeFora('app-de-envio[bot]'));
    assert.equal(corrigir(wr(), { botsDeEnvio: [] }).motivo, botDeFora('app-de-envio[bot]'));
    assert.equal(corrigir(wr({ actor: { login: 'APP-DE-ENVIO[bot]', type: 'Bot' } })).rodar, true);
  });
  it('só login de bot conta na lista de bots de envio: uma pessoa ali não passa por cima das permissões', () => {
    const r = corrigir(wr({ actor: { ...ESTRANHO } }), { botsDeEnvio: [ESTRANHO.login] });
    assert.equal(r.motivo, `push de ${foraDoConfig('alguem-de-fora', 'aprovar')}`);
  });
  it('o titular também pode empurrar na branch da esteira (com a permissão aprovar)', () => {
    assert.equal(corrigir(wr({ actor: { ...TITULAR } }), { botsDeEnvio: [] }).rodar, true);
  });

  it('trailer Esteira-Correcao: ci no topo → só avisa', () => {
    const r = corrigir(wr({ head_commit: { message: 'fix: teste\n\nEsteira-Correcao: ci' } }));
    assert.equal(r.rodar, false);
    assert.equal(r.acao, 'avisar_de_novo');
  });
  it('fork, sucesso, push de estranho, commit antigo ou nenhum PR → ignora', () => {
    assert.equal(corrigir(wr({ head_repository: { full_name: 'outro/repo' } })).rodar, false);
    assert.equal(corrigir(wr({ conclusion: 'success' })).rodar, false);
    assert.equal(corrigir(wr({ actor: ESTRANHO })).rodar, false);
    assert.equal(corrigir(wr(), { topoAtual: 'def' }).rodar, false);
    assert.equal(corrigir(wr(), { prs: [] }).motivo, 'nenhum PR da esteira aberto para a branch');
  });
  it('só o PR da esteira da branch conta: o do dono primeiro na lista não é escolhido, e dois PRs da esteira → ignora', () => {
    const doDono = prCru({ number: 20, user: { ...TITULAR } });
    assert.equal(corrigir(wr(), { prs: [doDono] }).motivo, 'nenhum PR da esteira aberto para a branch');
    const outraBranch = prCru({ head: { ...prCru().head, ref: 'esteira/7-filtro-t2' } });
    assert.equal(corrigir(wr(), { prs: [outraBranch] }).motivo, 'nenhum PR da esteira aberto para a branch');
    const r = corrigir(wr(), { prs: [doDono, prCru()] });
    assert.equal(r.rodar, true);
    assert.equal(r.pr, 9);
    const dois = corrigir(wr(), { prs: [prCru(), prCru({ number: 11 })] });
    assert.equal(dois.rodar, false);
    assert.equal(dois.motivo, 'mais de um PR da esteira aberto para a branch (#9, #11): feche os que sobram');
  });
  it('a CI do evento precisa ser a do config (ci.workflow): igual, nada; diferente ou faltando, o motivo', () => {
    assert.equal(divergenciaDaCi({ name: CONFIG.ci.workflow }, CONFIG), '');
    assert.equal(divergenciaDaCi({ name: 'Outra CI' }, CONFIG),
      'chamador e config divergem: o chamador ouve a CI "Outra CI", mas o ci.workflow do config é Checagem');
    for (const [wr, config] of [[{ name: 'checagem' }, CONFIG], [{ name: `${CONFIG.ci.workflow} ` }, CONFIG], [{}, CONFIG],
      [undefined, CONFIG], [{ name: '' }, { ...CONFIG, ci: { ...CONFIG.ci, workflow: '' } }], [{ name: 'Checagem' }, {}]]) {
      assert.match(divergenciaDaCi(wr, config), /^chamador e config divergem: /, JSON.stringify(wr));
    }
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

describe('freio (ESTEIRA_DESLIGADA)', () => {
  it('liga com "true" sem diferenciar maiúsculas e sem os brancos das pontas', () => {
    for (const valor of ['true', 'TRUE', 'True', ' true ', 'true\n', '\ttrue']) assert.equal(freioLigado(valor), true, JSON.stringify(valor));
  });
  it('qualquer outra coisa, ou nada, deixa andar', () => {
    for (const valor of ['', undefined, null, 'false', '1', 'sim', 'yes', 'truee', 'tru e', true, ['true']]) {
      assert.equal(freioLigado(valor), false, JSON.stringify(valor));
    }
  });
  it('o nome e o motivo', () => {
    assert.equal(FREIO, 'ESTEIRA_DESLIGADA');
    assert.equal(MOTIVO_FREIO, 'freio ligado (variável ESTEIRA_DESLIGADA)');
    assert.ok(LIMPAR.includes(FREIO), 'o freio do pai vazaria para os testes de CLI');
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

  it('chamador e núcleo com contratos diferentes (o padrão do input é "0"; o chamador pode ser mais novo): frase neutra, com os dois valores', () => {
    for (const chamador of ['0', '', undefined, '2', '1 ']) {
      const erros = errosDoContrato({ ...certo, chamador });
      assert.equal(erros.length, 1, String(chamador));
      assert.equal(erros[0], `chamador e núcleo com contratos diferentes (chamador "${chamador ?? ''}", núcleo "1"): ${ATUALIZAR}`);
    }
  });

  it('a instrução é a que funciona hoje: copiar de novo os chamadores da versão do uses: (nenhum comando que não existe)', () => {
    assert.equal(ATUALIZAR, 'copie de novo os 5 chamadores de modelos/chamadores/, da versão que está no uses: deles '
      + '(INSTALAR.md, passo 4)');
    assert.ok(!ATUALIZAR.includes('/esteira:'));
  });

  it('chamador certo rodando de outro lugar (outra branch, tag, refs/pull, outra caixa, sem ref): diz onde rodou e qual branch usar, sem mandar atualizar', () => {
    const arquivo = 'dono/repo/.github/workflows/esteira-triagem.yml';
    for (const [ref, mostrado] of [
      ['@refs/heads/teste', 'refs/heads/teste'],
      ['@refs/tags/v1', 'refs/tags/v1'],
      ['@refs/pull/3/merge', 'refs/pull/3/merge'],
      ['@refs/heads/Main', 'refs/heads/Main'],
      ['@', 'lugar nenhum'],
      ['', 'lugar nenhum'],
    ]) {
      const erros = errosDoContrato({ ...certo, workflowRef: `${arquivo}${ref}` });
      assert.deepEqual(erros, [
        `o chamador rodou de ${mostrado}; a esteira só roda pelo chamador da branch padrão (main). No Run workflow, use a branch main`,
      ], ref);
    }
  });

  it('outro arquivo (outro nome, .yaml, outro fluxo, outra pasta) ou outro repositório: manda atualizar, com o que veio', () => {
    for (const workflowRef of [
      'dono/repo/.github/workflows/triagem.yml@refs/heads/main',
      'dono/repo/.github/workflows/esteira-triagem.yaml@refs/heads/main',
      'dono/repo/.github/workflows/esteira-implementar.yml@refs/heads/main',
      'dono/repo/.github/workflows/Esteira-Triagem.yml@refs/heads/main',
      'dono/repo/outra/.github/workflows/esteira-triagem.yml@refs/heads/main',
      'outro/repo/.github/workflows/esteira-triagem.yml@refs/heads/main',
      'dono/repo-x/.github/workflows/esteira-triagem.yml@refs/heads/main',
      // Outro repositório com o nome do mesmo tamanho: o corte por posição sozinho não o recusaria.
      'dona/repo/.github/workflows/esteira-triagem.yml@refs/heads/main',
      'dono/repx/.github/workflows/esteira-triagem.yml@refs/heads/main',
      'dono/repo/@refs/heads/main',
    ]) {
      const [caminho] = workflowRef.split('@');
      assert.deepEqual(errosDoContrato({ ...certo, workflowRef }), [
        `o chamador precisa ser o .github/workflows/esteira-triagem.yml deste repositório (veio ${caminho}): ${ATUALIZAR}`,
      ], workflowRef);
    }
    for (const workflowRef of ['', undefined, null, 42]) {
      assert.deepEqual(errosDoContrato({ ...certo, workflowRef }), [
        `o chamador precisa ser o .github/workflows/esteira-triagem.yml deste repositório (veio nenhum): ${ATUALIZAR}`,
      ], String(workflowRef));
    }
  });

  it('o caminho e a ref se separam no PRIMEIRO "@": uma branch com "@" no nome é a ref, não outro arquivo', () => {
    const [erro] = errosDoContrato({ ...certo, workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/x@y' });
    assert.ok(erro.startsWith(`o chamador rodou de ${nomeSeguro('refs/heads/x@y')}; `), erro);
  });

  it('uma base com "@" no nome (a@b) passa: o corte no primeiro "@" deixa a ref inteira', () => {
    const comArroba = { ...certo, base: 'a@b', padrao: 'a@b' };
    assert.deepEqual(errosDoContrato({ ...comArroba, workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/a@b' }), []);
    // A mesma base, rodando da parte de antes do "@": outro lugar.
    const [erro] = errosDoContrato({ ...comArroba, workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/a' });
    assert.ok(erro.startsWith('o chamador rodou de refs/heads/a; '), erro);
  });

  it('dono/repo com outra caixa é o mesmo repositório (o GitHub não diferencia)', () => {
    assert.deepEqual(errosDoContrato({ ...certo, workflowRef: 'Dono/Repo/.github/workflows/esteira-triagem.yml@refs/heads/main' }), []);
  });

  it('o arquivo é o do fluxo: esteira-<fluxo>.yml para cada modo', () => {
    for (const modo of MODOS) {
      const workflowRef = `dono/repo/.github/workflows/esteira-${modo}.yml@refs/heads/main`;
      assert.deepEqual(errosDoContrato({ ...certo, modo, workflowRef }), [], modo);
    }
    assert.throws(() => errosDoContrato({ ...certo, modo: 'outro' }), /fluxo desconhecido: outro/);
  });

  it('nome com caractere de controle ou bidi sai escapado pelo nomeSeguro, nunca cru', () => {
    const [erro] = errosDoContrato({ ...certo, workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/x\u202Ey' });
    assert.ok(!erro.includes('\u202E'), erro);
    assert.match(erro, /^o chamador rodou de "refs\/heads\/x\\u202[eE]y"; /);
    const [outro] = errosDoContrato({ ...certo, workflowRef: 'dono/repo/.github/workflows/esteira-\u0007triagem.yml@refs/heads/main' });
    assert.ok(!outro.includes('\u0007'), outro);
  });

  it('a branch padrão do evento também sai pelo nomeSeguro', () => {
    const [erro] = errosDoContrato({ ...certo, padrao: 'x\u202Ey' });
    assert.equal(erro, `a branch base do config (main) não é a branch padrão do repositório (${nomeSeguro('x\u202Ey')})`);
    assert.ok(!erro.includes('\u202E'), erro);
  });

  it('sem a branch padrão no evento: falha fechada, com a frase (antes passava sem conferir)', () => {
    for (const padrao of [undefined, null, '', 7]) {
      assert.deepEqual(errosDoContrato({ ...certo, padrao }), ['o evento não trouxe a branch padrão do repositório'], String(padrao));
    }
  });

  it('cada causa tem a sua frase, e todas saem juntas', () => {
    const erros = errosDoContrato({ ...certo, chamador: '0', workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/teste', padrao: undefined });
    assert.equal(erros.length, 3);
    assert.match(erros[0], /^chamador e núcleo com contratos diferentes /);
    assert.match(erros[1], /^o chamador rodou de refs\/heads\/teste;/);
    assert.equal(erros[2], 'o evento não trouxe a branch padrão do repositório');
  });

  it('FLUXOS são os modos e a guarda; arquivoDoChamador dá o nome fixo e recusa o resto', () => {
    assert.deepEqual(FLUXOS, [...MODOS, 'guarda']);
    assert.ok(Object.isFrozen(FLUXOS));
    for (const fluxo of FLUXOS) assert.equal(arquivoDoChamador(fluxo), `esteira-${fluxo}.yml`);
    for (const fluxo of ['', 'outro', undefined, 'triagem ', 'TRIAGEM']) {
      assert.throws(() => arquivoDoChamador(fluxo), /fluxo desconhecido/, String(fluxo));
    }
  });

  it('base do config diferente da branch padrão do repositório', () => {
    const erros = errosDoContrato({
      ...certo, base: 'develop', workflowRef: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/develop',
    });
    assert.deepEqual(erros, ['a branch base do config (develop) não é a branch padrão do repositório (main)']);
  });

  it('o número do chamador é cortado na mensagem', () => {
    const [erro] = errosDoContrato({ ...certo, chamador: 'x'.repeat(500) });
    assert.ok(erro.includes(`(chamador "${'x'.repeat(10)}", `), erro);
    assert.ok(!erro.includes('x'.repeat(11)), erro);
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
  it('espaco (espaço ou tabulação no segredo) diz para colar só o token', () => {
    assert.equal(erroDaCredencial('espaco'), 'o segredo CLAUDE_CODE_OAUTH_TOKEN tem espaço ou tabulação: cole só o token, sem espaços nem texto em volta');
  });
  it('um estado estranho nunca é repetido na frase (nem um que pareça um token)', () => {
    const parecido = ['sk', 'ant', 'oat01', 'x'.repeat(24)].join('-');
    for (const estado of [parecido, `ok ${parecido}`, '<script>']) {
      const frase = erroDaCredencial(estado);
      assert.ok(!frase.includes(estado), frase);
      assert.match(frase, /^falta o segredo/);
    }
  });
});

describe('chave da App de envio e os erros de credencial de cada modo', () => {
  it('ok não tem erro; formato e falta dizem o que fazer; qualquer outro valor conta como falta', () => {
    assert.equal(erroDaChaveDaApp('ok'), '');
    assert.match(erroDaChaveDaApp('formato'), /não parece uma chave privada: cole o arquivo \.pem da App inteiro/);
    assert.ok(!erroDaChaveDaApp('formato').includes('-----'), 'a frase não escreve o começo de uma chave');
    for (const estado of ['falta', undefined, '', 'OK']) assert.match(erroDaChaveDaApp(estado), /^falta o segredo ESTEIRA_APP_PRIVATE_KEY/, String(estado));
  });
  it('a triagem nunca pede a chave da App; as obras pedem, depois da credencial do Claude', () => {
    assert.deepEqual(errosDeCredencial({ modo: 'triagem', claude: 'ok', app: undefined }), []);
    assert.deepEqual(errosDeCredencial({ modo: 'triagem', claude: 'quebra', app: 'formato' }), [erroDaCredencial('quebra')]);
    for (const modo of ['implementar', 'ajustar', 'corrigir-ci']) {
      assert.deepEqual(errosDeCredencial({ modo, claude: 'ok', app: 'ok' }), [], modo);
      for (const app of ['falta', 'formato', undefined]) {
        assert.deepEqual(errosDeCredencial({ modo, claude: 'ok', app }), [erroDaChaveDaApp(app)], `${modo} ${app}`);
      }
      assert.deepEqual(errosDeCredencial({ modo, claude: 'espaco', app: 'falta' }), [erroDaCredencial('espaco'), erroDaChaveDaApp('falta')], modo);
    }
  });
});

describe('errosAntesDeRodar: contrato, credencial e alvo de uma vez', () => {
  const HEAD = 'c'.repeat(40);
  const ENV_CERTO = {
    CHAMADOR: CONTRATO, WORKFLOW_REF: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/trunk', CREDENCIAL: 'ok', CHAVE_APP: 'ok',
  };
  const base = { modo: 'triagem', env: ENV_CERTO, config: CONFIG, repositorio: 'dono/repo', padrao: 'trunk', cwd: '/repo' };
  /** Um conferirAlvo de mentira que conta as chamadas. */
  const espiao = (resultado) => {
    const chamadas = [];
    const conferir = (args) => {
      chamadas.push(args);
      if (resultado instanceof Error) throw resultado;
      return resultado;
    };
    return { chamadas, conferir };
  };

  it('os modos com alvo são os que baixam o topo da base: triagem e implementar', () => {
    assert.deepEqual(MODOS_COM_ALVO, ['triagem', 'implementar']);
  });

  it('tudo certo: sem erros, e o sha é o HEAD que o alvo conferiu, lido uma vez só', () => {
    const { chamadas, conferir } = espiao({ head: HEAD, problemas: [] });
    assert.deepEqual(errosAntesDeRodar({ ...base, conferir }), { erros: [], sha: HEAD, problemas: [] });
    assert.deepEqual(chamadas, [{ cwd: '/repo' }]);
  });

  it('contrato, credencial e alvo errados: os três, nessa ordem, com os problemas do alvo devolvidos', () => {
    const problemas = [{ caminho: '.mcp.json', motivo: 'm' }];
    const { conferir } = espiao({ head: HEAD, problemas });
    const env = { ...ENV_CERTO, CHAMADOR: '0', WORKFLOW_REF: 'dono/repo/.github/workflows/esteira-triagem.yml@refs/heads/x', CREDENCIAL: 'falta' };
    const r = errosAntesDeRodar({ ...base, conferir, env });
    const doContrato = errosDoContrato({
      modo: 'triagem', chamador: '0', workflowRef: env.WORKFLOW_REF, repositorio: 'dono/repo', base: 'trunk', padrao: 'trunk',
    });
    assert.equal(doContrato.length, 2);
    assert.deepEqual(r.erros, [...doContrato, erroDaCredencial('falta'), motivoDoAlvo(problemas)]);
    assert.deepEqual(r.problemas, problemas);
    assert.equal(r.sha, HEAD);
  });

  it('ajustar e corrigir-ci não conferem o alvo aqui (a ponta do PR é dos passos 8 e 9) e não têm sha', () => {
    for (const modo of ['ajustar', 'corrigir-ci']) {
      const { chamadas, conferir } = espiao({ head: HEAD, problemas: [{ caminho: 'x', motivo: 'm' }] });
      const env = { ...ENV_CERTO, WORKFLOW_REF: `dono/repo/.github/workflows/esteira-${modo}.yml@refs/heads/trunk` };
      assert.deepEqual(errosAntesDeRodar({ ...base, modo, env, conferir }), { erros: [], sha: '', problemas: [] }, modo);
      assert.deepEqual(chamadas, [], modo);
    }
    const { chamadas, conferir } = espiao({ head: HEAD, problemas: [] });
    const env = { ...ENV_CERTO, WORKFLOW_REF: 'dono/repo/.github/workflows/esteira-implementar.yml@refs/heads/trunk' };
    assert.equal(errosAntesDeRodar({ ...base, modo: 'implementar', env, conferir }).sha, HEAD);
    assert.equal(chamadas.length, 1);
  });

  it('se a conferência do alvo falhar, a frase entra junto com os outros erros, sem sha', () => {
    const { conferir } = espiao(new Error('não consegui ler o commit baixado (HEAD)'));
    const r = errosAntesDeRodar({ ...base, conferir, env: { ...ENV_CERTO, CREDENCIAL: 'quebra' } });
    assert.deepEqual(r, {
      erros: [erroDaCredencial('quebra'), 'não consegui conferir o repositório (não consegui ler o commit baixado (HEAD))'],
      sha: '',
      problemas: [],
    });
  });
});

describe('titular: com a assinatura, só ele aciona', () => {
  const COM_SEGUNDA = { ...CONFIG, pessoas: { ...CONFIG.pessoas, 'pessoa-b': { pode: ['pedir', 'responder', 'aprovar'] } } };

  it('podeAcionar: o titular com a permissão pedida; uma 2ª pessoa num config montado à mão, não', () => {
    for (const permissao of ['pedir', 'responder', 'aprovar']) {
      assert.equal(podeAcionar(CONFIG, 'pessoa-a', permissao), true, permissao);
      assert.equal(podeAcionar(CONFIG, 'PESSOA-A', permissao), true, permissao);
      assert.equal(podeAcionar(COM_SEGUNDA, 'pessoa-b', permissao), false, permissao);
    }
    assert.equal(podeAcionar(CONFIG_SO_RESPONDE, 'pessoa-b', 'responder'), true);
    assert.equal(podeAcionar(CONFIG_SO_RESPONDE, 'pessoa-b', 'aprovar'), false);
    for (const login of [undefined, '', 'alguem-de-fora']) assert.equal(podeAcionar(CONFIG, login, 'pedir'), false, String(login));
  });
  it('a 2ª pessoa é ignorada no filtro, nos 3 jeitos de acionar, e o motivo diz que falta ser o titular', () => {
    const b = { login: 'pessoa-b', type: 'User' };
    const naoTitular = 'pessoa não autorizada: pessoa-b não é o titular (auth.titular do .esteira/config.json); com a '
      + 'credencial assinatura, só o titular aciona';
    assert.equal(decidir({ modo: 'triagem', evento: eventoLabel('esteira:ideia', { sender: b }), config: COM_SEGUNDA, labels: [], comentarios: [] }).motivo, naoTitular);
    assert.equal(decidir({ modo: 'triagem', evento: eventoComentario('oi', { user: b }), config: COM_SEGUNDA, labels: [], comentarios: [] }).motivo, naoTitular);
    assert.equal(decidir({ modo: 'implementar', evento: eventoDispatch(7, b), config: COM_SEGUNDA, ator: 'pessoa-b', labels: [], comentarios: [] }).motivo, naoTitular);
    assert.equal(decidir({ modo: 'ajustar', evento: eventoComentario('@claude oi', { user: b, numero: 9, pr: true }), config: COM_SEGUNDA, pr: prCru() }).motivo, naoTitular);
    const push = {
      nome: 'workflow_run',
      payload: {
        action: 'completed',
        repository: { full_name: REPOSITORIO },
        workflow_run: {
          conclusion: 'failure', event: 'push', head_branch: 'esteira/7-filtro', head_sha: 'c'.repeat(40), id: 4242,
          head_repository: { full_name: REPOSITORIO }, actor: b,
        },
      },
    };
    assert.equal(decidir({ modo: 'corrigir-ci', evento: push, config: COM_SEGUNDA, prs: [prCru()], topoAtual: 'c'.repeat(40), comentarios: [] }).motivo, `push de ${naoTitular}`);
    assert.equal(decidir({ modo: 'corrigir-ci', evento: push, config: { ...COM_SEGUNDA, auth: { ...CONFIG.auth, titular: 'pessoa-b' } }, prs: [prCru()], topoAtual: 'c'.repeat(40), comentarios: [] }).rodar, true);
  });
  it('ehTitular sem diferenciar maiúsculas, e nunca sem login ou sem titular', () => {
    assert.equal(ehTitular(CONFIG, 'Pessoa-A'), true);
    for (const [config, login] of [[CONFIG, ''], [CONFIG, undefined], [CONFIG, 'pessoa-b'], [{}, 'pessoa-a'], [undefined, 'pessoa-a'], [{ auth: { titular: '' } }, '']]) {
      assert.equal(ehTitular(config, login), false, `${JSON.stringify(config)} ${login}`);
    }
  });
  it('ehLoginDeBot: <nome>[bot], e só isso', () => {
    for (const login of ['github-actions[bot]', 'app-x[bot]', 'A1[bot]', 'x[bot]']) assert.equal(ehLoginDeBot(login), true, login);
    for (const login of ['x[bot]x', '[bot]', 'pessoa-a', '-x[bot]', 'x-[bot]', 'x [bot]', 'x[Bot]', undefined, 7]) {
      assert.equal(ehLoginDeBot(login), false, String(login));
    }
  });
});

describe('motivoDaPessoa: o login recusado e o que conferir no config', () => {
  const COM_SEGUNDA = { ...CONFIG, pessoas: { ...CONFIG.pessoas, 'pessoa-b': { pode: ['pedir', 'responder', 'aprovar'] } } };

  it('quem pode acionar não tem motivo (vazio), sem diferenciar maiúsculas', () => {
    for (const permissao of ['pedir', 'responder', 'aprovar']) {
      assert.equal(motivoDaPessoa(CONFIG, 'pessoa-a', permissao), '', permissao);
      assert.equal(motivoDaPessoa(CONFIG, 'PESSOA-A', permissao), '', permissao);
    }
    assert.equal(motivoDaPessoa(CONFIG_SO_RESPONDE, 'pessoa-b', 'responder'), '');
  });
  it('fora do config: o login, a permissão e, com a assinatura, o lembrete do titular', () => {
    assert.equal(motivoDaPessoa(CONFIG, 'alguem-de-fora', 'pedir'), foraDoConfig('alguem-de-fora', 'pedir'));
    assert.equal(motivoDaPessoa(CONFIG, 'alguem-de-fora', 'aprovar'), 'pessoa não autorizada: alguem-de-fora não está '
      + 'em pessoas do .esteira/config.json com a permissão aprovar; com a credencial assinatura, só o titular '
      + '(auth.titular) aciona');
    // Sem a assinatura (um config montado à mão), nada de lembrete do titular.
    const semAssinatura = { ...CONFIG, auth: { credencial: 'outra' } };
    assert.equal(motivoDaPessoa(semAssinatura, 'alguem-de-fora', 'pedir'), semPermissao('alguem-de-fora', 'pedir'));
  });
  it('o titular sem a permissão pedida: só a permissão, sem lembrar a ele que é o titular', () => {
    assert.equal(motivoDaPessoa(CONFIG_SO_RESPONDE, 'pessoa-b', 'pedir'), semPermissao('pessoa-b', 'pedir'));
    assert.equal(motivoDaPessoa(CONFIG_SO_RESPONDE, 'PESSOA-B', 'aprovar'), semPermissao('PESSOA-B', 'aprovar'));
  });
  it('em pessoas, com a permissão, mas sem ser o titular (config montado à mão): falta ser o titular', () => {
    assert.equal(motivoDaPessoa(COM_SEGUNDA, 'pessoa-b', 'pedir'), 'pessoa não autorizada: pessoa-b não é o titular '
      + '(auth.titular do .esteira/config.json); com a credencial assinatura, só o titular aciona');
  });
  it('sem login no evento: diz isso, sem inventar um nome', () => {
    for (const login of [undefined, null, '', 42, {}]) {
      assert.equal(motivoDaPessoa(CONFIG, login, 'pedir'), 'pessoa não autorizada: o evento veio sem o login de quem disparou',
        String(login));
    }
  });
  it('começa sempre por MOTIVO_PESSOA, a frase que os testes e quem lê a anotação procuram', () => {
    assert.equal(MOTIVO_PESSOA, 'pessoa não autorizada');
    const casos = [
      [CONFIG, 'alguem-de-fora', 'pedir'], [CONFIG_SO_RESPONDE, 'pessoa-b', 'aprovar'], [COM_SEGUNDA, 'pessoa-b', 'pedir'],
      [CONFIG, undefined, 'responder'], [undefined, 'pessoa-a', 'pedir'],
    ];
    for (const [config, login, permissao] of casos) {
      assert.ok(motivoDaPessoa(config, login, permissao).startsWith(`${MOTIVO_PESSOA}: `), `${login} ${permissao}`);
    }
  });
  it('um login com caractere estranho sai pelo nomeSeguro: a anotação fica numa linha, sem bidi nem controle', () => {
    for (const login of ['x\u202Ey', 'a\nb', 'a\r::error::b', 'x%0Ay']) {
      const motivo = motivoDaPessoa(CONFIG, login, 'pedir');
      assert.ok(motivo.startsWith(`pessoa não autorizada: ${nomeSeguro(login)} não está em pessoas`), motivo);
      assert.ok(!/[\u202E\n\r%]/.test(motivo), motivo);
      const linha = linhaDaDecisao('triagem', { rodar: false, acao: 'ignorar', motivo });
      assert.equal(linha.split('\n').length, 1, linha);
      // Nenhum outro comando do runner: o único "::" depois do começo é o que fecha o ::notice::.
      assert.ok(linha.startsWith('::notice::'), linha);
      assert.equal(linha.lastIndexOf('::'), '::notice'.length, linha);
    }
  });
});

describe('reexecução (Re-run) por quem não é o titular', () => {
  it('motivoDaReexecucao: sem disparador, igual ao ator ou o titular, vale; alguém de fora, não', () => {
    const r = (ator, disparador) => motivoDaReexecucao({ config: CONFIG, ator, disparador });
    assert.equal(r('pessoa-a', undefined), '');
    assert.equal(r('pessoa-a', ''), '');
    assert.equal(r('pessoa-a', 'PESSOA-A'), '');
    // A mesma pessoa com outra caixa, sem ser o titular: o ator é comparado sem diferenciar maiúsculas.
    assert.equal(r('alguem-de-fora', 'ALGUEM-DE-FORA'), '');
    assert.equal(r('github-actions[bot]', 'github-actions[bot]'), '');
    assert.equal(r('github-actions[bot]', 'pessoa-a'), '', 'o titular reexecutando o run do desbloquear');
    assert.equal(r('pessoa-a', 'alguem-de-fora'), MOTIVO_REEXECUCAO);
    assert.equal(r(undefined, 'alguem-de-fora'), MOTIVO_REEXECUCAO);
    assert.equal(MOTIVO_REEXECUCAO, 'reexecução por quem não é o titular');
  });
  it('o filtro ignora a reexecução de fora em todos os modos, antes de olhar o evento', () => {
    const eventos = {
      triagem: eventoLabel('esteira:ideia'),
      implementar: eventoDispatch(7),
      ajustar: eventoComentario('@claude oi', { numero: 9, pr: true }),
      'corrigir-ci': { nome: 'workflow_run', payload: {} },
    };
    for (const modo of MODOS) {
      const r = filtroInicial({ modo, evento: eventos[modo], config: CONFIG, ator: 'pessoa-a', disparador: 'alguem-de-fora' });
      assert.deepEqual({ rodar: r?.rodar, motivo: r?.motivo }, { rodar: false, motivo: MOTIVO_REEXECUCAO }, modo);
      // Sem evento nenhum, o mesmo: a reexecução vem antes de tudo.
      assert.equal(filtroInicial({ modo, evento: undefined, config: CONFIG, ator: 'pessoa-a', disparador: 'alguem-de-fora' }).motivo, MOTIVO_REEXECUCAO, modo);
    }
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
      app_id: '1',
      app_slug: 'app-exemplo',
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
      app: { id: 98765, slug: 'outra-app' },
    });
    assert.deepEqual(erros, []);
    assert.deepEqual(saidasDoConfig(config, 'triagem'), {
      base: 'develop',
      max_rodadas: '4',
      config: JSON.stringify(config),
      node: '24',
      modelo: 'haiku',
      canal: 'telegram',
      app_id: '98765',
      app_slug: 'outra-app',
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

describe('botsDeEnvioDoConfig', () => {
  it('só o bot da App de envio do config: <slug>[bot]', () => {
    assert.deepEqual(botsDeEnvioDoConfig(CONFIG), ['app-exemplo[bot]']);
    assert.deepEqual(botsDeEnvioDoConfig({ ...CONFIG, app: { id: 2, slug: 'outra-app' } }), ['outra-app[bot]']);
    for (const bot of botsDeEnvioDoConfig(CONFIG)) assert.ok(ehLoginDeBot(bot), bot);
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

describe('decidir pelo CLI de verdade (config da branch padrão)', () => {
  // Com o GitHub falso do cli-decidir.mjs e sem rede. O config é lido antes do evento e da API: um inválido falha
  // antes de tudo (nem há GITHUB_EVENT_PATH), e um válido com uma pessoa de fora para no filtro barato, sem chamar a API.

  it('config válido e pessoa de fora: não roda, sem API, e as saídas do config vão para o GITHUB_OUTPUT', async () => {
    const r = await rodarDecidir({ evento: eventoComentario('oi', { user: ESTRANHO }) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas, []);
    assert.deepEqual(r.erros, []);
    assert.equal(r.resumo, '');
    const { saidas } = r;
    assert.equal(saidas.rodar, 'false');
    assert.equal(saidas.motivo, foraDoConfig('alguem-de-fora', 'responder'));
    // A anotação, que se lê sem login, traz o login recusado e o que conferir no config.
    assert.deepEqual(r.avisos, [`::notice::triagem: não roda (ignorar: ${foraDoConfig('alguem-de-fora', 'responder')})`]);
    assert.equal(saidas.pessoas_responder, 'pessoa-a');
    for (const [nome, valor] of Object.entries(saidasDoConfig(CONFIG, 'triagem'))) assert.equal(saidas[nome], valor, nome);
    assert.equal(saidas.config, JSON.stringify(CONFIG));
    assert.equal(saidas.canal, 'nenhum');
  });

  // Um ajuste e um corrigir-ci que rodam até o fim: contrato certo, credencial ok e a base protegida.
  const API = `/repos/${REPOSITORIO}`;
  const REGRAS_OK = [
    { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true, dismiss_stale_reviews_on_push: true } },
    { type: 'non_fast_forward' },
    { type: 'required_status_checks', parameters: { required_status_checks: CONFIG.ci.checks.map((context) => ({ context })) } },
  ];
  const contrato = (fluxo) => ({
    GITHUB_ACTOR: TITULAR.login,
    CHAMADOR: CONTRATO,
    WORKFLOW_REF: `${REPOSITORIO}/.github/workflows/esteira-${fluxo}.yml@refs/heads/${CONFIG.branches.base}`,
    CREDENCIAL: 'ok',
    CHAVE_APP: 'ok',
  });
  const comRepositorio = (evento) => ({
    ...evento,
    payload: { ...evento.payload, repository: { full_name: REPOSITORIO, default_branch: CONFIG.branches.base } },
  });
  const comentarioNoPR = (texto, user = TITULAR) => comRepositorio(eventoComentario(texto, { user, numero: 9, pr: true }));

  it('ajustar: lê o PR cru (GET pulls/9), confere que é da esteira e roda com a branch e a issue dele', async () => {
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNoPR('@Claude troca o texto do botão'),
      env: contrato('ajustar'),
      rotas: {
        [`GET ${API}/pulls/9`]: prCru(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        [`GET ${API}/rules/branches/trunk`]: REGRAS_OK,
        [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro de concluídas' },
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas.map((c) => `${c.metodo} ${c.caminho}`), [
      `GET ${API}/pulls/9`, `GET ${API}/issues/comments/${ID_COMENTARIO}`, `GET ${API}/issues/7`,
      `GET ${API}/rules/branches/trunk`,
    ]);
    assert.deepEqual(
      {
        rodar: r.saidas.rodar, acao: r.saidas.acao, onde: r.saidas.onde, pr: r.saidas.pr, branch: r.saidas.branch,
        issue: r.saidas.issue, sha: r.saidas.sha,
      },
      { rodar: 'true', acao: 'ajustar', onde: 'pr', pr: '9', branch: 'esteira/7-filtro', issue: '7', sha: 'a'.repeat(40) },
    );
    assert.match(r.saidas.linha, / #7 Filtro de concluídas$/);
  });

  it('ajustar: PR que não é da esteira (aberto por uma pessoa) fica verde, com o motivo, sem contrato nem base', async () => {
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNoPR('@claude troca'),
      rotas: {
        [`GET ${API}/pulls/9`]: prCru({ user: { ...TITULAR } }),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas.map((c) => c.caminho), [`${API}/pulls/9`, `${API}/issues/comments/${ID_COMENTARIO}`]);
    assert.equal(r.saidas.rodar, 'false');
    assert.equal(r.saidas.motivo, 'PR não foi aberto pela esteira');
    assert.equal(r.saidas.branch, '');
    assert.deepEqual(r.avisos, ['::notice::ajustar: não roda (ignorar: PR não foi aberto pela esteira)']);
  });

  it('ajustar: comentário editado ou apagado depois do evento fica verde, com o motivo, sem contrato nem base', async () => {
    const casos = [
      [comentarioDaApi({ updated_at: '2026-12-18T10:03:00Z' }), 'o comentário do pedido foi editado; comente de novo'],
      [undefined, 'o comentário do pedido foi apagado'],
    ];
    for (const [agora, motivo] of casos) {
      const rotas = { [`GET ${API}/pulls/9`]: prCru() };
      if (agora) rotas[`GET ${API}/issues/comments/${ID_COMENTARIO}`] = agora;
      const r = await rodarDecidir({ modo: 'ajustar', evento: comentarioNoPR('@claude troca'), rotas });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.chamadas.map((c) => c.caminho), [`${API}/pulls/9`, `${API}/issues/comments/${ID_COMENTARIO}`]);
      assert.deepEqual({ rodar: r.saidas.rodar, motivo: r.saidas.motivo, sha: r.saidas.sha, onde: r.saidas.onde },
        { rodar: 'false', motivo, sha: '', onde: '' });
    }
  });

  it('ajustar: erro da API ao reler o comentário (não 404) deixa o run vermelho, sem saída', async () => {
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNoPR('@claude troca'),
      env: contrato('ajustar'),
      rotas: {
        [`GET ${API}/pulls/9`]: prCru(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: () => ({ status: 500, corpo: { message: 'erro' } }),
      },
    });
    assert.equal(r.status, 1);
    assert.equal(r.output, '');
  });

  it('ajustar: sem o gatilho da regra, ou comentário numa linha do código, para no filtro, sem API', async () => {
    const revisao = comentarioNoPR('@claude troca');
    for (const [evento, motivo] of [
      [comentarioNoPR('fulano@claude.invalid'), 'sem @claude'],
      [comentarioNoPR('> @claude troca\n\nvaleu'), 'sem @claude'],
      [{ ...revisao, nome: 'pull_request_review_comment' }, 'evento não tratado: pull_request_review_comment'],
    ]) {
      const r = await rodarDecidir({ modo: 'ajustar', evento });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.chamadas, [], motivo);
      assert.equal(r.saidas.motivo, motivo);
    }
  });

  const comentarioNaIssue = (texto, user = TITULAR) => comRepositorio(eventoComentario(texto, { user, numero: 7 }));
  const prsAbertos = (pagina) => `GET ${API}/pulls?state=open&per_page=100&page=${pagina}`;

  it('ajustar pela issue: lê a issue, o comentário e os PRs abertos, e roda no PR da esteira da issue', async () => {
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNaIssue('@claude troca o texto do botão'),
      env: contrato('ajustar'),
      rotas: {
        [`GET ${API}/issues/7`]: issueCrua(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        [prsAbertos(1)]: [prCru({ number: 3, user: { ...TITULAR } }), prCru()],
        [`GET ${API}/rules/branches/trunk`]: REGRAS_OK,
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas.map((c) => `${c.metodo} ${c.caminho}`), [
      `GET ${API}/issues/7`, `GET ${API}/issues/comments/${ID_COMENTARIO}`, prsAbertos(1),
      `GET ${API}/rules/branches/trunk`,
    ]);
    assert.deepEqual(
      {
        rodar: r.saidas.rodar, acao: r.saidas.acao, onde: r.saidas.onde, pr: r.saidas.pr, branch: r.saidas.branch,
        issue: r.saidas.issue, sha: r.saidas.sha,
      },
      { rodar: 'true', acao: 'ajustar', onde: 'issue', pr: '9', branch: 'esteira/7-filtro', issue: '7', sha: 'a'.repeat(40) },
    );
    assert.match(r.saidas.linha, / #7 Filtro de concluídas$/);
  });

  it('ajustar pela issue: com mais de 100 PRs abertos, o da esteira na 2ª página também é achado', async () => {
    const pessoas = Array.from({ length: 100 }, (_, i) => prCru({ number: 100 + i, user: { ...TITULAR } }));
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNaIssue('@claude troca'),
      env: contrato('ajustar'),
      rotas: {
        [`GET ${API}/issues/7`]: issueCrua(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        [prsAbertos(1)]: pessoas,
        [prsAbertos(2)]: [prCru()],
        [`GET ${API}/rules/branches/trunk`]: REGRAS_OK,
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.rodar, 'true');
    assert.equal(r.saidas.pr, '9');
  });

  it('ajustar pela issue: o PR repetido entre duas páginas (um PR aberto no meio da leitura) conta uma vez', async () => {
    const pessoas = Array.from({ length: 99 }, (_, i) => prCru({ number: 100 + i, user: { ...TITULAR } }));
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNaIssue('@claude troca'),
      env: contrato('ajustar'),
      rotas: {
        [`GET ${API}/issues/7`]: issueCrua(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        [prsAbertos(1)]: [...pessoas, prCru()],
        [prsAbertos(2)]: [prCru()],
        [`GET ${API}/rules/branches/trunk`]: REGRAS_OK,
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual({ rodar: r.saidas.rodar, pr: r.saidas.pr, motivo: r.saidas.motivo }, { rodar: 'true', pr: '9', motivo: '' });
  });

  it('ajustar pela issue: issue que não existe mais (404, ou 410 da apagada) fica verde, com o motivo, sem listar os PRs', async () => {
    for (const status of [404, 410]) {
      const r = await rodarDecidir({
        modo: 'ajustar',
        evento: comentarioNaIssue('@claude troca'),
        rotas: {
          [`GET ${API}/issues/7`]: () => ({ status, corpo: { message: 'x' } }),
          [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.chamadas.map((c) => c.caminho), [`${API}/issues/7`, `${API}/issues/comments/${ID_COMENTARIO}`], String(status));
      assert.deepEqual({ rodar: r.saidas.rodar, motivo: r.saidas.motivo, issue: r.saidas.issue },
        { rodar: 'false', motivo: 'issue não encontrada', issue: '7' }, String(status));
      assert.deepEqual(r.avisos, ['::notice::ajustar: não roda (ignorar: issue não encontrada)'], String(status));
    }
  });

  it('ajustar pela issue: fechada ou fora de esteira:pr-aberto fica verde, com o motivo, sem listar os PRs', async () => {
    const casos = [
      [issueCrua({ state: 'closed' }), 'issue fechada'],
      [issueCrua({ labels: [{ name: 'esteira:proposta' }] }), 'a issue não está em esteira:pr-aberto'],
    ];
    for (const [issue, motivo] of casos) {
      const r = await rodarDecidir({
        modo: 'ajustar',
        evento: comentarioNaIssue('@claude troca'),
        rotas: { [`GET ${API}/issues/7`]: issue, [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi() },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(r.chamadas.map((c) => c.caminho), [`${API}/issues/7`, `${API}/issues/comments/${ID_COMENTARIO}`]);
      assert.deepEqual({ rodar: r.saidas.rodar, motivo: r.saidas.motivo, onde: r.saidas.onde, sha: r.saidas.sha },
        { rodar: 'false', motivo, onde: '', sha: '' }, motivo);
      assert.deepEqual(r.avisos, [`::notice::ajustar: não roda (ignorar: ${motivo})`]);
    }
  });

  it('ajustar pela issue: nenhum PR da esteira, ou dois, fica verde, com o motivo, sem contrato nem base', async () => {
    const segundo = prCru({ number: 10, head: { ...prCru().head, ref: 'esteira/7-outro' } });
    const casos = [
      [[], 'nenhum PR da esteira aberto para a issue #7'],
      [[prCru(), segundo], 'mais de um PR da esteira aberto para a issue #7 (#9, #10): feche os que sobram'],
    ];
    for (const [prs, motivo] of casos) {
      const r = await rodarDecidir({
        modo: 'ajustar',
        evento: comentarioNaIssue('@claude troca'),
        rotas: {
          [`GET ${API}/issues/7`]: issueCrua(),
          [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
          [prsAbertos(1)]: prs,
        },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.chamadas.length, 3, motivo);
      assert.deepEqual({ rodar: r.saidas.rodar, motivo: r.saidas.motivo, pr: r.saidas.pr, issue: r.saidas.issue },
        { rodar: 'false', motivo, pr: '', issue: '7' }, motivo);
    }
  });

  it('ajustar pela issue: erro da API ao ler a issue ou os PRs deixa o run vermelho, sem saída', async () => {
    const erro = () => ({ status: 500, corpo: { message: 'erro' } });
    for (const quebrada of [`GET ${API}/issues/7`, prsAbertos(1)]) {
      const rotas = {
        [`GET ${API}/issues/7`]: issueCrua(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        [prsAbertos(1)]: [prCru()],
        [quebrada]: erro,
      };
      const r = await rodarDecidir({ modo: 'ajustar', evento: comentarioNaIssue('@claude troca'), env: contrato('ajustar'), rotas });
      assert.equal(r.status, 1, quebrada);
      assert.equal(r.output, '', quebrada);
    }
  });

  const ciQueFalhou = () => comRepositorio({
    nome: 'workflow_run',
    payload: {
      action: 'completed',
      workflow_run: {
        conclusion: 'failure',
        event: 'push',
        head_branch: 'esteira/7-filtro',
        head_sha: 'b'.repeat(40),
        id: 4242,
        name: CONFIG.ci.workflow,
        head_repository: { full_name: REPOSITORIO },
        head_commit: { message: 'feat: filtro' },
        actor: { ...TITULAR },
      },
    },
  });
  const PRS_DA_BRANCH = `GET ${API}/pulls?state=open&head=${encodeURIComponent('pessoa-a:esteira/7-filtro')}`;

  it('corrigir-ci: com o PR de uma pessoa primeiro na lista, escolhe o PR da esteira (antes era o primeiro)', async () => {
    const r = await rodarDecidir({
      modo: 'corrigir-ci',
      evento: ciQueFalhou(),
      env: contrato('corrigir-ci'),
      rotas: {
        [PRS_DA_BRANCH]: [prCru({ number: 20, user: { ...TITULAR } }), prCru()],
        [`GET ${API}/git/matching-refs/heads/esteira/7-filtro`]: [{ ref: 'refs/heads/esteira/7-filtro', object: { sha: 'b'.repeat(40) } }],
        [`GET ${API}/issues/9/comments?per_page=100&page=1`]: [],
        [`GET ${API}/rules/branches/trunk`]: REGRAS_OK,
        [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro de concluídas' },
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.rodar, 'true');
    assert.equal(r.saidas.acao, 'corrigir');
    assert.equal(r.saidas.pr, '9');
    assert.equal(r.saidas.issue, '7');
    // O job claude baixa o commit em que a CI falhou (igual ao topo da branch), e o preparo lê o log deste run.
    assert.equal(r.saidas.sha, 'b'.repeat(40));
    assert.equal(r.saidas.run_id, '4242');
    assert.ok(!r.chamadas.some((c) => c.caminho.includes('/issues/20/')), 'leu o PR da pessoa');
  });

  it('corrigir-ci: a CI do evento não é a do config → vermelho, com o motivo, antes de qualquer chamada à API', async () => {
    for (const nome of ['Outra CI', undefined]) {
      const evento = ciQueFalhou();
      evento.payload.workflow_run.name = nome;
      const r = await rodarDecidir({ modo: 'corrigir-ci', evento, env: contrato('corrigir-ci') });
      assert.equal(r.status, 1, String(nome));
      assert.deepEqual(r.erros, [`::error::chamador e config divergem: o chamador ouve a CI ${nome ? `"${nome}"` : '""'}, `
        + 'mas o ci.workflow do config é Checagem']);
      assert.deepEqual(r.chamadas, []);
      assert.equal(r.output, '');
    }
  });

  it('corrigir-ci: só avisar de novo (a CI falhou depois da correção) sai sem sha e sem run', async () => {
    const evento = ciQueFalhou();
    evento.payload.workflow_run.head_commit = { message: 'fix: teste\n\nEsteira-Correcao: ci' };
    const r = await rodarDecidir({
      modo: 'corrigir-ci',
      evento,
      env: contrato('corrigir-ci'),
      rotas: {
        [PRS_DA_BRANCH]: [prCru()],
        [`GET ${API}/git/matching-refs/heads/esteira/7-filtro`]: [{ ref: 'refs/heads/esteira/7-filtro', object: { sha: 'b'.repeat(40) } }],
        [`GET ${API}/issues/9/comments?per_page=100&page=1`]: [],
        [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro de concluídas' },
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.rodar, 'false');
    assert.equal(r.saidas.acao, 'avisar_de_novo');
    assert.equal(r.saidas.sha, '');
    assert.equal(r.saidas.run_id, '');
    assert.equal(r.saidas.pr, '9');
  });

  it('corrigir-ci: o push da App de envio do config (<slug>[bot]) roda; o de outra App, não', async () => {
    const rotas = {
      [PRS_DA_BRANCH]: [prCru()],
      [`GET ${API}/git/matching-refs/heads/esteira/7-filtro`]: [{ ref: 'refs/heads/esteira/7-filtro', object: { sha: 'b'.repeat(40) } }],
      [`GET ${API}/issues/9/comments?per_page=100&page=1`]: [],
      [`GET ${API}/rules/branches/trunk`]: REGRAS_OK,
      [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro de concluídas' },
    };
    const pelo = (login) => {
      const evento = ciQueFalhou();
      evento.payload.workflow_run.actor = { login, type: 'Bot' };
      return evento;
    };
    const daApp = await rodarDecidir({ modo: 'corrigir-ci', evento: pelo('app-exemplo[bot]'), env: contrato('corrigir-ci'), rotas });
    assert.equal(daApp.status, 0, daApp.stderr);
    assert.equal(daApp.saidas.rodar, 'true');
    assert.equal(daApp.saidas.acao, 'corrigir');
    const deOutra = await rodarDecidir({ modo: 'corrigir-ci', evento: pelo('outra-app[bot]'), env: contrato('corrigir-ci'), rotas });
    assert.equal(deOutra.status, 0, deOutra.stderr);
    assert.equal(deOutra.saidas.rodar, 'false');
    assert.equal(deOutra.saidas.motivo, 'push de pessoa não autorizada: outra-app[bot] não é o bot da App de envio '
      + '(app.slug do .esteira/config.json)');
  });

  it('corrigir-ci: dois PRs da esteira na branch fica verde, com o motivo, sem ler a branch nem os comentários', async () => {
    const r = await rodarDecidir({
      modo: 'corrigir-ci',
      evento: ciQueFalhou(),
      rotas: { [PRS_DA_BRANCH]: [prCru(), prCru({ number: 11 })] },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas.map((c) => `${c.metodo} ${c.caminho}`), [PRS_DA_BRANCH]);
    assert.equal(r.saidas.rodar, 'false');
    assert.equal(r.saidas.motivo, 'mais de um PR da esteira aberto para a branch (#9, #11): feche os que sobram');
  });

  it('freio ligado, nos 4 modos: verde, só rodar/acao/motivo, a anotação e nenhuma chamada, mesmo com o config ausente ou quebrado', async () => {
    for (const modo of MODOS) {
      for (const [config, freio] of [[JSON.stringify(CONFIG), 'true'], [false, ' TRUE '], ['{quebrado', 'True']]) {
        const r = await rodarDecidir({ modo, config, env: { ESTEIRA_DESLIGADA: freio } });
        const caso = `${modo} ${JSON.stringify(freio)}`;
        assert.equal(r.status, 0, `${caso}: ${r.stderr}`);
        assert.deepEqual(r.saidas, { rodar: 'false', acao: 'ignorar', motivo: MOTIVO_FREIO }, caso);
        assert.deepEqual(r.avisos, [`::notice::${modo}: não roda (ignorar: ${MOTIVO_FREIO})`], caso);
        assert.deepEqual(r.chamadas, [], caso);
        assert.equal(r.resumo, '', caso);
      }
    }
  });

  it('freio com "false" (ou outro valor): o portão segue o caminho de sempre', async () => {
    for (const freio of ['false', '1', '']) {
      const r = await rodarDecidir({ evento: eventoComentario('oi', { user: ESTRANHO }), env: { ESTEIRA_DESLIGADA: freio } });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.saidas.motivo, foraDoConfig('alguem-de-fora', 'responder'), freio);
      assert.equal(r.saidas.canal, 'nenhum', freio);
    }
  });

  // Uma triagem pelo Run workflow que passa pela pessoa e pelo estado e para no contrato.
  const triagemManual = (repository) => ({ ...eventoDispatch(7), payload: { ...eventoDispatch(7).payload, repository } });
  const ROTAS_DA_ISSUE = {
    [`GET ${API}/issues/7`]: { number: 7, state: 'open', labels: [], title: 'Ideia' },
    [`GET ${API}/issues/7/comments?per_page=100&page=1`]: [],
  };

  it('contrato, caso A: Run workflow de outra branch fica vermelho com onde rodou e qual branch usar (antes mandava atualizar)', async () => {
    const r = await rodarDecidir({
      evento: triagemManual({ full_name: REPOSITORIO, default_branch: 'trunk' }),
      env: { ...contrato('triagem'), WORKFLOW_REF: `${REPOSITORIO}/.github/workflows/esteira-triagem.yml@refs/heads/teste` },
      rotas: ROTAS_DA_ISSUE,
      git: {},
    });
    assert.equal(r.status, 1);
    assert.deepEqual(r.erros, [
      '::error::o chamador rodou de refs/heads/teste; a esteira só roda pelo chamador da branch padrão (trunk). No Run workflow, use a branch trunk',
    ]);
    assert.ok(!r.stderr.includes('copie de novo'));
    assert.equal(r.output, '');
  });

  it('contrato, caso D: evento sem a branch padrão fica vermelho (antes rodava sem conferir)', async () => {
    const r = await rodarDecidir({ evento: triagemManual({ full_name: REPOSITORIO }), env: contrato('triagem'), rotas: ROTAS_DA_ISSUE, git: {} });
    assert.equal(r.status, 1);
    assert.deepEqual(r.erros, ['::error::o evento não trouxe a branch padrão do repositório']);
    assert.equal(r.output, '');
  });

  const triagemCerta = (extra = {}) => ({
    evento: triagemManual({ full_name: REPOSITORIO, default_branch: CONFIG.branches.base }),
    env: contrato('triagem'),
    rotas: ROTAS_DA_ISSUE,
    ...extra,
  });

  it('alvo, caso C: tudo certo num repositório limpo dá RODAR, com o sha igual ao HEAD conferido e nada no resumo', async () => {
    const r = await rodarDecidir(triagemCerta({
      git: { arquivos: { 'CLAUDE.md': '# Regras\n', '.claude/agents/revisor.md': '---\nname: revisor\ndescription: revisa\n---\ncorpo\n' } },
    }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.rodar, 'true');
    assert.match(r.head, /^[0-9a-f]{40}$/);
    assert.equal(r.saidas.sha, r.head);
    assert.equal(r.resumo, '');
  });

  it('alvo: um .claude/settings.json versionado fica vermelho, com o nome na anotação e a lista no resumo', async () => {
    const r = await rodarDecidir(triagemCerta({ git: { arquivos: { '.claude/settings.json': '{"hooks":{}}\n' } } }));
    assert.equal(r.status, 1);
    assert.equal(r.erros.length, 1);
    assert.ok(r.erros[0].startsWith(`::error::o repositório tem o que o Claude Code usaria antes de qualquer permissão: .claude/settings.json (${MOTIVOS.lido})`), r.erros[0]);
    assert.match(r.resumo, /^### Esteira · o repositório não passou na conferência$/m);
    assert.ok(r.resumo.includes(`- \`.claude/settings.json\`: ${MOTIVOS.lido}`), r.resumo);
    assert.equal(r.output, '');
  });

  it('contrato, credencial e alvo errados juntos saem numa anotação só, separados por " · "', async () => {
    const r = await rodarDecidir(triagemCerta({
      env: { ...contrato('triagem'), WORKFLOW_REF: `${REPOSITORIO}/.github/workflows/esteira-triagem.yml@refs/heads/teste`, CREDENCIAL: 'falta' },
      git: { arquivos: { '.mcp.json': '{}\n' } },
    }));
    assert.equal(r.status, 1);
    assert.equal(r.erros.length, 1);
    const partes = r.erros[0].replace('::error::', '').split(' · ');
    assert.equal(partes.length, 3, r.erros[0]);
    assert.ok(partes[0].startsWith('o chamador rodou de refs/heads/teste; '), partes[0]);
    assert.ok(partes[1].startsWith('falta o segredo CLAUDE_CODE_OAUTH_TOKEN'), partes[1]);
    assert.ok(partes[2].startsWith('o repositório tem o que o Claude Code usaria antes de qualquer permissão: .mcp.json'), partes[2]);
  });

  it('sem repositório no disco: vermelho com a frase, junto com os outros erros (falha fechada)', async () => {
    const r = await rodarDecidir(triagemCerta({ env: { ...contrato('triagem'), CREDENCIAL: 'falta' } }));
    assert.equal(r.status, 1);
    assert.equal(r.erros.length, 1);
    assert.ok(r.erros[0].includes(' · não consegui conferir o repositório (não consegui ler o commit baixado (HEAD))'), r.erros[0]);
    assert.equal(r.output, '');
  });

  it('reexecução por alguém de fora (sonda s2): verde, ignorar, sem nenhuma chamada (antes acordava o Claude)', async () => {
    const r = await rodarDecidir({
      evento: comRepositorio(eventoComentario('oi', { numero: 7 })),
      env: { ...contrato('triagem'), GITHUB_TRIGGERING_ACTOR: 'alguem-de-fora', GITHUB_RUN_ATTEMPT: '2' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas, []);
    assert.equal(r.saidas.rodar, 'false');
    assert.equal(r.saidas.motivo, MOTIVO_REEXECUCAO);
  });

  it('obra com a chave da App faltando: vermelho, depois do contrato e da credencial do Claude', async () => {
    const r = await rodarDecidir({
      modo: 'ajustar',
      evento: comentarioNoPR('@claude troca'),
      env: { ...contrato('ajustar'), CREDENCIAL: 'espaco', CHAVE_APP: undefined },
      rotas: {
        [`GET ${API}/pulls/9`]: prCru(),
        [`GET ${API}/issues/comments/${ID_COMENTARIO}`]: comentarioDaApi(),
        [`GET ${API}/issues/7`]: { number: 7, title: 'Filtro' },
      },
    });
    assert.equal(r.status, 1);
    assert.deepEqual(r.erros, [`::error::${erroDaCredencial('espaco')} · ${erroDaChaveDaApp(undefined)}`]);
    assert.equal(r.output, '');
  });

  it('12 erros: sai 1 com 10 ::error:: (9 erros e a frase final), o resumo traz todos e nenhuma saída é gravada', async () => {
    const extras = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`extra${i + 1}`, i]));
    const r = await rodarDecidir({ config: JSON.stringify({ ...CONFIG, ...extras }) });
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

  it('config da v1, ou sem o arquivo: 1 erro, que diz o que fazer, e nenhuma saída', async () => {
    const v1 = await rodarDecidir({ config: JSON.stringify({ versao: 1, pessoas: {}, branch_base: 'trunk', max_rodadas_perguntas: 2 }) });
    assert.equal(v1.status, 1);
    assert.deepEqual(v1.erros, [
      '::error::config inválida: versao: a versão 1 não é aceita; veja o exemplo da v2 em modelos/config.json do núcleo',
      '::error::config inválida (1 erro(s); veja o resumo da execução)',
    ]);
    assert.match(v1.resumo, /veja o exemplo da v2 em modelos\/config\.json/);
    assert.equal(v1.output, '');

    const sem = await rodarDecidir({ config: false });
    assert.equal(sem.status, 1);
    assert.deepEqual(sem.erros, [
      '::error::config inválida: falta o .esteira/config.json na branch padrão',
      '::error::config inválida (1 erro(s); veja o resumo da execução)',
    ]);
    assert.equal(sem.output, '');
  });

  it('erro que não é de config (uma pasta no lugar do arquivo) sobe como está: sem resumo e sem saída', async () => {
    const r = await rodarDecidir({ config: null });
    assert.equal(r.status, 1);
    assert.equal(r.erros.length, 1, r.erros.join('\n'));
    assert.match(r.erros[0], /^::error::EISDIR/);
    assert.equal(r.resumo, '');
    assert.equal(r.output, '');
  });
});

describe('ambiente dos testes de CLI (cli-decidir.mjs)', () => {
  it('nada do processo pai vaza para o filho: o runner do GitHub define variáveis que o Mac não tem', () => {
    const pai = {
      PATH: '/bin',
      GITHUB_TRIGGERING_ACTOR: 'alguem-de-fora',
      GITHUB_RUN_ATTEMPT: '2',
      ESTEIRA_DESLIGADA: 'true',
      CREDENCIAL: 'ok',
      CHAVE_APP: 'ok',
      GITHUB_TOKEN: 'x',
      NODE_OPTIONS: '--require ./x.cjs',
      // Fora da lista, pelos prefixos: um nome novo do runner, o git de um gancho, uma variável nova da esteira.
      GITHUB_QUALQUER_COISA: 'x',
      RUNNER_TEMP: '/tmp/x',
      RUNNER_DEBUG: '1',
      GIT_DIR: '/outro/.git',
      GIT_INDEX_FILE: '/outro/index',
      GIT_CONFIG_COUNT: '1',
      ESTEIRA_QUALQUER: 'x',
    };
    assert.deepEqual(montarAmbiente(pai, { CHAMADOR: '1', GITHUB_ACTOR: undefined }), { PATH: '/bin', CHAMADOR: '1' });
    // O que o teste pede entra, mesmo com um dos prefixos.
    assert.deepEqual(montarAmbiente(pai, { GIT_CONFIG_NOSYSTEM: '1' }), { PATH: '/bin', GIT_CONFIG_NOSYSTEM: '1' });
    assert.deepEqual(PREFIXOS_LIMPOS, ['GITHUB_', 'RUNNER_', 'GIT_', 'ESTEIRA_']);
  });

  it('toda variável que os scripts do portão leem está na lista LIMPAR ou num dos prefixos', () => {
    const lidas = new Set();
    // Também os módulos que o preparar-claude importa: eles leem pelo `env` que recebem por parâmetro.
    for (const arquivo of ['autorizar.mjs', 'alvo.mjs', 'preparar-claude.mjs', 'lib.mjs', 'config.mjs', 'contexto.mjs', 'montar-args.mjs']) {
      const texto = readFileSync(new URL(`../${arquivo}`, import.meta.url), 'utf8');
      for (const m of texto.matchAll(/\benv\??\.([A-Z][A-Z0-9_]*)\b/g)) lidas.add(m[1]);
      for (const m of texto.matchAll(/\benv\[\s*['"`]([A-Z][A-Z0-9_]*)['"`]\s*\]/g)) lidas.add(m[1]);
    }
    assert.ok(lidas.has('GITHUB_EVENT_NAME') && lidas.has('ESTEIRA_TOKEN'), 'a varredura não achou o que já se sabe');
    assert.deepEqual([...lidas].filter((nome) => !vaiLimpo(nome)), []);
    // A lista não depende só dos prefixos: os nomes que o portão já lê estão nela, um por um.
    assert.deepEqual([...lidas].filter((nome) => !LIMPAR.includes(nome)), []);
  });
});
