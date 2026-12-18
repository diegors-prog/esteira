// Dados de teste compartilhados (não é arquivo de teste: não termina em .test.mjs).
// Nomes neutros: a base não é a de sempre e as pessoas e o repositório não são os da demo, para provar que nada vem
// fixo do código.

/** Congela em profundidade: quem recebe o config (a validação, os scripts) nunca pode mexer nele. */
function congelar(valor) {
  if (valor !== null && typeof valor === 'object') {
    for (const filho of Object.values(valor)) congelar(filho);
    Object.freeze(valor);
  }
  return valor;
}

/** O repositório alvo dos testes, como no GITHUB_REPOSITORY. */
export const REPOSITORIO = 'pessoa-a/app-exemplo';

/**
 * Config v2 já na forma normalizada: validarConfig devolve o mesmo objeto, na mesma ordem. Com a credencial
 * "assinatura", só o titular entra em pessoas.
 */
export const CONFIG = congelar({
  versao: 2,
  pessoas: { 'pessoa-a': { pode: ['pedir', 'responder', 'aprovar'] } },
  auth: { credencial: 'assinatura', titular: 'pessoa-a' },
  app: { id: 1, slug: 'app-exemplo' },
  branches: { base: 'trunk' },
  stack: { node: '22' },
  verificacao: { teste: 'make check', comandos: ['make check'] },
  caminhos: { editaveis: ['lib/**', 'README.md'], protegidos: ['package.json'] },
  ci: { workflow: 'Checagem', checks: ['unidade', 'lint', 'esteira-pin'] },
  modelos: { triagem: 'sonnet', obra: 'opus' },
  rodadas_perguntas: 2,
  implementar_tamanhos: ['P', 'M'],
  especialistas: ['ux', 'front-web', 'back-end', 'seguranca', 'arquiteto'],
  comandos: {
    aprovar: ['aprovado', 'aprovada', 'aprovo', 'pode implementar'],
    tentar_de_novo: ['tentar de novo', 'tenta de novo'],
  },
  aviso: { canal: 'nenhum', origens: { chat: 'pelo chat' } },
});

/**
 * O mesmo config com uma pessoa que só responde. Na assinatura há uma pessoa só, então ela é também a titular; as
 * chaves ficam na ordem normalizada (o spread mantém a posição de pessoas e auth).
 */
export const CONFIG_SO_RESPONDE = congelar({
  ...structuredClone(CONFIG),
  pessoas: { 'pessoa-b': { pode: ['responder'] } },
  auth: { credencial: 'assinatura', titular: 'pessoa-b' },
});

/** A titular do CONFIG, com todas as permissões. */
export const TITULAR = { login: 'pessoa-a', type: 'User' };
/** A pessoa do CONFIG_SO_RESPONDE; para o CONFIG, é alguém de fora. */
export const PESSOA_B = { login: 'pessoa-b', type: 'User' };
export const ESTRANHO = { login: 'alguem-de-fora', type: 'User' };
export const BOT_ACTIONS = { login: 'github-actions[bot]', type: 'Bot' };

let proximoId = 1;

export function comentario(user, body, extra = {}) {
  proximoId += 1;
  return { id: proximoId, user, body, created_at: '2026-12-12T10:00:00Z', ...extra };
}

/** O comentário dos eventos de teste: número e data (created_at = updated_at: não editado). */
export const ID_COMENTARIO = 4401;
export const CRIADO_EM = '2026-12-18T10:00:00Z';

export function eventoComentario(body, { user = TITULAR, numero = 7, pr = false, id = ID_COMENTARIO } = {}) {
  return {
    nome: 'issue_comment',
    payload: {
      action: 'created',
      issue: { number: numero, ...(pr ? { pull_request: { url: 'x' } } : {}) },
      comment: { id, body, user, created_at: CRIADO_EM, updated_at: CRIADO_EM },
      sender: user,
    },
  };
}

