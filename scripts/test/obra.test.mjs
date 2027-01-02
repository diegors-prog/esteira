import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  abertasDaIssue,
  dependenciasAbertas,
  estadoDaDependencia,
  estadosDasDependencias,
  extrairDependencias,
} from '../dependencias.mjs';
import { arquivoDoChamador } from '../autorizar.mjs';
import { labelsParaTirar, limparEstado, prontasParaDesbloquear } from '../desbloquear.mjs';
import {
  MOTIVO_SEM_COMECEI, escolherBranch, mensagemTamanhoNaoPermitido, nomeBranch, planejarObra,
} from '../preparar-obra.mjs';
import { aplicarBlocoProposta } from '../mensagens.mjs';
import { ESTADOS, ehBranchDaEsteira, hashProposta, marcadorBot } from '../lib.mjs';
import { rodarScript } from './cli-decidir.mjs';
import {
  BOT_ACTIONS, CONFIG, CONFIG_SO_RESPONDE, PESSOA_B, REPOSITORIO, TITULAR, comentario, saidaTriagemProposta,
} from './fixtures.mjs';

const SCRIPT_OBRA = fileURLToPath(new URL('../preparar-obra.mjs', import.meta.url));
const SCRIPT_DESBLOQUEAR = fileURLToPath(new URL('../desbloquear.mjs', import.meta.url));
const API = `/repos/${REPOSITORIO}`;

