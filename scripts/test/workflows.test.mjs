// Invariantes dos workflows reutilizáveis do núcleo (esteira-*.yml): só workflow_call, segredos declarados, a
// credencial do Claude só no job claude (e na expressão do decidir), nenhum id-token, fila só no chamador, todo job
// começando pelo localizar, as referências entre passos e jobs batendo, o canal e os segredos de aviso, o Node de cada
// job e o config (ESTEIRA_CONFIG) em todo passo que o lê.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  RAIZ,
  chaveDoJob,
  chaveDoPasso,
  chaveDoTopo,
  corposRun,
  existe,
  jobs,
  ler,
  needsDoJob,
  paresDoBloco,
  passos,
  permissoesDoJob,
  valorNoPasso,
  workflows,
} from './yaml-texto.mjs';
import { SEGREDOS } from './constantes.mjs';
import { FREIO } from '../lib.mjs';

const EXPRESSAO_CREDENCIAL = "CREDENCIAL: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN == '' && 'falta' || "
  + "(contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, fromJSON('\"\\n\"')) || contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, "
  + "fromJSON('\"\\r\"'))) && 'quebra' || (contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, ' ') || "
  + "contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, fromJSON('\"\\t\"'))) && 'espaco' || 'ok' }}";

const ACTION_CLAUDE = /^anthropics\/claude-code-action@/;

const DO_NUCLEO = workflows().filter((w) => /\/esteira-[a-z-]+\.yml$/.test(w));

/** Os ids de passo de um job, na ordem. */
const idsDosPassos = (linhas) => passos(linhas).map((p) => valorNoPasso(p, 'id'));

/** Um passo de um job pelo id. */
const passoPorId = (linhas, id) => passos(linhas).find((p) => valorNoPasso(p, 'id') === id);

const AVISAR = '$/acoes/avisar';

/** O passo usa a ação avisar. */
const usaAvisar = (passo) => valorNoPasso(passo, 'uses') === AVISAR;

/** As entradas (with:) de um passo, como Map nome → valor. */
const entradasDoPasso = (passo) => paresDoBloco(chaveDoPasso(passo, 'with'));

/** As entradas que a ação avisar declara, na ordem do action.yml. */
const ENTRADAS_DO_AVISAR = [...paresDoBloco(chaveDoTopo(ler('acoes/avisar/action.yml'), 'inputs')).keys()];

/** Os segredos de aviso: só a ação avisar os recebe, cada um na sua entrada. */
const SEGREDOS_DE_AVISO = Object.freeze({
  token: '${{ secrets.TELEGRAM_BOT_TOKEN }}',
  chat: '${{ secrets.TELEGRAM_CHAT_ID }}',
  url: '${{ secrets.ESTEIRA_WEBHOOK_URL }}',
});

/**
 * Os scripts que leem o config pelo ESTEIRA_CONFIG (o lerConfig do config.mjs, que não lê o arquivo): sem a variável,
 * eles falham. O teste "scripts que leem o config" confere esta lista contra o código.
 */
const LEEM_O_CONFIG = Object.freeze([
  'abrir-pr.mjs',
  'aplicar-triagem.mjs',
  'caminhos.mjs',
  'contexto.mjs',
  'dependencias.mjs',
  'preparar-claude.mjs',
  'preparar-obra.mjs',
]);

/** Os scripts do núcleo que um passo roda (node "$NUCLEO/scripts/x.mjs"). */
const scriptsDoPasso = (passo) => corposRun(passo.join('\n'))
  .flatMap(({ corpo }) => [...corpo.matchAll(/\$NUCLEO\/scripts\/([a-z-]+\.mjs)/g)].map((m) => m[1]));

/** De onde vem uma saída do decidir: do portão no próprio decidir, da saída do job nos outros. */
const doDecidir = (job, saida) => (job === 'decidir'
  ? `\${{ steps.portao.outputs.${saida} }}`
  : `\${{ needs.decidir.outputs.${saida} }}`);

/** O passo é um actions/setup-node. */
const ehSetupNode = (passo) => /^actions\/setup-node@/.test(valorNoPasso(passo, 'uses') ?? '');