/** O comentário do evento como a API o devolve agora (GET issues/comments/N), sem edição. */
export function comentarioDaApi(extra = {}) {
  return { id: ID_COMENTARIO, body: '@claude troca', user: TITULAR, created_at: CRIADO_EM, updated_at: CRIADO_EM, ...extra };
}

export function eventoLabel(label, { sender = TITULAR, numero = 7 } = {}) {
  return {
    nome: 'issues',
    payload: { action: 'labeled', label: { name: label }, issue: { number: numero }, sender },
  };
}

export function eventoDispatch(issue, sender = TITULAR) {
  return { nome: 'workflow_dispatch', payload: { inputs: { issue: String(issue) }, sender } };
}

export const ISSUE_ABERTA = Object.freeze({ numero: 7, estado: 'open', ehPR: false });

/**
 * Um PR da esteira como a API devolve (GET pulls/{n} ou um item de GET pulls): o #9 da issue #7, aberto pelo
 * github-actions[bot] na branch esteira/7-filtro, para a base do CONFIG, com o marcador e o "Closes #7" que o abrir-pr
 * escreve. extra troca campos inteiros (head, base, user...).
 */
export function prCru(extra = {}) {
  return {
    number: 9,
    state: 'open',
    title: 'feat: filtro de concluídas (#7)',
    user: { ...BOT_ACTIONS },
    body: '<!-- esteira:bot tipo=pr -->\n## O que mudou\nFiltro.\n\nCloses #7\n',
    head: { ref: 'esteira/7-filtro', sha: 'a'.repeat(40), repo: { full_name: REPOSITORIO } },
    base: { ref: CONFIG.branches.base, repo: { full_name: REPOSITORIO } },
    html_url: `https://github.com/${REPOSITORIO}/pull/9`,
    ...extra,
  };
}

/**
 * A issue #7 como a API devolve (GET issues/7): aberta, em esteira:pr-aberto, com o PR #9 da esteira (prCru). extra
 * troca campos inteiros (state, labels...).
 */
export function issueCrua(extra = {}) {
  return {
    number: 7,
    state: 'open',
    title: 'Filtro de concluídas',
    labels: [{ name: 'tamanho:M' }, { name: 'esteira:pr-aberto' }],
    html_url: `https://github.com/${REPOSITORIO}/issues/7`,
    ...extra,
  };
}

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
      arquitetura_padroes: [{ padrao: 'Strategy', onde: 'lib/tarefas.js', porque: 'troca de filtro' }],
      fora_do_escopo: 'Persistir o filtro.',
      riscos: 'Baixo.',
      como_testar: 'Clicar no botão.',
      criterios_aceite: ['Botão esconde concluídas'],
    },
    pareceres: [{ especialista: 'ux', veredito: 'ok', resumo: 'Simples.' }],
    mensagem_aviso: 'Proposta: botão para esconder concluídas.',
    ...extra,
  };
}

/** Saída do ajuste (AJUSTE_SCHEMA): a troca feita, com os testes rodados e verdes. */
export function saidaAjuste(extra = {}) {
  return {
    status: 'ajustei',
    resumo: 'Troquei o texto do botão para "Esconder concluídas".',
    arquivos: ['public/app.js'],
    testes: { rodou: true, passou: true, comando: 'npm test', detalhes: '' },
    mensagem_aviso: 'Texto do botão trocado.',
    ...extra,
  };
}

export function saidaImplementacao(extra = {}) {
  return {
    status: 'pronto',
    titulo_pr: 'feat: filtro de concluídas',
    resumo: 'Adiciona o filtro.',
    como: 'Função pura + botão.',
    arquitetura_padroes: [{ padrao: 'Strategy', onde: 'lib/tarefas.js', porque: 'filtros trocáveis' }],
    arquivos: [{ caminho: 'lib/tarefas.js', mudanca: 'nova função filtrar' }],
    testes: { comando: 'make check', passou: true, detalhes: '12 testes ok' },
    como_testar: 'Abra o app e clique em "Esconder concluídas".',
    riscos: 'Baixo.',
    mensagem_aviso: 'PR com o filtro de concluídas.',
    ...extra,
  };
}