const corpoCom = (extra = {}) => aplicarBlocoProposta('Pedido original. Depende de: #99 (isto é do pedido, não vale)', saidaTriagemProposta(extra));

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
    const corpo = aplicarBlocoProposta('Pedido', saida);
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
  it('tamanho fora da config: a recusa diz o que fazer (pedir uma proposta menor ou mudar a config, e aprovar de novo)', () => {
    // O config do modelo implementa só P: uma proposta M ganha os dois caminhos.
    const soP = planejar({ config: { ...CONFIG, implementar_tamanhos: ['P'] }, corpo: corpoCom(), labels: ['tamanho:M'] });
    assert.equal(soP.mensagem, 'Esta proposta é M, e a config da esteira só implementa sozinha P. Para seguir, comente '
      + 'na issue pedindo ao PO uma proposta menor e responda "aprovado" à nova, ou ponha "M" em implementar_tamanhos '
      + 'na config (num PR seu) e responda "aprovado" de novo.');
    // Só M: não há proposta menor que a config implemente, então o único caminho é mudar a config.
    const soM = planejar({ config: { ...CONFIG, implementar_tamanhos: ['M'] }, corpo: corpoCom(), labels: ['tamanho:P'] });
    assert.equal(soM.acao, 'tamanho_nao_permitido');
    assert.equal(soM.mensagem, 'Esta proposta é P, e a config da esteira só implementa sozinha M. Para seguir, ponha '
      + '"P" em implementar_tamanhos na config (num PR seu) e responda "aprovado" de novo.');
    assert.ok(!soM.mensagem.includes('menor'));
    // A mensagem é a da função exportada.
    assert.equal(soP.mensagem, mensagemTamanhoNaoPermitido('M', ['P']));
    // O G tem fluxo próprio (o comentário "grande"): nunca chega à recusa por tamanho.
    const g = planejar({ config: { ...CONFIG, implementar_tamanhos: ['P'] }, corpo: corpoCom(), labels: ['tamanho:G'] });
    assert.equal(g.acao, 'grande');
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

describe('preparar-obra pelo CLI (GitHub falso): estado_mudou e o motivo', () => {
  const corpo = corpoCom();
  const hash = hashProposta(corpo);
  /** As respostas de uma issue 12 aprovada, de tamanho M; cada chamada de escrita pode ser trocada por uma falha. */
  function rotas({ labels = ['esteira:proposta', 'tamanho:M'], porLabel = [], comentar = { id: 99 } } = {}) {
    return {
      [`GET ${API}/issues/12`]: { number: 12, title: 'Filtro de concluídas', body: corpo, html_url: 'https://issue/12',
        labels: labels.map((name) => ({ name })) },
      [`GET ${API}/issues/12/comments?per_page=100&page=1`]: [comentario(BOT_ACTIONS, `${marcadorBot('proposta', { hash })}\nPronta.`)],
      [`GET ${API}/git/matching-refs/heads/esteira/12-filtro-de-concluidas`]: [],
      [`POST ${API}/issues/12/labels`]: porLabel,
      [`DELETE ${API}/issues/12/labels/esteira%3Aproposta`]: {},
      [`POST ${API}/issues/12/comments`]: comentar,
    };
  }
  const falha = () => ({ status: 500, corpo: { message: 'erro do servidor' } });
  const rodar = (rotasDoTeste) => rodarScript({
    script: SCRIPT_OBRA, args: ['12'], config: false, env: { ESTEIRA_CONFIG: JSON.stringify(CONFIG) }, rotas: rotasDoTeste,
  });

  it('implementa: estado_mudou=true gravado antes da troca do label, o "comecei" e seguir=true', async () => {
    const r = await rodar(rotas());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.estado_mudou, 'true');
    assert.equal(r.saidas.seguir, 'true');
    assert.equal(r.saidas.branch, 'esteira/12-filtro-de-concluidas');
    assert.equal(r.saidas.hash, hash);
    assert.equal(r.saidas.motivo, undefined);
    assert.ok(r.output.indexOf('estado_mudou<<') < r.output.indexOf('acao<<'), 'estado_mudou sai antes das outras');
    assert.deepEqual(r.chamadas.filter((c) => c.metodo !== 'GET').map((c) => `${c.metodo} ${c.caminho}`), [
      `POST ${API}/issues/12/labels`, `DELETE ${API}/issues/12/labels/esteira%3Aproposta`, `POST ${API}/issues/12/comments`]);
  });

  it('o "comecei" falha depois da troca: sai 1, com estado_mudou e o motivo, e sem seguir', async () => {
    const r = await rodar(rotas({ comentar: falha }));
    assert.equal(r.status, 1);
    assert.equal(r.saidas.estado_mudou, 'true');
    assert.equal(r.saidas.motivo, MOTIVO_SEM_COMECEI);
    assert.equal(r.saidas.seguir, undefined);
  });

  it('a troca do label falha: sai 1 com estado_mudou (o concluir pausa com a frase fixa) e sem comentar', async () => {
    const r = await rodar(rotas({ porLabel: falha }));
    assert.equal(r.status, 1);
    assert.equal(r.saidas.estado_mudou, 'true');
    assert.equal(r.saidas.motivo, undefined);
    assert.ok(!r.chamadas.some((c) => c.metodo === 'POST' && c.caminho.endsWith('/comments')));
  });

  it('sem tamanho: só o alerta, sem estado_mudou (o estado não muda)', async () => {
    const r = await rodar(rotas({ labels: ['esteira:proposta'] }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.acao, 'sem_tamanho');
    assert.equal(r.saidas.seguir, 'false');
    assert.equal(r.saidas.estado_mudou, undefined);
    assert.ok(!r.chamadas.some((c) => c.caminho.endsWith('/labels')));
  });
});

describe('desbloquear pelo CLI (GitHub falso): o freio e o nome do chamador', () => {
  const corpoBloqueado = aplicarBlocoProposta('Pedido', saidaTriagemProposta({ depende_de: [10] }));
  const rodar = (extra) => rodarScript({ script: SCRIPT_DESBLOQUEAR, args: ['10'], ...extra });

  it('com o freio ligado, sai 0 sem ler o config nem chamar o GitHub: nada tirado nem disparado', async () => {
    const r = await rodar({ config: false, env: { ESTEIRA_DESLIGADA: ' TRUE ' } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.chamadas, []);
    assert.ok(r.stdout.includes('#10 fechou; freio ligado (variável ESTEIRA_DESLIGADA): nada tirado nem disparado'), r.stdout);
  });

  it('a bloqueada que ficou livre dispara o chamador do implementar (o nome que o portão confere), na base do config', async () => {
    const r = await rodar({
      env: { ESTEIRA_DESLIGADA: 'false' },
      rotas: {
        [`GET ${API}/issues?state=open&labels=esteira%3Abloqueada&per_page=100&page=1`]: [{ number: 13, body: corpoBloqueado }],
        [`GET ${API}/issues/10`]: { number: 10, state: 'closed', state_reason: 'completed', closed_by: TITULAR },
        [`POST ${API}/actions/workflows/esteira-implementar.yml/dispatches`]: () => ({ status: 204 }),
      },
    });
    assert.equal(r.status, 0, r.stderr);
    const disparos = r.chamadas.filter((c) => c.metodo === 'POST');
    assert.deepEqual(disparos.map((c) => c.caminho), [`${API}/actions/workflows/${arquivoDoChamador('implementar')}/dispatches`]);
    assert.deepEqual(disparos[0].corpo, { ref: CONFIG.branches.base, inputs: { issue: '13' } });
  });
});

describe('limpeza do estado ao fechar', () => {
  const fechada = (labels, extra = {}) => ({ number: 10, state: 'closed', labels, ...extra });
  const objetos = (nomes) => nomes.map((name) => ({ name }));

  it('só o estado vivo sai: esteira:recusada, esteira:alerta, o tamanho e o tipo ficam', () => {
    const issue = fechada(objetos(['esteira:pr-aberto', 'esteira:recusada', 'esteira:alerta', 'tamanho:M', 'tipo:fix']));
    assert.deepEqual(labelsParaTirar(issue), ['esteira:pr-aberto']);
  });

  it('cada estado sai, menos esteira:recusada', () => {
    for (const estado of ESTADOS) {
      assert.deepEqual(labelsParaTirar(fechada(objetos([estado]))), estado === 'esteira:recusada' ? [] : [estado], estado);
    }
  });

  it('issue aberta, PR, sem labels, sem lista de labels, sem state ou nula: nada sai', () => {
    assert.deepEqual(labelsParaTirar(fechada(objetos(['esteira:pausada']), { state: 'open' })), []);
    assert.deepEqual(labelsParaTirar(fechada(objetos(['esteira:pr-aberto']), { pull_request: { url: 'x' } })), []);
    assert.deepEqual(labelsParaTirar(fechada([])), []);
    assert.deepEqual(labelsParaTirar(fechada(undefined)), []);
    assert.deepEqual(labelsParaTirar(fechada('esteira:pr-aberto')), []);
    assert.deepEqual(labelsParaTirar({ labels: objetos(['esteira:pausada']) }), []);
    assert.deepEqual(labelsParaTirar(null), []);
    assert.deepEqual(labelsParaTirar(undefined), []);
  });

  it('dois estados vivos ao mesmo tempo saem os dois, na ordem em que aparecem; o label vem como texto ou { name }', () => {
    const issue = fechada(['esteira:pausada', { name: 'tamanho:P' }, { name: 'esteira:pr-aberto' }]);
    assert.deepEqual(labelsParaTirar(issue), ['esteira:pausada', 'esteira:pr-aberto']);
  });

  it('limparEstado nunca lança: sem rede ou com uma resposta estranha da API, vira warning e o laço segue', async () => {
    const responde = (corpo) => ({ ok: true, status: 200, text: async () => JSON.stringify(corpo) });
    const semRede = async () => {
      throw new TypeError('fetch failed');
    };
    // Estranhas: os labels como texto, a issue sem state e o corpo vazio (o gh devolve null).
    const estranhas = [
      async () => responde({ state: 'closed', labels: 'esteira:pr-aberto' }),
      async () => responde({ labels: objetos(['esteira:pr-aberto']) }),
      async () => ({ ok: true, status: 200, text: async () => '' }),
    ];
    const soLeitura = async (url, init) => {
      if (init.method === 'GET') return responde(fechada(objetos(['esteira:pausada', 'esteira:pr-aberto'])));
      throw new TypeError('fetch failed');
    };
    const anterior = { repositorio: process.env.GITHUB_REPOSITORY, log: console.log };
    const linhas = [];
    process.env.GITHUB_REPOSITORY = REPOSITORIO;
    console.log = (...partes) => linhas.push(partes.join(' '));
    try {
      for (const fetch of [semRede, ...estranhas, soLeitura]) {
        assert.deepEqual(await limparEstado(10, { fetch, token: 'token-de-teste' }), []);
      }
    } finally {
      console.log = anterior.log;
      if (anterior.repositorio === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = anterior.repositorio;
    }
    const estranha = '::warning::a API devolveu a #10 sem o state closed ou sem a lista de labels: não tirei nada';
    assert.deepEqual(linhas, [
      '::warning::não consegui ler a #10 (fetch failed): não tirei o label de estado',
      estranha,
      estranha,
      estranha,
      '::warning::não consegui tirar esteira:pausada da #10 (fetch failed)',
      '::warning::não consegui tirar esteira:pr-aberto da #10 (fetch failed)',
      '#10 fechou; não consegui tirar o label de estado',
    ]);
  });

  describe('pela linha de comando (GitHub falso): a #10 fechou, e a #13 depende dela', () => {
    const corpoBloqueado = aplicarBlocoProposta('Pedido', saidaTriagemProposta({ depende_de: [10] }));
    const DISPARO = `${API}/actions/workflows/${arquivoDoChamador('implementar')}/dispatches`;
    const LISTA = `${API}/issues?state=open&labels=esteira%3Abloqueada&per_page=100&page=1`;
    const TIRA_PR_ABERTO = `${API}/issues/10/labels/esteira%3Apr-aberto`;
    const erro = (status) => ({ status, corpo: { message: `erro ${status}` } });

    /**
     * A #10 fechada pela titular, como concluída, com estes labels: libera a #13. leitura(vez) troca a resposta de um
     * GET da #10 (a 1ª vez é a da limpeza; a 2ª, a da dependência); undefined = a issue. porLabel troca a resposta do
     * DELETE de cada estado; disparo, a do workflow_dispatch; bloqueadas, a lista das issues esteira:bloqueada.
     */
    function rotas({
      labels = ['esteira:pr-aberto', 'tamanho:P', 'tipo:fix'], issue = {}, leitura = () => undefined, porLabel = {},
      disparo = { status: 204 }, bloqueadas = [{ number: 13, body: corpoBloqueado }],
    } = {}) {
      const dez = {
        number: 10, state: 'closed', state_reason: 'completed', closed_by: TITULAR, labels: objetos(labels), ...issue,
      };
      let vezes = 0;
      const respostas = {
        [`GET ${API}/issues/10`]: () => leitura((vezes += 1)) ?? { corpo: dez },
        [`GET ${LISTA}`]: bloqueadas,
        [`POST ${DISPARO}`]: () => disparo,
      };
      for (const nome of ESTADOS) {
        respostas[`DELETE ${API}/issues/10/labels/${encodeURIComponent(nome)}`] = () => porLabel[nome] ?? { corpo: [] };
      }
      return respostas;
    }
    const rodar = (opcoes, extra = {}) => rodarScript({
      script: SCRIPT_DESBLOQUEAR, args: ['10'], env: { ESTEIRA_DESLIGADA: 'false' }, rotas: rotas(opcoes), ...extra,
    });
    const apagados = (r) => r.chamadas.filter((c) => c.metodo === 'DELETE').map((c) => c.caminho);
    const disparados = (r) => r.chamadas.filter((c) => c.metodo === 'POST' && c.caminho === DISPARO).map((c) => c.corpo.inputs.issue);
    const alertas = (r) => r.stdout.split('\n').filter((l) => l.startsWith('::warning::'));
    const posicao = (r, metodo, caminho) => r.chamadas.findIndex((c) => c.metodo === metodo && c.caminho === caminho);

    it('tira só esteira:pr-aberto (o tamanho e o tipo ficam), sai 0 e depois desbloqueia a #13', async () => {
      const r = await rodar();
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), [TIRA_PR_ABERTO]);
      assert.ok(r.stdout.includes('#10 fechou; tirei esteira:pr-aberto'), r.stdout);
      assert.deepEqual(alertas(r), []);
      assert.deepEqual(disparados(r), ['13']);
      // Contra o GET da lista, e não contra o disparo: sem o await, a limpeza correria junto com o desbloqueio.
      assert.ok(posicao(r, 'DELETE', TIRA_PR_ABERTO) < posicao(r, 'GET', LISTA),
        'a limpeza termina antes de procurar as bloqueadas');
    });

    it('sem nenhuma issue bloqueada (o caso mais comum): o label sai do mesmo jeito, e nada é disparado', async () => {
      const r = await rodar({ bloqueadas: [] });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), [TIRA_PR_ABERTO]);
      assert.ok(r.stdout.includes('#10 fechou; tirei esteira:pr-aberto'), r.stdout);
      assert.ok(r.stdout.includes('#10 fechou; nenhuma issue bloqueada'), r.stdout);
      assert.deepEqual(alertas(r), []);
      assert.deepEqual(disparados(r), []);
    });

    it('quem fechou e como não importam: como not planned, por alguém fora do config ou por um bot, o label sai', async () => {
      const casos = {
        'not planned, pela titular': { state_reason: 'not_planned' },
        'concluída, por alguém fora do config': { closed_by: PESSOA_B },
        'concluída, por um bot': { closed_by: { login: 'outro-app[bot]', type: 'Bot' } },
      };
      for (const [caso, issue] of Object.entries(casos)) {
        const r = await rodar({ issue });
        assert.equal(r.status, 0, `${caso}: ${r.stderr}`);
        assert.deepEqual(apagados(r), [TIRA_PR_ABERTO], caso);
        assert.ok(r.stdout.includes('#10 fechou; tirei esteira:pr-aberto'), `${caso}: ${r.stdout}`);
        assert.deepEqual(alertas(r), [], caso);
        assert.deepEqual(disparados(r), [], `${caso}: só a pessoa do config, fechando como concluída, libera a #13`);
      }
    });

    it('DELETE com 404 ou 410 (o label ou a issue já não estão) conta como feito: sai 0, sem warning', async () => {
      for (const status of [404, 410]) {
        const r = await rodar({ porLabel: { 'esteira:pr-aberto': erro(status) } });
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(apagados(r), [TIRA_PR_ABERTO], String(status));
        assert.deepEqual(alertas(r), [], String(status));
        assert.ok(r.stdout.includes('#10 fechou; tirei esteira:pr-aberto'), r.stdout);
        assert.deepEqual(disparados(r), ['13'], String(status));
      }
    });

    it('DELETE com 500: warning, sai 0, e a #13 é disparada mesmo assim', async () => {
      const r = await rodar({ porLabel: { 'esteira:pr-aberto': erro(500) } });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(alertas(r), ['::warning::não consegui tirar esteira:pr-aberto da #10 (500)']);
      assert.ok(r.stdout.includes('#10 fechou; não consegui tirar o label de estado'), r.stdout);
      assert.deepEqual(disparados(r), ['13']);
    });

    it('um DELETE que falha não para o laço: com dois estados, o segundo sai mesmo com o primeiro dando 500', async () => {
      const r = await rodar({ labels: ['esteira:pausada', 'esteira:pr-aberto'], porLabel: { 'esteira:pausada': erro(500) } });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), [`${API}/issues/10/labels/esteira%3Apausada`, TIRA_PR_ABERTO]);
      assert.deepEqual(alertas(r), ['::warning::não consegui tirar esteira:pausada da #10 (500)']);
      assert.ok(r.stdout.includes('#10 fechou; tirei esteira:pr-aberto'), r.stdout);
    });

    it('o GET da #10 falha na limpeza (500): warning, nenhum DELETE, e o disparo segue', async () => {
      const r = await rodar({ leitura: (vez) => (vez === 1 ? erro(500) : undefined) });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), []);
      assert.deepEqual(alertas(r), ['::warning::não consegui ler a #10 (500): não tirei o label de estado']);
      assert.deepEqual(disparados(r), ['13']);
    });

    it('a #10 sumiu (404 ou 410: apagada ou transferida): notice, nada a tirar, e a #13 segue bloqueada', async () => {
      for (const status of [404, 410]) {
        const r = await rodar({ leitura: () => erro(status) });
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(apagados(r), [], String(status));
        assert.deepEqual(r.avisos, ['::notice::a #10 não está mais no repositório (apagada ou transferida): nada a tirar'],
          String(status));
        assert.deepEqual(alertas(r), [], String(status));
        assert.deepEqual(disparados(r), [], `${status}: a dependência que não existe segura a obra`);
      }
    });

    it('reaberta (state open, em esteira:pausada): nenhum DELETE', async () => {
      const r = await rodar({ labels: ['esteira:pausada', 'tamanho:P'], issue: { state: 'open', state_reason: 'reopened' } });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), []);
      assert.ok(r.stdout.includes('#10 foi reaberta: não tirei nada'), r.stdout);
      assert.deepEqual(alertas(r), []);
      assert.deepEqual(disparados(r), [], 'aberta, a #10 segura a #13');
    });

    it('com esteira:recusada e esteira:proposta, só a proposta sai', async () => {
      const r = await rodar({ labels: ['esteira:recusada', 'esteira:proposta'] });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), [`${API}/issues/10/labels/esteira%3Aproposta`]);
      assert.ok(r.stdout.includes('#10 fechou; tirei esteira:proposta'), r.stdout);
    });

    it('um PR: nada sai', async () => {
      const r = await rodar({ issue: { pull_request: { url: 'x' } } });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(apagados(r), []);
      assert.ok(r.stdout.includes('#10 é um PR: não tirei nada'), r.stdout);
    });

    it('sem config: a limpeza vem antes e acontece, e o passo sai 1 (o desbloqueio precisa do config)', async () => {
      const r = await rodar({}, { config: false });
      assert.equal(r.status, 1);
      assert.deepEqual(apagados(r), [TIRA_PR_ABERTO]);
      assert.deepEqual(disparados(r), []);
      assert.ok(r.erros.some((l) => l.includes('falta o .esteira/config.json')), r.stderr);
    });

    it('o disparo falha (500): sai 1, e o label já tinha saído', async () => {
      const r = await rodar({ disparo: erro(500) });
      assert.equal(r.status, 1);
      assert.deepEqual(apagados(r), [TIRA_PR_ABERTO]);
      assert.deepEqual(disparados(r), ['13']);
      assert.ok(posicao(r, 'DELETE', TIRA_PR_ABERTO) < posicao(r, 'GET', LISTA), 'o label saiu antes do desbloqueio');
    });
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
