// Dados de teste compartilhados (não é arquivo de teste: não termina em .test.mjs).

export const CONFIG = Object.freeze({
  versao: 1,
  pessoas: {
    'diegors-prog': { pode: ['pedir', 'responder', 'aprovar'] },
    'so-responde': { pode: ['responder'] },
  },
  implementar_tamanhos: ['P', 'M'],
  max_rodadas_perguntas: 2,
  especialistas: ['ux', 'front-web', 'back-end', 'seguranca', 'arquiteto'],
  branch_base: 'main',
  comandos: {
    aprovar: ['aprovado', 'aprovada', 'aprovo', 'pode implementar'],
    tentar_de_novo: ['tentar de novo', 'tenta de novo'],
  },
});

export const DIEGO = { login: 'diegors-prog', type: 'User' };
export const ESTRANHO = { login: 'alguem-de-fora', type: 'User' };
export const BOT_ACTIONS = { login: 'github-actions[bot]', type: 'Bot' };

let proximoId = 1;

export function comentario(user, body, extra = {}) {
  proximoId += 1;
  return { id: proximoId, user, body, created_at: '2026-12-12T10:00:00Z', ...extra };
}

export function eventoComentario(body, { user = DIEGO, numero = 7, pr = false } = {}) {
  return {
    nome: 'issue_comment',
    payload: {
      action: 'created',
      issue: { number: numero, ...(pr ? { pull_request: { url: 'x' } } : {}) },
      comment: { body, user },
      sender: user,
    },
  };
}

export function eventoLabel(label, { sender = DIEGO, numero = 7 } = {}) {
  return {
    nome: 'issues',
    payload: { action: 'labeled', label: { name: label }, issue: { number: numero }, sender },
  };
}

export function eventoDispatch(issue, sender = DIEGO) {
  return { nome: 'workflow_dispatch', payload: { inputs: { issue: String(issue) }, sender } };
}

export const ISSUE_ABERTA = Object.freeze({ numero: 7, estado: 'open', ehPR: false });

export function saidaTriagemProposta(extra = {}) {
  return {
    acao: 'propor',
    tamanho: 'M',
    tipo: 'feature',
    titulo_curto: 'Filtro de concluídas',
    resumo: 'Botão para esconder tarefas concluídas.',
    proposta: {
      objetivo: 'Ver só o que falta.',
      o_que_muda: 'Um botão na lista.',
      como: 'Estado no front.',
      arquitetura_padroes: [{ padrao: 'Strategy', onde: 'src/tarefas.js', porque: 'troca de filtro' }],
      fora_do_escopo: 'Persistir o filtro.',
      riscos: 'Baixo.',
      como_testar: 'Clicar no botão.',
      criterios_aceite: ['Botão esconde concluídas'],
    },
    pareceres: [{ especialista: 'ux', veredito: 'ok', resumo: 'Simples.' }],
    mensagem_telegram: 'Proposta: botão para esconder concluídas.',
    ...extra,
  };
}

export function saidaImplementacao(extra = {}) {
  return {
    status: 'pronto',
    titulo_pr: 'feat: filtro de concluídas',
    resumo: 'Adiciona o filtro.',
    como: 'Função pura + botão.',
    arquitetura_padroes: [{ padrao: 'Strategy', onde: 'src/tarefas.js', porque: 'filtros trocáveis' }],
    arquivos: [{ caminho: 'src/tarefas.js', mudanca: 'nova função filtrar' }],
    testes: { comando: 'npm test', passou: true, detalhes: '12 testes ok' },
    como_testar: 'Abra o app e clique em "Esconder concluídas".',
    riscos: 'Baixo.',
    mensagem_telegram: 'PR com o filtro de concluídas.',
    ...extra,
  };
}