/** O Node com que a CI do núcleo roda os testes: o mesmo dos jobs que só rodam scripts do núcleo. */
const NODE_DO_NUCLEO = valorNoPasso(
  passos(jobs(ler('.github/workflows/ci.yml')).get('testes')).find(ehSetupNode),
  'node-version',
);

describe('workflows do núcleo', () => {
  it('existe ao menos o da triagem', () => {
    assert.ok(DO_NUCLEO.includes('.github/workflows/esteira-triagem.yml'));
  });

  for (const arquivo of DO_NUCLEO) {
    const texto = ler(arquivo);
    const lista = jobs(texto);

    describe(arquivo, () => {
      it('só workflow_call, com a entrada chamador (padrão "0") e os segredos opcionais', () => {
        const on = chaveDoTopo(texto, 'on');
        assert.ok(on, 'sem on:');
        const gatilhos = on.filter((l) => /^ {2}[a-z_]+:/.test(l)).map((l) => l.trim().replace(/:.*/, ''));
        assert.deepEqual(gatilhos, ['workflow_call']);
        const bloco = on.join('\n');
        assert.match(bloco, /\n {6}chamador:\n(?: {8}.*\n)*? {8}default: '0'\n/);
        const declarados = [...bloco.matchAll(/^ {6}([A-Z_]+):\s*$/gm)].map((m) => m[1]);
        assert.deepEqual(declarados.sort(), [...SEGREDOS].sort());
        for (const s of SEGREDOS) {
          assert.match(bloco, new RegExp(`\\n {6}${s}:\\n {8}required: false\\n`), `${s} required: false`);
        }
      });

      it('todo segredo usado está declarado; nenhum secrets: inherit', () => {
        for (const m of texto.matchAll(/secrets\.([A-Za-z_]+)/g)) assert.ok(SEGREDOS.includes(m[1]), m[1]);
        assert.doesNotMatch(texto, /secrets:\s*inherit/);
      });

      it('vars só aparece como o freio (ESTEIRA_DESLIGADA no env) num passo que roda o autorizar.mjs ou o preparar-claude.mjs: nunca em if:, run: ou outro nome', () => {
        for (const linha of texto.split('\n').filter((l) => /\bvars\./.test(l))) {
          assert.match(linha, new RegExp(`^ {10}${FREIO}: \\$\\{\\{ vars\\.${FREIO} \\}\\}$`), linha);
        }
        for (const [nome, linhas] of lista) {
          for (const passo of passos(linhas).filter((p) => p.some((l) => /\bvars\./.test(l)))) {
            assert.match(valorNoPasso(passo, 'run') ?? '', /^node "\$NUCLEO\/scripts\/(autorizar|preparar-claude)\.mjs" /, nome);
            assert.equal(Object.fromEntries(paresDoBloco(chaveDoPasso(passo, 'env')))[FREIO], `\${{ vars.${FREIO} }}`, nome);
          }
        }
      });

      it('nada de id-token (B+: o action recebe o GITHUB_TOKEN de leitura) nem concurrency (a fila é do chamador)', () => {
        assert.doesNotMatch(texto, /id-token/);
        assert.doesNotMatch(texto, /^\s*concurrency:/m);
        assert.doesNotMatch(texto, /additional_permissions/);
      });

      it('todo job começa pelo localizar, com o SHA do workflow', () => {
        for (const [nome, linhas] of lista) {
          const [primeiro] = passos(linhas);
          assert.equal(valorNoPasso(primeiro, 'uses'), '$/acoes/localizar', nome);
          assert.equal(valorNoPasso(primeiro, 'id'), 'nucleo', nome);
          assert.ok(primeiro.some((l) => /^\s+sha: \$\{\{ job\.workflow_sha \}\}\s*$/.test(l)), `${nome}: sha`);
        }
      });

      it('todo script chamado existe no núcleo', () => {
        for (const m of texto.matchAll(/node "\$NUCLEO\/scripts\/([a-z-]+\.mjs)"/g)) {
          assert.ok(existe(`scripts/${m[1]}`), m[1]);
        }
        for (const { corpo, numero } of corposRun(texto)) {
          for (const m of corpo.matchAll(/(?:^|[;&|(])\s*node\s+(\S+)/gm)) {
            assert.match(m[1], /^"\$NUCLEO\/scripts\/[a-z-]+\.mjs"$/, `${arquivo}:${numero}: script fora do $NUCLEO/scripts`);
          }
        }
      });

      it('setup-node sem cache de gerenciador de pacotes', () => {
        for (const [nome, linhas] of lista) {
          for (const p of passos(linhas)) {
            if (!/^actions\/setup-node@/.test(valorNoPasso(p, 'uses') ?? '')) continue;
            assert.ok(p.some((l) => /^\s+package-manager-cache: false\s*$/.test(l)), nome);
          }
        }
      });

      it('o action do Claude só no job claude, que não escreve no GitHub e tem o scrub', () => {
        for (const [nome, linhas] of lista) {
          const usa = passos(linhas).some((p) => ACTION_CLAUDE.test(valorNoPasso(p, 'uses') ?? ''));
          assert.equal(usa, nome === 'claude', `job ${nome}`);
        }
        const claude = lista.get('claude');
        assert.ok(claude, 'sem job claude');
        for (const [escopo, nivel] of Object.entries(permissoesDoJob(claude))) {
          assert.equal(nivel, 'read', `claude: ${escopo}: ${nivel}`);
        }
        assert.equal(paresDoBloco(chaveDoJob(claude, 'env')).get('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB'), "'1'");
      });

      it('a credencial do Claude: no decidir só pela expressão ok/falta/quebra, e no passo do Claude', () => {
        for (const [nome, linhas] of lista) {
          const usos = linhas.filter((l) => l.includes('secrets.CLAUDE_CODE_OAUTH_TOKEN'));
          if (nome === 'decidir') {
            assert.deepEqual(usos.map((l) => l.trim()), [EXPRESSAO_CREDENCIAL]);
          } else if (nome === 'claude') {
            assert.deepEqual(usos.map((l) => l.trim()), ['claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}']);
          } else {
            assert.deepEqual(usos, [], `job ${nome} não pode ver a credencial do Claude`);
          }
        }
      });

      it('o passo do Claude: GITHUB_TOKEN de leitura, agentes embutidos e tarefas em segundo plano desligados', () => {
        const passo = passoPorId(lista.get('claude'), 'claude');
        const corpo = passo.join('\n');
        assert.match(corpo, /^\s+github_token: \$\{\{ github\.token \}\}$/m);
        assert.match(corpo, /^\s+CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1'$/m);
        assert.match(corpo, /^\s+CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1'$/m);
        assert.match(corpo, /^\s+prompt: \$\{\{ steps\.preparar\.outputs\.prompt \}\}$/m);
        assert.match(corpo, /^\s+claude_args: \$\{\{ steps\.preparar\.outputs\.claude_args \}\}$/m);
        assert.match(corpo, /^\s+allowed_bots: '[a-z0-9-]+\[bot\](,[a-z0-9-]+\[bot\])*'$/m);
        assert.match(corpo, /^\s+if: steps\.isolamento\.outputs\.pronto == 'true'$/m);
      });

      it('nenhum checkout com submodules, lfs, sparse-checkout ou filter (o alvo confere o disco contra a árvore)', () => {
        for (const [nome, linhas] of lista) {
          for (const passo of passos(linhas).filter((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''))) {
            const proibidas = [...entradasDoPasso(passo).keys()].filter((k) => /^(submodules|lfs|sparse-checkout.*|filter)$/.test(k));
            assert.deepEqual(proibidas, [], nome);
          }
        }
      });

      it('o checkout do decidir e o do job claude têm as mesmas opções, fora o ref (o alvo confere o disco do decidir)', () => {
        const opcoes = (job) => {
          const checkout = passos(lista.get(job)).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
          assert.ok(checkout, `${job} sem checkout`);
          const entradas = Object.fromEntries(entradasDoPasso(checkout));
          delete entradas.ref;
          return { uses: valorNoPasso(checkout, 'uses'), ...entradas };
        };
        if (lista.has('decidir') && lista.has('claude')) assert.deepEqual(opcoes('claude'), opcoes('decidir'));
      });

      it('o job claude: checkout pelo SHA do decidir, preparo, isolamento, Claude e o passo final, nesta ordem', () => {
        const claude = lista.get('claude');
        assert.deepEqual(idsDosPassos(claude).filter(Boolean), ['nucleo', 'preparar', 'isolamento', 'claude', 'fim']);
        const checkout = passos(claude).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
        assert.equal(valorNoPasso(checkout, 'ref'), '${{ needs.decidir.outputs.sha }}');
        // O preparo confere o freio de novo: o "Re-run failed jobs" pula o decidir e reaproveita as saídas dele.
        assert.equal(paresDoBloco(chaveDoPasso(passoPorId(claude, 'preparar'), 'env')).get(FREIO), `\${{ vars.${FREIO} }}`);
        const iso = passoPorId(claude, 'isolamento');
        assert.equal(valorNoPasso(iso, 'uses'), '$/acoes/isolamento');
        assert.equal(valorNoPasso(iso, 'if'), "steps.preparar.outputs.pronto == 'true'");
      });

      it('o concluir roda mesmo com o claude vermelho, e só depois do decidir mandar rodar', () => {
        const concluir = lista.get('concluir');
        assert.ok(concluir, 'sem job concluir');
        assert.match(chaveDoJob(concluir, 'if')[0], /^ {4}if: always\(\) && /);
        assert.deepEqual(needsDoJob(concluir).sort(), ['claude', 'decidir']);
      });

      it('todo aviso pela ação avisar: canal vindo do decidir (nunca fixo) e todas as entradas, com os segredos', () => {
        for (const [nome, linhas] of lista) {
          for (const p of passos(linhas).filter(usaAvisar)) {
            const onde = `${nome}: ${valorNoPasso(p, 'name')}`;
            const entradas = entradasDoPasso(p);
            assert.deepEqual([...entradas.keys()].sort(), [...ENTRADAS_DO_AVISAR].sort(), onde);
            assert.equal(entradas.get('canal'), doDecidir(nome, 'canal'), `${onde}: o canal vem do config`);
            for (const [entrada, valor] of Object.entries(SEGREDOS_DE_AVISO)) {
              assert.equal(entradas.get(entrada), valor, `${onde}: ${entrada}`);
            }
          }
        }
      });

      it('os segredos de aviso só nas entradas da ação avisar, e o job claude não avisa', () => {
        for (const [nome, linhas] of lista) {
          const avisos = passos(linhas).filter(usaAvisar).length;
          const comSegredo = linhas.filter((l) => /secrets\.(TELEGRAM_|ESTEIRA_WEBHOOK_URL)/.test(l));
          for (const l of comSegredo) {
            const permitidas = Object.entries(SEGREDOS_DE_AVISO).map(([entrada, valor]) => `${entrada}: ${valor}`);
            assert.ok(permitidas.includes(l.trim()), `${nome}: ${l.trim()}`);
          }
          assert.equal(comSegredo.length, avisos * Object.keys(SEGREDOS_DE_AVISO).length, `${nome}: segredo de aviso fora da ação avisar`);
          if (nome === 'claude') assert.equal(avisos, 0, 'o job claude não avisa');
        }
      });

      it('quem avisa recebe o canal do decidir, que o tira do portão (aviso.canal do config)', () => {
        const avisa = [...lista.values()].some((linhas) => passos(linhas).some(usaAvisar));
        if (!avisa) return;
        const saidas = paresDoBloco(chaveDoJob(lista.get('decidir') ?? [], 'outputs'));
        assert.equal(saidas.get('canal'), '${{ steps.portao.outputs.canal }}');
      });

      it('Node por job: o da CI do núcleo onde só rodam scripts do núcleo; o stack.node do config só no job claude', () => {
        assert.match(NODE_DO_NUCLEO ?? '', /^"\d+"$/, 'a CI do núcleo fixa o Node num número entre aspas');
        for (const [nome, linhas] of lista) {
          for (const p of passos(linhas).filter(ehSetupNode)) {
            const esperado = nome === 'claude' ? '${{ needs.decidir.outputs.node }}' : NODE_DO_NUCLEO;
            assert.equal(valorNoPasso(p, 'node-version'), esperado, nome);
          }
        }
      });

      it('todo passo que roda um script que lê o config recebe ESTEIRA_CONFIG com a saída config do decidir', () => {
        for (const [nome, linhas] of lista) {
          for (const p of passos(linhas)) {
            if (!scriptsDoPasso(p).some((s) => LEEM_O_CONFIG.includes(s))) continue;
            const env = paresDoBloco(chaveDoPasso(p, 'env'));
            assert.equal(env.get('ESTEIRA_CONFIG'), doDecidir(nome, 'config'), `${nome}: ${valorNoPasso(p, 'name')}`);
          }
          // E o config só chega por aí: nunca de outra fonte (vars, segredo, arquivo da branch).
          for (const l of linhas.filter((x) => x.includes('ESTEIRA_CONFIG') && !x.trim().startsWith('#'))) {
            assert.equal(l.trim(), `ESTEIRA_CONFIG: ${doDecidir(nome, 'config')}`, nome);
          }
        }
      });

      it('steps.X.outputs aponta para um passo do mesmo job; needs.J.outputs.Y para uma saída declarada de J', () => {
        const saidas = new Map([...lista].map(([nome, linhas]) => [nome, paresDoBloco(chaveDoJob(linhas, 'outputs'))]));
        for (const [nome, linhas] of lista) {
          const ids = new Set(idsDosPassos(linhas).filter(Boolean));
          const corpo = linhas.join('\n');
          for (const m of corpo.matchAll(/steps\.([a-z_-]+)\.(outputs|outcome|conclusion)/g)) {
            assert.ok(ids.has(m[1]), `${nome}: steps.${m[1]} não existe`);
          }
          const dependencias = new Set(needsDoJob(linhas));
          for (const m of corpo.matchAll(/needs\.([a-z_-]+)\.(outputs\.([a-z_]+)|result)/g)) {
            assert.ok(dependencias.has(m[1]), `${nome}: needs.${m[1]} sem needs`);
            if (m[3]) assert.ok(saidas.get(m[1])?.has(m[3]), `${nome}: ${m[1]} não declara a saída ${m[3]}`);
          }
        }
      });
    });
  }
});

describe('esteira-triagem.yml', () => {
  const lista = jobs(ler('.github/workflows/esteira-triagem.yml'));

  it('três jobs, com as permissões do desenho', () => {
    assert.deepEqual([...lista.keys()], ['decidir', 'claude', 'concluir']);
    assert.deepEqual(permissoesDoJob(lista.get('decidir')), { contents: 'read', issues: 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('claude')), { contents: 'read', issues: 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('concluir')), { contents: 'read', issues: 'write' });
  });

  it('a chave da App de envio só aparece na declaração dos segredos: a triagem nunca a usa', () => {
    const texto = ler('.github/workflows/esteira-triagem.yml');
    assert.deepEqual(texto.split('\n').filter((l) => l.includes('ESTEIRA_APP_PRIVATE_KEY')), ['      ESTEIRA_APP_PRIVATE_KEY:']);
  });

  it('o decidir baixa a branch padrão e chama o portão da triagem com contrato e credencial', () => {
    const decidir = lista.get('decidir');
    const checkout = passos(decidir).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ github.event.repository.default_branch }}');
    const portao = passoPorId(decidir, 'portao').join('\n');
    assert.match(portao, /run: node "\$NUCLEO\/scripts\/autorizar\.mjs" triagem$/m);
    assert.match(portao, /CHAMADOR: \$\{\{ inputs\.chamador \}\}/);
    assert.match(portao, /WORKFLOW_REF: \$\{\{ github\.workflow_ref \}\}/);
  });

  it('o Portão recebe exatamente o token, o contrato, a credencial e o freio do repositório que chamou', () => {
    const env = paresDoBloco(chaveDoPasso(passoPorId(lista.get('decidir'), 'portao'), 'env'));
    assert.deepEqual([...env.keys()], ['GITHUB_TOKEN', 'CHAMADOR', 'WORKFLOW_REF', FREIO, 'CREDENCIAL']);
    assert.equal(env.get(FREIO), `\${{ vars.${FREIO} }}`);
  });

  it('o isolamento da triagem: sem bubblewrap (não há Bash) e com o gancho (para o StopFailure)', () => {
    const iso = passoPorId(lista.get('claude'), 'isolamento');
    assert.equal(valorNoPasso(iso, 'bwrap'), 'nao');
    assert.equal(valorNoPasso(iso, 'gancho'), 'sim');
  });

  it('o concluir confere, aplica, avisa; na falha, pausa e avisa, com o aviso de reserva', () => {
    const concluir = lista.get('concluir');
    const corpo = concluir.join('\n');
    for (const script of ['resultado.mjs', 'labels.mjs', 'aplicar-triagem.mjs', 'pausar.mjs']) {
      assert.ok(corpo.includes(`$NUCLEO/scripts/${script}`), script);
    }
    assert.equal(valorNoPasso(passoPorId(concluir, 'aplicar'), 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.match(valorNoPasso(passoPorId(concluir, 'pausar'), 'if'), /^always\(\) && /);
    assert.match(corpo, /if: always\(\) && steps\.pausar\.outcome == 'failure'/);
    assert.ok(!passos(concluir).some((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? '')),
      'o concluir da triagem não baixa código');
  });

  it('o canal sai do portão e chega aos 3 avisos do concluir: o normal, o da pausa e o de reserva', () => {
    assert.equal(paresDoBloco(chaveDoJob(lista.get('decidir'), 'outputs')).get('canal'), '${{ steps.portao.outputs.canal }}');
    const avisos = passos(lista.get('concluir')).filter(usaAvisar);
    assert.deepEqual(avisos.map((p) => valorNoPasso(p, 'name')), ['Avisa', 'Avisa a pausa', 'Avisa que nem a pausa deu certo']);
    for (const p of avisos) {
      assert.equal(entradasDoPasso(p).get('canal'), '${{ needs.decidir.outputs.canal }}');
      assert.equal(entradasDoPasso(p).get('url'), '${{ secrets.ESTEIRA_WEBHOOK_URL }}');
    }
    for (const nome of ['decidir', 'claude']) assert.ok(!passos(lista.get(nome)).some(usaAvisar), nome);
  });

  it('Node: o do núcleo no decidir e no concluir; o stack.node (saída node do decidir) no claude', () => {
    const versoes = Object.fromEntries([...lista].map(([nome, linhas]) => [
      nome, passos(linhas).filter(ehSetupNode).map((p) => valorNoPasso(p, 'node-version')),
    ]));
    assert.deepEqual(versoes, {
      decidir: [NODE_DO_NUCLEO], claude: ['${{ needs.decidir.outputs.node }}'], concluir: [NODE_DO_NUCLEO],
    });
    assert.equal(NODE_DO_NUCLEO, '"22"');
    assert.equal(paresDoBloco(chaveDoJob(lista.get('decidir'), 'outputs')).get('node'), '${{ steps.portao.outputs.node }}');
  });

  it('os passos que leem o config são o preparo do Claude e a aplicação da triagem, com a saída config', () => {
    const leem = [...lista].flatMap(([nome, linhas]) => passos(linhas)
      .filter((p) => scriptsDoPasso(p).some((s) => LEEM_O_CONFIG.includes(s)))
      .map((p) => `${nome}/${valorNoPasso(p, 'id')}`));
    assert.deepEqual(leem, ['claude/preparar', 'concluir/aplicar']);
    for (const [nome, id] of [['claude', 'preparar'], ['concluir', 'aplicar']]) {
      const env = paresDoBloco(chaveDoPasso(passoPorId(lista.get(nome), id), 'env'));
      assert.equal(env.get('ESTEIRA_CONFIG'), '${{ needs.decidir.outputs.config }}', `${nome}/${id}`);
    }
  });
});

describe('scripts que leem o config', () => {
  it('a lista do teste é a dos scripts que chamam o lerConfig (que só lê o ESTEIRA_CONFIG)', () => {
    const doCodigo = readdirSync(join(RAIZ, 'scripts'))
      .filter((nome) => nome.endsWith('.mjs') && nome !== 'config.mjs')
      .filter((nome) => /\blerConfig\(/.test(ler(`scripts/${nome}`)))
      .sort();
    assert.deepEqual(doCodigo, [...LEEM_O_CONFIG].sort());
  });
});
