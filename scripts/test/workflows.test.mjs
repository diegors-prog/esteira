// Invariantes dos workflows reutilizáveis do núcleo (esteira-*.yml): só workflow_call, segredos declarados, a
// credencial do Claude só no job claude (e na expressão do decidir), nenhum id-token, fila só no chamador, todo job
// começando pelo localizar, as referências entre passos e jobs batendo, o canal e os segredos de aviso, o Node de cada
// job e o config (ESTEIRA_CONFIG) em todo passo que o lê. A guarda não tem Claude: só os segredos de aviso, e o canal
// vem do próprio guarda-main. Nas obras, o job claude gera o token da App de envio (B+) antes do Claude.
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
import { segredosDoFluxo } from './constantes.mjs';
import { CONFIG } from './fixtures.mjs';
import { MODOS_OBRA, TRAILER_CI, saidasDoConfig } from '../autorizar.mjs';
import { FREIO } from '../lib.mjs';

const EXPRESSAO_CREDENCIAL = "CREDENCIAL: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN == '' && 'falta' || "
  + "(contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, fromJSON('\"\\n\"')) || contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, "
  + "fromJSON('\"\\r\"'))) && 'quebra' || (contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, ' ') || "
  + "contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, fromJSON('\"\\t\"'))) && 'espaco' || 'ok' }}";

const ACTION_CLAUDE = /^anthropics\/claude-code-action@/;

const DO_NUCLEO = workflows().filter((w) => /\/esteira-[a-z-]+\.yml$/.test(w));

/** O fluxo de um workflow do núcleo: o nome sem esteira- e sem .yml (triagem, implementar, guarda...). */
const fluxoDo = (arquivo) => arquivo.replace(/^.*\/esteira-|\.yml$/g, '');

/** Os ids do job claude, na ordem: nas obras, o token da App de envio entra antes do Claude e sai logo depois. */
const PASSOS_DO_CLAUDE = Object.freeze({
  triagem: ['nucleo', 'preparar', 'isolamento', 'claude', 'fim'],
  obra: ['nucleo', 'preparar', 'isolamento', 'app', 'token', 'claude', 'revogar', 'fim'],
});

/** Os scripts que recebem o freio (ESTEIRA_DESLIGADA, de vars) no env: o portão, o preparo do Claude e os dois sem decidir. */
const RECEBEM_O_FREIO = /^node "\$NUCLEO\/scripts\/(autorizar|preparar-claude|desbloquear|guarda-main)\.mjs"( |$)/;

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
const SEGREDO_POR_ENTRADA = Object.freeze({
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

/** O canal do aviso: o do decidir; na guarda, que não tem decidir, o que o guarda-main tira do config. */
const canalDoAviso = (fluxo, job) => (fluxo === 'guarda' ? '${{ steps.guarda.outputs.canal }}' : doDecidir(job, 'canal'));

/** O passo é um actions/setup-node. */
const ehSetupNode = (passo) => /^actions\/setup-node@/.test(valorNoPasso(passo, 'uses') ?? '');

/** O passo é um actions/checkout. */
const ehCheckout = (passo) => /^actions\/checkout@/.test(valorNoPasso(passo, 'uses') ?? '');

/** O shell fixo dos passos em bash do job claude: sem BASH_ENV, sem ENV, uma home vazia, PATH só do sistema. */
const SHELL_BLINDADO = '/usr/bin/env -u BASH_ENV -u ENV HOME=/nonexistent PATH=/usr/bin:/bin /usr/bin/bash --noprofile --norc -eo pipefail {0}';

/**
 * As saídas que um script do núcleo grava: os escreverSaida('nome', ...) do código. O portão grava também, num laço,
 * as do config (saidasDoConfig) e as do título ({ titulo, linha }).
 */
function saidasDoScript(script) {
  const literais = [...ler(`scripts/${script}`).matchAll(/escreverSaida\('([a-z_]+)'/g)].map((m) => m[1]);
  return new Set(script === 'autorizar.mjs'
    ? [...literais, ...Object.keys(saidasDoConfig(CONFIG, 'implementar')), 'titulo', 'linha']
    : literais);
}

/** As saídas que uma ação do núcleo declara (outputs: do action.yml). */
const saidasDaAcao = (pasta) => new Set(paresDoBloco(chaveDoTopo(ler(`${pasta}/action.yml`), 'outputs')).keys());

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
    const fluxo = fluxoDo(arquivo);
    const temClaude = fluxo !== 'guarda';

    describe(arquivo, () => {
      it('só workflow_call, com a entrada chamador (padrão "0") e os segredos opcionais', () => {
        const on = chaveDoTopo(texto, 'on');
        assert.ok(on, 'sem on:');
        const gatilhos = on.filter((l) => /^ {2}[a-z_]+:/.test(l)).map((l) => l.trim().replace(/:.*/, ''));
        assert.deepEqual(gatilhos, ['workflow_call']);
        const bloco = on.join('\n');
        assert.match(bloco, /\n {6}chamador:\n(?: {8}.*\n)*? {8}default: '0'\n/);
        const declarados = [...bloco.matchAll(/^ {6}([A-Z_]+):\s*$/gm)].map((m) => m[1]);
        assert.deepEqual(declarados.sort(), [...segredosDoFluxo(fluxo)].sort());
        for (const s of segredosDoFluxo(fluxo)) {
          assert.match(bloco, new RegExp(`\\n {6}${s}:\\n {8}required: false\\n`), `${s} required: false`);
        }
      });

      it('todo segredo usado está declarado; nenhum secrets: inherit', () => {
        for (const m of texto.matchAll(/secrets\.([A-Za-z_]+)/g)) assert.ok(segredosDoFluxo(fluxo).includes(m[1]), m[1]);
        assert.doesNotMatch(texto, /secrets:\s*inherit/);
      });

      it('vars só aparece como o freio (ESTEIRA_DESLIGADA no env) num passo que roda o portão, o preparo do Claude, o desbloquear ou o guarda-main: nunca em if:, run: ou outro nome', () => {
        for (const linha of texto.split('\n').filter((l) => /\bvars\./.test(l))) {
          assert.match(linha, new RegExp(`^ {10}${FREIO}: \\$\\{\\{ vars\\.${FREIO} \\}\\}$`), linha);
        }
        for (const [nome, linhas] of lista) {
          for (const passo of passos(linhas).filter((p) => p.some((l) => /\bvars\./.test(l)))) {
            assert.match(valorNoPasso(passo, 'run') ?? '', RECEBEM_O_FREIO, nome);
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

      it('o action do Claude só no job claude, que não escreve no GitHub e tem o scrub; a guarda não tem Claude', () => {
        for (const [nome, linhas] of lista) {
          const usa = passos(linhas).some((p) => ACTION_CLAUDE.test(valorNoPasso(p, 'uses') ?? ''));
          assert.equal(usa, nome === 'claude', `job ${nome}`);
        }
        assert.equal(lista.has('claude'), temClaude);
        if (!temClaude) return;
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

      if (temClaude) it('o passo do Claude: GITHUB_TOKEN de leitura, agentes embutidos e tarefas em segundo plano desligados', () => {
        const passo = passoPorId(lista.get('claude'), 'claude');
        const corpo = passo.join('\n');
        assert.match(corpo, /^\s+github_token: \$\{\{ github\.token \}\}$/m);
        assert.match(corpo, /^\s+CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1'$/m);
        assert.match(corpo, /^\s+CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1'$/m);
        assert.match(corpo, /^\s+prompt: \$\{\{ steps\.preparar\.outputs\.prompt \}\}$/m);
        assert.match(corpo, /^\s+claude_args: \$\{\{ steps\.preparar\.outputs\.claude_args \}\}$/m);
        // Os bots que podem ter disparado o run: fixos (o github-actions[bot] do desbloquear); no corrigir-ci, a App
        // de envio do config, que fez o push que a CI testou (o slug é validado no config); no ajustar, também a App de
        // envio, embora quem comentou seja sempre uma pessoa (o portão recusa bot). Nas obras, o allowed_bots é também
        // o que o push do gancho precisa: com ele, o action entrega ao git um ajudante de credencial que lê o GH_TOKEN,
        // onde o gancho põe o token da App; sem ele, grava o próprio token, só de leitura, na URL do origin, e o GitHub
        // recusa o push (a primeira prova do ajustar, em 19/12/2026, pausou assim).
        if (MODOS_OBRA.includes(fluxo)) {
          assert.match(corpo, /^\s+allowed_bots: \S/m, `${fluxo}: sem allowed_bots, o GitHub recusa o push do gancho`);
        }
        if (fluxo === 'corrigir-ci' || fluxo === 'ajustar') {
          assert.match(corpo, /^\s+allowed_bots: \$\{\{ needs\.decidir\.outputs\.app_slug \}\}\[bot\]$/m);
        } else {
          assert.match(corpo, /^\s+allowed_bots: '[a-z0-9-]+\[bot\](,[a-z0-9-]+\[bot\])*'$/m);
        }
        // Nas obras, o Claude só roda com o token da App guardado (que só roda com o isolamento pronto).
        const depois = MODOS_OBRA.includes(fluxo) ? 'token' : 'isolamento';
        assert.equal(valorNoPasso(passo, 'if'), `steps.${depois}.outputs.pronto == 'true'`);
        // O passo do Claude acaba antes do job: sobra tempo para os passos que sempre rodam depois dele.
        const doJob = Number(chaveDoJob(lista.get('claude'), 'timeout-minutes')[0].replace(/^\s*timeout-minutes:\s*/, ''));
        const doPasso = Number(valorNoPasso(passo, 'timeout-minutes'));
        assert.ok(doPasso >= 1 && doPasso <= doJob - 15, `${doPasso} minutos num job de ${doJob}`);
      });

      it('nenhum checkout com submodules, lfs, sparse-checkout ou filter (o alvo confere o disco contra a árvore)', () => {
        for (const [nome, linhas] of lista) {
          for (const passo of passos(linhas).filter((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''))) {
            const proibidas = [...entradasDoPasso(passo).keys()].filter((k) => /^(submodules|lfs|sparse-checkout.*|filter)$/.test(k));
            assert.deepEqual(proibidas, [], nome);
          }
        }
      });

      it('o checkout do decidir e o do job claude têm as mesmas opções, fora o ref e o fetch-depth (o alvo confere o disco do decidir)', () => {
        const opcoes = (job) => {
          const checkout = passos(lista.get(job)).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
          assert.ok(checkout, `${job} sem checkout`);
          const entradas = Object.fromEntries(entradasDoPasso(checkout));
          delete entradas.ref;
          // O histórico (fetch-depth) não muda o disco: só o job claude das obras precisa dele, para o gancho enviar.
          delete entradas['fetch-depth'];
          return { uses: valorNoPasso(checkout, 'uses'), ...entradas };
        };
        if (lista.has('decidir') && lista.has('claude')) assert.deepEqual(opcoes('claude'), opcoes('decidir'));
      });

      if (temClaude) it('o job claude: checkout pelo SHA do decidir, preparo, isolamento, (token da App,) Claude e o passo final, nesta ordem', () => {
        const claude = lista.get('claude');
        const esperado = MODOS_OBRA.includes(fluxo) ? PASSOS_DO_CLAUDE.obra : PASSOS_DO_CLAUDE.triagem;
        assert.deepEqual(idsDosPassos(claude).filter(Boolean), esperado);
        const checkout = passos(claude).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
        assert.equal(valorNoPasso(checkout, 'ref'), '${{ needs.decidir.outputs.sha }}');
        // O preparo confere o freio de novo: o "Re-run failed jobs" pula o decidir e reaproveita as saídas dele.
        assert.equal(paresDoBloco(chaveDoPasso(passoPorId(claude, 'preparar'), 'env')).get(FREIO), `\${{ vars.${FREIO} }}`);
        const iso = passoPorId(claude, 'isolamento');
        assert.equal(valorNoPasso(iso, 'uses'), '$/acoes/isolamento');
        assert.equal(valorNoPasso(iso, 'if'), "steps.preparar.outputs.pronto == 'true'");
      });

      if (temClaude) it('o concluir roda mesmo com o claude vermelho, e só depois do decidir mandar rodar', () => {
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
            assert.equal(entradas.get('canal'), canalDoAviso(fluxo, nome), `${onde}: o canal vem do config`);
            for (const [entrada, valor] of Object.entries(SEGREDO_POR_ENTRADA)) {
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
            const permitidas = Object.entries(SEGREDO_POR_ENTRADA).map(([entrada, valor]) => `${entrada}: ${valor}`);
            assert.ok(permitidas.includes(l.trim()), `${nome}: ${l.trim()}`);
          }
          assert.equal(comSegredo.length, avisos * Object.keys(SEGREDO_POR_ENTRADA).length, `${nome}: segredo de aviso fora da ação avisar`);
          if (nome === 'claude') assert.equal(avisos, 0, 'o job claude não avisa');
        }
      });

      it('quem avisa recebe o canal do decidir, que o tira do portão (aviso.canal do config); na guarda, do guarda-main', () => {
        const avisa = [...lista.values()].some((linhas) => passos(linhas).some(usaAvisar));
        if (!avisa) return;
        if (fluxo === 'guarda') {
          assert.equal(valorNoPasso(passoPorId(lista.get('guarda'), 'guarda'), 'run'), 'node "$NUCLEO/scripts/guarda-main.mjs"');
          return;
        }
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

      it('a saída que se lê de um passo existe: o script do núcleo a grava, ou a ação do núcleo a declara', () => {
        let conferidas = 0;
        for (const [nome, linhas] of lista) {
          const porId = new Map(passos(linhas).map((p) => [valorNoPasso(p, 'id'), p]));
          for (const m of linhas.join('\n').matchAll(/steps\.([a-z_-]+)\.outputs\.([a-z_-]+)/g)) {
            const passo = porId.get(m[1]);
            const uses = valorNoPasso(passo, 'uses') ?? '';
            const scripts = scriptsDoPasso(passo);
            // As ações de fora (o Claude, o token da App) e os passos em bash têm as saídas conferidas noutros testes.
            let conhecidas = null;
            if (uses.startsWith('$/acoes/')) conhecidas = saidasDaAcao(uses.slice(2));
            else if (scripts.length === 1) conhecidas = saidasDoScript(scripts[0]);
            if (!conhecidas) continue;
            assert.ok(conhecidas.has(m[2]), `${nome}: steps.${m[1]}.outputs.${m[2]} (${scripts[0] ?? uses})`);
            conferidas++;
          }
        }
        assert.ok(conferidas > 0, 'nenhuma saída conferida');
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

describe('esteira-implementar.yml', () => {
  const texto = ler('.github/workflows/esteira-implementar.yml');
  const lista = jobs(texto);
  const passo = (job, id) => passoPorId(lista.get(job), id);
  const envDe = (job, id) => paresDoBloco(chaveDoPasso(passo(job, id), 'env'));
  const seDoJob = (job) => chaveDoJob(lista.get(job), 'if')[0].replace(/^\s*if:\s*/, '');

  it('quatro jobs, com as permissões do desenho', () => {
    assert.deepEqual([...lista.keys()], ['desbloquear', 'decidir', 'claude', 'concluir']);
    assert.deepEqual(permissoesDoJob(lista.get('desbloquear')), { contents: 'read', issues: 'write', actions: 'write' });
    assert.deepEqual(permissoesDoJob(lista.get('decidir')), { contents: 'read', issues: 'write' });
    assert.deepEqual(permissoesDoJob(lista.get('claude')), { contents: 'read', issues: 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('concluir')),
      { contents: 'read', issues: 'write', 'pull-requests': 'write', actions: 'read' });
  });

  it('issue fechada só desbloqueia; o resto passa pelo decidir, e o claude e o concluir dependem dele', () => {
    assert.equal(seDoJob('desbloquear'), "github.event_name == 'issues'");
    assert.equal(seDoJob('decidir'), "github.event_name != 'issues'");
    assert.equal(seDoJob('claude'), "needs.decidir.outputs.seguir == 'true'");
    assert.equal(seDoJob('concluir'),
      "always() && (needs.decidir.outputs.seguir == 'true' || needs.decidir.outputs.estado_mudou == 'true')");
    assert.deepEqual(needsDoJob(lista.get('desbloquear')), []);
    assert.deepEqual(needsDoJob(lista.get('decidir')), []);
    assert.deepEqual(needsDoJob(lista.get('claude')), ['decidir']);
    assert.deepEqual(needsDoJob(lista.get('concluir')), ['decidir', 'claude']);
  });

  it('o desbloquear baixa a branch padrão e roda o desbloquear.mjs com a issue que fechou e o freio', () => {
    const desbloquear = lista.get('desbloquear');
    assert.deepEqual(idsDosPassos(desbloquear), ['nucleo', null, null, 'desbloquear']);
    assert.equal(valorNoPasso(passo('desbloquear', 'desbloquear'), 'name'),
      'Tira o label de estado da issue fechada e acorda as que ficaram livres');
    const checkout = passos(desbloquear).find(ehCheckout);
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ github.event.repository.default_branch }}');
    assert.equal(valorNoPasso(checkout, 'persist-credentials'), 'false');
    assert.deepEqual(Object.fromEntries(envDe('desbloquear', 'desbloquear')), {
      GITHUB_TOKEN: '${{ github.token }}', ISSUE: '${{ github.event.issue.number }}', [FREIO]: `\${{ vars.${FREIO} }}`,
    });
    assert.equal(valorNoPasso(passo('desbloquear', 'desbloquear'), 'run'), 'node "$NUCLEO/scripts/desbloquear.mjs" "$ISSUE"');
  });

  it('o decidir: portão (sempre), labels e preparo da obra (só se o portão mandar rodar) e o aviso do preparo', () => {
    const decidir = lista.get('decidir');
    assert.deepEqual(idsDosPassos(decidir), ['nucleo', null, null, 'portao', null, 'preparar', null]);
    assert.equal(valorNoPasso(passos(decidir).find(ehCheckout), 'ref'), '${{ github.event.repository.default_branch }}');
    assert.equal(valorNoPasso(passo('decidir', 'portao'), 'if'), null);
    assert.equal(valorNoPasso(passo('decidir', 'portao'), 'run'), 'node "$NUCLEO/scripts/autorizar.mjs" implementar');
    const [, , , , labels, , avisa] = passos(decidir);
    assert.equal(valorNoPasso(labels, 'if'), "steps.portao.outputs.rodar == 'true'");
    assert.equal(valorNoPasso(labels, 'continue-on-error'), 'true');
    assert.equal(valorNoPasso(labels, 'run'), 'node "$NUCLEO/scripts/labels.mjs"');
    assert.equal(valorNoPasso(passo('decidir', 'preparar'), 'if'), "steps.portao.outputs.rodar == 'true'");
    assert.equal(valorNoPasso(passo('decidir', 'preparar'), 'run'), 'node "$NUCLEO/scripts/preparar-obra.mjs" "$ISSUE"');
    assert.deepEqual(Object.fromEntries(envDe('decidir', 'preparar')), {
      GITHUB_TOKEN: '${{ github.token }}', ESTEIRA_CONFIG: '${{ steps.portao.outputs.config }}',
      ISSUE: '${{ steps.portao.outputs.issue }}',
    });
    assert.equal(valorNoPasso(avisa, 'if'), "steps.preparar.outputs.aviso != ''");
    assert.equal(entradasDoPasso(avisa).get('texto'), '${{ steps.preparar.outputs.aviso }}');
  });

  it('o Portão recebe o token, o contrato, o freio, a credencial e só o código da chave da App (ok, falta, formato)', () => {
    const env = envDe('decidir', 'portao');
    assert.deepEqual([...env.keys()], ['GITHUB_TOKEN', 'CHAMADOR', 'WORKFLOW_REF', FREIO, 'CREDENCIAL', 'CHAVE_APP']);
    assert.equal(env.get('CHAMADOR'), '${{ inputs.chamador }}');
    assert.equal(env.get('WORKFLOW_REF'), '${{ github.workflow_ref }}');
    assert.equal(env.get('CHAVE_APP'), "${{ secrets.ESTEIRA_APP_PRIVATE_KEY == '' && 'falta' || "
      + "(contains(secrets.ESTEIRA_APP_PRIVATE_KEY, '-----BEGIN') && contains(secrets.ESTEIRA_APP_PRIVATE_KEY, "
      + "'PRIVATE KEY-----')) && 'ok' || 'formato' }}");
  });

  it('a chave da App de envio: no portão só dentro da expressão, e o valor só no passo que gera o token', () => {
    const usos = texto.split('\n').filter((l) => l.includes('secrets.ESTEIRA_APP_PRIVATE_KEY'));
    assert.deepEqual(usos.map((l) => l.trim().replace(/:.*/s, '')), ['CHAVE_APP', 'private-key']);
    assert.ok(passo('decidir', 'portao').includes(usos[0]));
    assert.ok(passo('claude', 'app').includes(usos[1]));
  });

  it('o decidir passa adiante o que o claude e o concluir usam, com o app.id e o app.slug do config', () => {
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoJob(lista.get('decidir'), 'outputs'))), {
      seguir: '${{ steps.preparar.outputs.seguir }}',
      estado_mudou: '${{ steps.preparar.outputs.estado_mudou }}',
      motivo: '${{ steps.preparar.outputs.motivo }}',
      issue: '${{ steps.portao.outputs.issue }}',
      linha: '${{ steps.portao.outputs.linha }}',
      sha: '${{ steps.portao.outputs.sha }}',
      branch: '${{ steps.preparar.outputs.branch }}',
      base: '${{ steps.preparar.outputs.base }}',
      hash: '${{ steps.preparar.outputs.hash }}',
      config: '${{ steps.portao.outputs.config }}',
      node: '${{ steps.portao.outputs.node }}',
      modelo: '${{ steps.portao.outputs.modelo }}',
      canal: '${{ steps.portao.outputs.canal }}',
      app_id: '${{ steps.portao.outputs.app_id }}',
      app_slug: '${{ steps.portao.outputs.app_slug }}',
    });
  });

  it('o job claude: o commit conferido com o histórico, o preparo da obra e o isolamento obrigatório com o gancho', () => {
    const checkout = passos(lista.get('claude')).find(ehCheckout);
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ needs.decidir.outputs.sha }}');
    assert.equal(valorNoPasso(checkout, 'fetch-depth'), '0');
    assert.equal(valorNoPasso(checkout, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('claude', 'preparar'), 'run'), 'node "$NUCLEO/scripts/preparar-claude.mjs" implementar');
    assert.deepEqual([...envDe('claude', 'preparar').keys()],
      ['GITHUB_TOKEN', 'ESTEIRA_CONFIG', 'SHA', 'ISSUE', 'BRANCH', 'BASE', 'PROPOSTA_HASH', 'MODELO', FREIO]);
    assert.equal(envDe('claude', 'preparar').get('PROPOSTA_HASH'), '${{ needs.decidir.outputs.hash }}');
    const iso = passo('claude', 'isolamento');
    assert.equal(valorNoPasso(iso, 'if'), "steps.preparar.outputs.pronto == 'true'");
    assert.equal(valorNoPasso(iso, 'bwrap'), 'obrigatorio');
    assert.equal(valorNoPasso(iso, 'gancho'), 'sim');
  });

  it('B+: o token sai do action fixado, só com Contents de escrita, só neste repositório, e não é revogado no fim do job', () => {
    const app = passo('claude', 'app');
    // O SHA exato não fica aqui: o Dependabot troca o pin dos 3 workflows juntos (o mesmo em todos, no
    // repositorio.test.mjs), e o PR dele passa na CI sem mexer no teste.
    assert.match(valorNoPasso(app, 'uses'), /^actions\/create-github-app-token@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    assert.equal(valorNoPasso(app, 'if'), "steps.isolamento.outputs.pronto == 'true'");
    assert.equal(valorNoPasso(app, 'continue-on-error'), 'true');
    // Sem owner nem repositories: o token vale só para o repositório do job. O client-id recebe o App ID (o app_id):
    // o action aceita os dois, e a entrada app-id está obsoleta.
    assert.deepEqual(Object.fromEntries(entradasDoPasso(app)), {
      'client-id': '${{ needs.decidir.outputs.app_id }}',
      'private-key': '${{ secrets.ESTEIRA_APP_PRIVATE_KEY }}',
      'permission-contents': 'write',
      'skip-token-revoke': 'true',
    });
  });

  it('o token vai para o arquivo do gancho num passo que nunca falha; o Claude só roda com ele guardado', () => {
    const token = passo('claude', 'token');
    assert.equal(valorNoPasso(token, 'if'), "steps.isolamento.outputs.pronto == 'true'");
    assert.equal(valorNoPasso(token, 'shell'), SHELL_BLINDADO);
    assert.deepEqual(Object.fromEntries(envDe('claude', 'token')), {
      APP: '${{ steps.app.outcome }}', TOKEN: '${{ steps.app.outputs.token }}',
      SLUG: '${{ steps.app.outputs.app-slug }}', SLUG_CONFIG: '${{ needs.decidir.outputs.app_slug }}',
    });
    assert.doesNotMatch(corposRun(token.join('\n'))[0].corpo, /exit 1|exit "?\$/);
    assert.equal(valorNoPasso(passo('claude', 'claude'), 'if'), "steps.token.outputs.pronto == 'true'");
    assert.equal(paresDoBloco(chaveDoJob(lista.get('claude'), 'outputs')).get('preparo'),
      '${{ steps.preparar.outputs.motivo || steps.isolamento.outputs.motivo || steps.token.outputs.motivo }}');
  });

  it('a sessão do Claude não vê o config nem o token da App: só a branch, a base e o commit da obra', () => {
    const claude = passo('claude', 'claude');
    const env = Object.fromEntries(paresDoBloco(chaveDoPasso(claude, 'env')));
    assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('ESTEIRA_')), ['ESTEIRA_OBRA_BRANCH', 'ESTEIRA_OBRA_BASE', 'ESTEIRA_OBRA_SHA']);
    assert.equal(env.ESTEIRA_OBRA_BRANCH, '${{ needs.decidir.outputs.branch }}');
    assert.equal(env.ESTEIRA_OBRA_BASE, '${{ needs.decidir.outputs.base }}');
    assert.equal(env.ESTEIRA_OBRA_SHA, '${{ needs.decidir.outputs.sha }}');
    assert.equal(entradasDoPasso(claude).get('allowed_bots'), "'github-actions[bot]'");
    // Do passo do token, só o "pronto" no if; do passo da App e da chave, nada.
    const resto = claude.filter((l) => l.trim() !== "if: steps.token.outputs.pronto == 'true'");
    assert.equal(resto.length, claude.length - 1);
    assert.ok(!resto.some((l) => /steps\.(app|token)\.|ESTEIRA_APP_PRIVATE_KEY/.test(l)), 'o passo do Claude não vê o token da App');
  });

  it('revogar: sempre que o token saiu, apaga o arquivo e revoga com o cabeçalho pela entrada padrão, sem derrubar o passo', () => {
    const revogar = passo('claude', 'revogar');
    assert.equal(valorNoPasso(revogar, 'if'), "always() && steps.app.outcome == 'success'");
    assert.equal(valorNoPasso(revogar, 'shell'), SHELL_BLINDADO);
    assert.deepEqual(Object.fromEntries(envDe('claude', 'revogar')), { TOKEN: '${{ steps.app.outputs.token }}' });
    const { corpo } = corposRun(revogar.join('\n'))[0];
    assert.doesNotMatch(corpo, /exit 1/);
    assert.match(corpo, /printf 'Authorization: Bearer %s\\n' "\$TOKEN" \\\n\s+\| \/usr\/bin\/curl .*-H @-/);
    assert.doesNotMatch(corpo, /-H ["']Authorization|Bearer \$/, 'o token nunca vai na linha de comando do curl');
    // A home é gravável no isolamento: o curl não lê o ~/.curlrc (o -q só vale como primeiro argumento).
    assert.match(corpo, /\| \/usr\/bin\/curl -q -sS /);
  });

  it('o concluir: resultado, a base com o histórico, caminhos, PR e aviso; na falha, pausa e avisa, com o aviso de reserva', () => {
    const concluir = lista.get('concluir');
    assert.deepEqual(idsDosPassos(concluir), ['nucleo', null, 'resultado', null, 'caminhos', 'pr', null, 'pausar', null, null]);
    const env = envDe('concluir', 'resultado');
    assert.deepEqual([...env.keys()], ['FLUXO', 'ISSUE', 'DECIDIR', 'MOTIVO_DECIDIR', 'RESULTADO_JOB', 'CONCLUSAO', 'PREPARO',
      'ENVIO', 'ERRO_API', 'SUBTIPO', 'LIBERA', 'MODO', 'SAIDA']);
    assert.deepEqual(Object.fromEntries(env), {
      FLUXO: 'implementar', ISSUE: '${{ needs.decidir.outputs.issue }}', DECIDIR: '${{ needs.decidir.result }}',
      MOTIVO_DECIDIR: '${{ needs.decidir.outputs.motivo }}', RESULTADO_JOB: '${{ needs.claude.result }}',
      CONCLUSAO: '${{ needs.claude.outputs.conclusao }}', PREPARO: '${{ needs.claude.outputs.preparo }}',
      ENVIO: '${{ needs.claude.outputs.envio }}', ERRO_API: '${{ needs.claude.outputs.erro_api }}',
      SUBTIPO: '${{ needs.claude.outputs.subtipo }}', LIBERA: '${{ needs.claude.outputs.libera }}',
      MODO: '${{ needs.claude.outputs.modo }}', SAIDA: '${{ needs.claude.outputs.saida }}',
    });
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'caminhos')), {
      ESTEIRA_CONFIG: '${{ needs.decidir.outputs.config }}', SAIDA: '${{ needs.claude.outputs.saida }}',
      BASE: '${{ needs.decidir.outputs.base }}', BRANCH: '${{ needs.decidir.outputs.branch }}',
    });
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'pr')), {
      GITHUB_TOKEN: '${{ github.token }}', ESTEIRA_CONFIG: '${{ needs.decidir.outputs.config }}',
      SAIDA: '${{ needs.claude.outputs.saida }}', ISSUE: '${{ needs.decidir.outputs.issue }}',
      BRANCH: '${{ needs.decidir.outputs.branch }}',
    });
    const base = passos(concluir).find(ehCheckout);
    assert.equal(valorNoPasso(base, 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.equal(valorNoPasso(base, 'ref'), '${{ needs.decidir.outputs.base }}');
    assert.equal(valorNoPasso(base, 'fetch-depth'), '0');
    assert.equal(valorNoPasso(base, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('concluir', 'caminhos'), 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.equal(valorNoPasso(passo('concluir', 'caminhos'), 'run'), 'node "$NUCLEO/scripts/caminhos.mjs" "$BASE" "$BRANCH"');
    assert.equal(valorNoPasso(passo('concluir', 'pr'), 'if'), "steps.caminhos.outcome == 'success'");
    assert.equal(valorNoPasso(passo('concluir', 'pr'), 'run'), 'node "$NUCLEO/scripts/abrir-pr.mjs"');
    assert.equal(valorNoPasso(passo('concluir', 'pausar'), 'if'),
      "always() && (steps.resultado.outputs.rodou != 'true' || steps.pr.outcome != 'success')");
    assert.equal(valorNoPasso(passo('concluir', 'pausar'), 'run'), 'node "$NUCLEO/scripts/pausar.mjs" "$ISSUE" implementar "$MOTIVO"');
    assert.equal(envDe('concluir', 'pausar').get('MOTIVO'), "${{ steps.resultado.outputs.rodou != 'true' && steps.resultado.outputs.motivo"
      + " || steps.caminhos.outputs.motivo || steps.pr.outputs.motivo || 'erro inesperado na obra' }}");
  });

  it('os avisos: o do preparo no decidir; no concluir, o do PR, o da pausa e o de reserva', () => {
    const doDecidir = passos(lista.get('decidir')).filter(usaAvisar);
    assert.deepEqual(doDecidir.map((p) => entradasDoPasso(p).get('texto')), ['${{ steps.preparar.outputs.aviso }}']);
    const avisos = passos(lista.get('concluir')).filter(usaAvisar);
    assert.deepEqual(avisos.map((p) => valorNoPasso(p, 'name')), ['Avisa', 'Avisa a pausa', 'Avisa que nem a pausa deu certo']);
    assert.deepEqual(avisos.map((p) => valorNoPasso(p, 'if')), ["steps.pr.outputs.aviso != ''",
      "always() && steps.pausar.outputs.aviso != ''", "always() && steps.pausar.outcome == 'failure'"]);
    // O texto de cada aviso sai de um script do núcleo; o de reserva é fixo, com a linha da issue e o link do run.
    assert.deepEqual(avisos.map((p) => entradasDoPasso(p).get('texto')),
      ['${{ steps.pr.outputs.aviso }}', '${{ steps.pausar.outputs.aviso }}', '|-']);
    const reserva = avisos[2].map((l) => l.trim());
    const iTexto = reserva.indexOf('texto: |-');
    assert.deepEqual(reserva.slice(iTexto + 1, iTexto + 3), ['${{ needs.decidir.outputs.linha }}',
      'A obra falhou e não consegui registrar a pausa na issue. Veja: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}']);
    for (const nome of ['desbloquear', 'claude']) assert.ok(!passos(lista.get(nome)).some(usaAvisar), nome);
  });

  it('Node: o do núcleo no desbloquear, no decidir e no concluir; o stack.node (saída node do decidir) no claude', () => {
    const versoes = Object.fromEntries([...lista].map(([nome, linhas]) => [
      nome, passos(linhas).filter(ehSetupNode).map((p) => valorNoPasso(p, 'node-version')),
    ]));
    assert.deepEqual(versoes, {
      desbloquear: [NODE_DO_NUCLEO], decidir: [NODE_DO_NUCLEO], claude: ['${{ needs.decidir.outputs.node }}'], concluir: [NODE_DO_NUCLEO],
    });
  });

  it('os passos que leem o config: o preparo da obra, o do Claude, os caminhos e o PR', () => {
    const leem = [...lista].flatMap(([nome, linhas]) => passos(linhas)
      .filter((p) => scriptsDoPasso(p).some((s) => LEEM_O_CONFIG.includes(s)))
      .map((p) => `${nome}/${valorNoPasso(p, 'id')}`));
    assert.deepEqual(leem, ['decidir/preparar', 'claude/preparar', 'concluir/caminhos', 'concluir/pr']);
    for (const [nome, id] of [['claude', 'preparar'], ['concluir', 'caminhos'], ['concluir', 'pr']]) {
      assert.equal(envDe(nome, id).get('ESTEIRA_CONFIG'), '${{ needs.decidir.outputs.config }}', `${nome}/${id}`);
    }
  });
});

describe('esteira-corrigir-ci.yml', () => {
  const texto = ler('.github/workflows/esteira-corrigir-ci.yml');
  const lista = jobs(texto);
  const passo = (job, id) => passoPorId(lista.get(job), id);
  const envDe = (job, id) => paresDoBloco(chaveDoPasso(passo(job, id), 'env'));
  const seDoJob = (job) => (chaveDoJob(lista.get(job), 'if') ?? [''])[0].replace(/^\s*if:\s*/, '');
  const implementar = jobs(ler('.github/workflows/esteira-implementar.yml'));

  it('três jobs, com as permissões do desenho: leitura no decidir e no claude, escrita em issue e PR só no concluir', () => {
    assert.deepEqual([...lista.keys()], ['decidir', 'claude', 'concluir']);
    assert.deepEqual(permissoesDoJob(lista.get('decidir')), { contents: 'read', issues: 'read', 'pull-requests': 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('claude')), { contents: 'read', actions: 'read', 'pull-requests': 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('concluir')), { contents: 'read', issues: 'write', 'pull-requests': 'write' });
  });

  it('o claude só roda quando o portão manda corrigir; o concluir também roda para só avisar de novo', () => {
    assert.equal(seDoJob('decidir'), '');
    assert.equal(seDoJob('claude'), "needs.decidir.outputs.rodar == 'true'");
    assert.equal(seDoJob('concluir'),
      "always() && (needs.decidir.outputs.rodar == 'true' || needs.decidir.outputs.acao == 'avisar_de_novo')");
    assert.deepEqual(needsDoJob(lista.get('decidir')), []);
    assert.deepEqual(needsDoJob(lista.get('claude')), ['decidir']);
    assert.deepEqual(needsDoJob(lista.get('concluir')), ['decidir', 'claude']);
  });

  it('o decidir é só o portão do corrigir-ci, com as mesmas entradas do portão do implementar', () => {
    const decidir = lista.get('decidir');
    assert.deepEqual(idsDosPassos(decidir), ['nucleo', null, null, 'portao']);
    const checkout = passos(decidir).find(ehCheckout);
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ github.event.repository.default_branch }}');
    assert.equal(valorNoPasso(checkout, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('decidir', 'portao'), 'if'), null);
    assert.equal(valorNoPasso(passo('decidir', 'portao'), 'run'), 'node "$NUCLEO/scripts/autorizar.mjs" corrigir-ci');
    const doImplementar = paresDoBloco(chaveDoPasso(passoPorId(implementar.get('decidir'), 'portao'), 'env'));
    assert.deepEqual([...envDe('decidir', 'portao')], [...doImplementar]);
  });

  it('a chave da App de envio: no portão só dentro da expressão, e o valor só no passo que gera o token', () => {
    const usos = texto.split('\n').filter((l) => l.includes('secrets.ESTEIRA_APP_PRIVATE_KEY'));
    assert.deepEqual(usos.map((l) => l.trim().replace(/:.*/s, '')), ['CHAVE_APP', 'private-key']);
    assert.ok(passo('decidir', 'portao').includes(usos[0]));
    assert.ok(passo('claude', 'app').includes(usos[1]));
  });

  it('o decidir passa adiante o commit e o run da CI, o PR, a branch, a base e o que vem do config', () => {
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoJob(lista.get('decidir'), 'outputs'))), Object.fromEntries(
      ['rodar', 'acao', 'motivo', 'issue', 'pr', 'linha', 'sha', 'run_id', 'branch', 'base', 'config', 'node', 'modelo', 'canal',
        'app_id', 'app_slug'].map((nome) => [nome, `\${{ steps.portao.outputs.${nome} }}`]),
    ));
  });

  it('o job claude: o commit da CI com o histórico, o preparo do corrigir-ci e o isolamento com o trailer da correção', () => {
    const checkout = passos(lista.get('claude')).find(ehCheckout);
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ needs.decidir.outputs.sha }}');
    assert.equal(valorNoPasso(checkout, 'fetch-depth'), '0');
    assert.equal(valorNoPasso(checkout, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('claude', 'preparar'), 'run'), 'node "$NUCLEO/scripts/preparar-claude.mjs" corrigir-ci');
    assert.deepEqual(Object.fromEntries(envDe('claude', 'preparar')), {
      GITHUB_TOKEN: '${{ github.token }}', ESTEIRA_CONFIG: '${{ needs.decidir.outputs.config }}',
      SHA: '${{ needs.decidir.outputs.sha }}', PR: '${{ needs.decidir.outputs.pr }}', BRANCH: '${{ needs.decidir.outputs.branch }}',
      BASE: '${{ needs.decidir.outputs.base }}', RUN_ID: '${{ needs.decidir.outputs.run_id }}',
      MODELO: '${{ needs.decidir.outputs.modelo }}', [FREIO]: `\${{ vars.${FREIO} }}`,
    });
    const iso = passo('claude', 'isolamento');
    assert.equal(valorNoPasso(iso, 'if'), "steps.preparar.outputs.pronto == 'true'");
    assert.deepEqual(Object.fromEntries(entradasDoPasso(iso)), { bwrap: 'obrigatorio', gancho: 'sim', trailer: "'Esteira-Correcao: ci'" });
    // O trailer que o hook põe é o que o portão lê no topo para só avisar de novo (sem correção em ciclo).
    assert.ok(TRAILER_CI.test(valorNoPasso(iso, 'trailer').slice(1, -1)));
  });

  it('o Claude: só com o token da App guardado, vendo só a branch, a base e o commit, e aceitando o bot da App do config', () => {
    const claude = passo('claude', 'claude');
    assert.equal(valorNoPasso(claude, 'if'), "steps.token.outputs.pronto == 'true'");
    assert.equal(valorNoPasso(claude, 'timeout-minutes'), '30');
    assert.deepEqual(Object.fromEntries(envDe('claude', 'claude')), {
      CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: "'1'", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "'1'",
      CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "'1'", ESTEIRA_OBRA_BRANCH: '${{ needs.decidir.outputs.branch }}',
      ESTEIRA_OBRA_BASE: '${{ needs.decidir.outputs.base }}', ESTEIRA_OBRA_SHA: '${{ needs.decidir.outputs.sha }}',
    });
    assert.deepEqual(Object.fromEntries(entradasDoPasso(claude)), {
      claude_code_oauth_token: '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}', github_token: '${{ github.token }}',
      allowed_bots: '${{ needs.decidir.outputs.app_slug }}[bot]', prompt: '${{ steps.preparar.outputs.prompt }}',
      claude_args: '${{ steps.preparar.outputs.claude_args }}',
    });
  });

  it('as saídas do job claude: as do implementar, menos a saída estruturada (a correção não tem: o resultado é o commit)', () => {
    const doImplementar = Object.fromEntries(paresDoBloco(chaveDoJob(implementar.get('claude'), 'outputs')));
    delete doImplementar.saida;
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoJob(lista.get('claude'), 'outputs'))), doImplementar);
  });

  it('o concluir: de novo só comenta; senão resultado, a base com o histórico, os commits novos e o comentário; na falha, pausa no PR', () => {
    const concluir = lista.get('concluir');
    assert.deepEqual(idsDosPassos(concluir),
      ['nucleo', null, 'de_novo', 'resultado', null, 'caminhos', 'corrigi', null, 'pausar', null, null]);
    assert.equal(valorNoPasso(passo('concluir', 'de_novo'), 'if'), "needs.decidir.outputs.acao == 'avisar_de_novo'");
    assert.equal(valorNoPasso(passo('concluir', 'de_novo'), 'run'), 'node "$NUCLEO/scripts/ci.mjs" de-novo');
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'de_novo')), {
      GITHUB_TOKEN: '${{ github.token }}', PR: '${{ needs.decidir.outputs.pr }}', RUN_URL: '${{ github.event.workflow_run.html_url }}',
    });
    assert.equal(valorNoPasso(passo('concluir', 'resultado'), 'if'), "needs.decidir.outputs.acao != 'avisar_de_novo'");
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'resultado')), {
      FLUXO: 'corrigir-ci', ISSUE: '${{ needs.decidir.outputs.issue }}', DECIDIR: '${{ needs.decidir.result }}',
      MOTIVO_DECIDIR: '${{ needs.decidir.outputs.motivo }}', RESULTADO_JOB: '${{ needs.claude.result }}',
      CONCLUSAO: '${{ needs.claude.outputs.conclusao }}', PREPARO: '${{ needs.claude.outputs.preparo }}',
      ENVIO: '${{ needs.claude.outputs.envio }}', ERRO_API: '${{ needs.claude.outputs.erro_api }}',
      SUBTIPO: '${{ needs.claude.outputs.subtipo }}', LIBERA: '${{ needs.claude.outputs.libera }}',
      MODO: '${{ needs.claude.outputs.modo }}',
    });
    const base = passos(concluir).find(ehCheckout);
    assert.equal(valorNoPasso(base, 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.equal(valorNoPasso(base, 'ref'), '${{ needs.decidir.outputs.base }}');
    assert.equal(valorNoPasso(base, 'fetch-depth'), '0');
    assert.equal(valorNoPasso(base, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('concluir', 'caminhos'), 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.equal(valorNoPasso(passo('concluir', 'caminhos'), 'run'), 'node "$NUCLEO/scripts/caminhos.mjs" "$BASE" "$BRANCH" "$DESDE"');
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'caminhos')), {
      ESTEIRA_CONFIG: '${{ needs.decidir.outputs.config }}', BASE: '${{ needs.decidir.outputs.base }}',
      BRANCH: '${{ needs.decidir.outputs.branch }}', DESDE: '${{ needs.decidir.outputs.sha }}',
    });
    assert.equal(valorNoPasso(passo('concluir', 'corrigi'), 'if'), "steps.caminhos.outcome == 'success'");
    assert.equal(valorNoPasso(passo('concluir', 'corrigi'), 'run'), 'node "$NUCLEO/scripts/ci.mjs" corrigi');
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'corrigi')), {
      GITHUB_TOKEN: '${{ github.token }}', PR: '${{ needs.decidir.outputs.pr }}', RUN_URL: '${{ github.event.workflow_run.html_url }}',
      HEAD_SHA: '${{ needs.decidir.outputs.sha }}',
    });
    assert.equal(valorNoPasso(passo('concluir', 'pausar'), 'if'), "always() && needs.decidir.outputs.acao != 'avisar_de_novo' && "
      + "(steps.resultado.outputs.rodou != 'true' || steps.corrigi.outcome != 'success')");
    assert.equal(valorNoPasso(passo('concluir', 'pausar'), 'run'), 'node "$NUCLEO/scripts/pausar.mjs" "$PR" corrigir-ci "$MOTIVO"');
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'pausar')), {
      GITHUB_TOKEN: '${{ github.token }}', PR: '${{ needs.decidir.outputs.pr }}',
      MOTIVO: "${{ steps.resultado.outputs.rodou != 'true' && steps.resultado.outputs.motivo || steps.caminhos.outputs.motivo"
        + " || 'erro inesperado na correção da CI' }}",
    });
  });

  it('os avisos, só no concluir: o do comentário (de novo ou corrigi), o da pausa e o de reserva', () => {
    for (const nome of ['decidir', 'claude']) assert.ok(!passos(lista.get(nome)).some(usaAvisar), nome);
    const avisos = passos(lista.get('concluir')).filter(usaAvisar);
    assert.deepEqual(avisos.map((p) => valorNoPasso(p, 'if')), ["steps.de_novo.outputs.aviso != '' || steps.corrigi.outputs.aviso != ''",
      "always() && steps.pausar.outputs.aviso != ''", "always() && (steps.pausar.outcome == 'failure' || steps.de_novo.outcome == 'failure')"]);
    assert.deepEqual(avisos.map((p) => entradasDoPasso(p).get('texto')),
      ['${{ steps.de_novo.outputs.aviso || steps.corrigi.outputs.aviso }}', '${{ steps.pausar.outputs.aviso }}', '|-']);
    const reserva = avisos[2].map((l) => l.trim());
    const iTexto = reserva.indexOf('texto: |-');
    assert.deepEqual(reserva.slice(iTexto + 1, iTexto + 3), ['${{ needs.decidir.outputs.linha }}',
      'A correção da CI falhou e não consegui comentar no PR. Veja: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}']);
  });

  it('Node: o do núcleo no decidir e no concluir; o stack.node (saída node do decidir) no claude', () => {
    const versoes = Object.fromEntries([...lista].map(([nome, linhas]) => [
      nome, passos(linhas).filter(ehSetupNode).map((p) => valorNoPasso(p, 'node-version')),
    ]));
    assert.deepEqual(versoes, { decidir: [NODE_DO_NUCLEO], claude: ['${{ needs.decidir.outputs.node }}'], concluir: [NODE_DO_NUCLEO] });
  });

  it('os passos que leem o config: o preparo do Claude e os caminhos', () => {
    const leem = [...lista].flatMap(([nome, linhas]) => passos(linhas)
      .filter((p) => scriptsDoPasso(p).some((s) => LEEM_O_CONFIG.includes(s)))
      .map((p) => `${nome}/${valorNoPasso(p, 'id')}`));
    assert.deepEqual(leem, ['claude/preparar', 'concluir/caminhos']);
    for (const [nome, id] of [['claude', 'preparar'], ['concluir', 'caminhos']]) {
      assert.equal(envDe(nome, id).get('ESTEIRA_CONFIG'), '${{ needs.decidir.outputs.config }}', `${nome}/${id}`);
    }
  });
});

describe('esteira-ajustar.yml', () => {
  const texto = ler('.github/workflows/esteira-ajustar.yml');
  const lista = jobs(texto);
  const passo = (job, id) => passoPorId(lista.get(job), id);
  const envDe = (job, id) => paresDoBloco(chaveDoPasso(passo(job, id), 'env'));
  const seDoJob = (job) => (chaveDoJob(lista.get(job), 'if') ?? [''])[0].replace(/^\s*if:\s*/, '');
  const implementar = jobs(ler('.github/workflows/esteira-implementar.yml'));

  it('três jobs, com as permissões do desenho: leitura no decidir e no claude, escrita em issue e PR só no concluir', () => {
    assert.deepEqual([...lista.keys()], ['decidir', 'claude', 'concluir']);
    assert.deepEqual(permissoesDoJob(lista.get('decidir')), { contents: 'read', issues: 'read', 'pull-requests': 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('claude')), { contents: 'read', issues: 'read', 'pull-requests': 'read' });
    assert.deepEqual(permissoesDoJob(lista.get('concluir')), { contents: 'read', issues: 'write', 'pull-requests': 'write' });
  });

  it('o claude e o concluir só rodam quando o portão manda ajustar', () => {
    assert.equal(seDoJob('decidir'), '');
    assert.equal(seDoJob('claude'), "needs.decidir.outputs.rodar == 'true'");
    assert.equal(seDoJob('concluir'), "always() && needs.decidir.outputs.rodar == 'true'");
    assert.deepEqual(needsDoJob(lista.get('decidir')), []);
    assert.deepEqual(needsDoJob(lista.get('claude')), ['decidir']);
    assert.deepEqual(needsDoJob(lista.get('concluir')), ['decidir', 'claude']);
  });

  it('o decidir é só o portão do ajustar, com as mesmas entradas do portão do implementar (sem histórico: a conferência dos caminhos é do preparo)', () => {
    const decidir = lista.get('decidir');
    assert.deepEqual(idsDosPassos(decidir), ['nucleo', null, null, 'portao']);
    const checkout = passos(decidir).find(ehCheckout);
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ github.event.repository.default_branch }}');
    assert.equal(valorNoPasso(checkout, 'fetch-depth'), null);
    assert.equal(valorNoPasso(checkout, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('decidir', 'portao'), 'if'), null);
    assert.equal(valorNoPasso(passo('decidir', 'portao'), 'run'), 'node "$NUCLEO/scripts/autorizar.mjs" ajustar');
    const doImplementar = paresDoBloco(chaveDoPasso(passoPorId(implementar.get('decidir'), 'portao'), 'env'));
    assert.deepEqual([...envDe('decidir', 'portao')], [...doImplementar]);
  });

  it('a chave da App de envio: no portão só dentro da expressão, e o valor só no passo que gera o token', () => {
    const usos = texto.split('\n').filter((l) => l.includes('secrets.ESTEIRA_APP_PRIVATE_KEY'));
    assert.deepEqual(usos.map((l) => l.trim().replace(/:.*/s, '')), ['CHAVE_APP', 'private-key']);
    assert.ok(passo('decidir', 'portao').includes(usos[0]));
    assert.ok(passo('claude', 'app').includes(usos[1]));
  });

  it('o decidir passa adiante onde, o PR, a issue, o topo do PR, a branch, a base e o que vem do config', () => {
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoJob(lista.get('decidir'), 'outputs'))), Object.fromEntries(
      ['rodar', 'acao', 'motivo', 'onde', 'issue', 'pr', 'linha', 'sha', 'branch', 'base', 'config', 'node', 'modelo', 'canal',
        'app_id', 'app_slug'].map((nome) => [nome, `\${{ steps.portao.outputs.${nome} }}`]),
    ));
  });

  it('o job claude: o topo do PR com o histórico, o preparo do ajustar e o isolamento sem trailer', () => {
    const checkout = passos(lista.get('claude')).find(ehCheckout);
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ needs.decidir.outputs.sha }}');
    assert.equal(valorNoPasso(checkout, 'fetch-depth'), '0');
    assert.equal(valorNoPasso(checkout, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('claude', 'preparar'), 'run'), 'node "$NUCLEO/scripts/preparar-claude.mjs" ajustar');
    assert.deepEqual(Object.fromEntries(envDe('claude', 'preparar')), {
      GITHUB_TOKEN: '${{ github.token }}', ESTEIRA_CONFIG: '${{ needs.decidir.outputs.config }}',
      SHA: '${{ needs.decidir.outputs.sha }}', ONDE: '${{ needs.decidir.outputs.onde }}', PR: '${{ needs.decidir.outputs.pr }}',
      ISSUE: '${{ needs.decidir.outputs.issue }}', BRANCH: '${{ needs.decidir.outputs.branch }}',
      BASE: '${{ needs.decidir.outputs.base }}', MODELO: '${{ needs.decidir.outputs.modelo }}', [FREIO]: `\${{ vars.${FREIO} }}`,
    });
    // O pedido é o texto do evento (o GITHUB_EVENT_PATH do runner): nenhum passo o recebe por expressão.
    assert.doesNotMatch(texto, /github\.event\.comment/);
    const iso = passo('claude', 'isolamento');
    assert.equal(valorNoPasso(iso, 'if'), "steps.preparar.outputs.pronto == 'true'");
    assert.deepEqual(Object.fromEntries(entradasDoPasso(iso)), { bwrap: 'obrigatorio', gancho: 'sim' });
  });

  it('o Claude: só com o token da App guardado, vendo só a branch, a base e o commit, e com o bot da App (pelo push do gancho)', () => {
    const claude = passo('claude', 'claude');
    assert.equal(valorNoPasso(claude, 'if'), "steps.token.outputs.pronto == 'true'");
    assert.equal(valorNoPasso(claude, 'timeout-minutes'), '35');
    assert.deepEqual(Object.fromEntries(envDe('claude', 'claude')), {
      CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: "'1'", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "'1'",
      CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "'1'", ESTEIRA_OBRA_BRANCH: '${{ needs.decidir.outputs.branch }}',
      ESTEIRA_OBRA_BASE: '${{ needs.decidir.outputs.base }}', ESTEIRA_OBRA_SHA: '${{ needs.decidir.outputs.sha }}',
    });
    assert.deepEqual(Object.fromEntries(entradasDoPasso(claude)), {
      claude_code_oauth_token: '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}', github_token: '${{ github.token }}',
      allowed_bots: '${{ needs.decidir.outputs.app_slug }}[bot]', prompt: '${{ steps.preparar.outputs.prompt }}',
      claude_args: '${{ steps.preparar.outputs.claude_args }}',
    });
  });

  it('as saídas do job claude: as do implementar, com a saída estruturada (o resumo e os testes do ajuste)', () => {
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoJob(lista.get('claude'), 'outputs'))),
      Object.fromEntries(paresDoBloco(chaveDoJob(implementar.get('claude'), 'outputs'))));
  });

  it('o concluir: resultado, a base com o histórico, os caminhos desde o topo lido e o comentário onde foi o pedido; na falha, a pausa ali', () => {
    const concluir = lista.get('concluir');
    assert.deepEqual(idsDosPassos(concluir), ['nucleo', null, 'resultado', null, 'caminhos', 'ajuste', null, 'pausar', null, null]);
    assert.equal(valorNoPasso(passo('concluir', 'resultado'), 'if'), null);
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'resultado')), {
      FLUXO: 'ajustar', ISSUE: '${{ needs.decidir.outputs.issue }}', DECIDIR: '${{ needs.decidir.result }}',
      MOTIVO_DECIDIR: '${{ needs.decidir.outputs.motivo }}', RESULTADO_JOB: '${{ needs.claude.result }}',
      CONCLUSAO: '${{ needs.claude.outputs.conclusao }}', PREPARO: '${{ needs.claude.outputs.preparo }}',
      ENVIO: '${{ needs.claude.outputs.envio }}', ERRO_API: '${{ needs.claude.outputs.erro_api }}',
      SUBTIPO: '${{ needs.claude.outputs.subtipo }}', LIBERA: '${{ needs.claude.outputs.libera }}',
      MODO: '${{ needs.claude.outputs.modo }}', SAIDA: '${{ needs.claude.outputs.saida }}',
    });
    const base = passos(concluir).find(ehCheckout);
    assert.equal(valorNoPasso(base, 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.equal(valorNoPasso(base, 'ref'), '${{ needs.decidir.outputs.base }}');
    assert.equal(valorNoPasso(base, 'fetch-depth'), '0');
    assert.equal(valorNoPasso(base, 'persist-credentials'), 'false');
    assert.equal(valorNoPasso(passo('concluir', 'caminhos'), 'if'), "steps.resultado.outputs.rodou == 'true'");
    assert.equal(valorNoPasso(passo('concluir', 'caminhos'), 'run'), 'node "$NUCLEO/scripts/caminhos.mjs" "$BASE" "$BRANCH" "$DESDE"');
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'caminhos')), {
      ESTEIRA_CONFIG: '${{ needs.decidir.outputs.config }}', SAIDA: '${{ needs.claude.outputs.saida }}',
      BASE: '${{ needs.decidir.outputs.base }}', BRANCH: '${{ needs.decidir.outputs.branch }}',
      DESDE: '${{ needs.decidir.outputs.sha }}',
    });
    assert.equal(valorNoPasso(passo('concluir', 'ajuste'), 'if'), "steps.caminhos.outcome == 'success'");
    assert.equal(valorNoPasso(passo('concluir', 'ajuste'), 'run'), 'node "$NUCLEO/scripts/ajuste.mjs"');
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'ajuste')), {
      GITHUB_TOKEN: '${{ github.token }}', ONDE: '${{ needs.decidir.outputs.onde }}', PR: '${{ needs.decidir.outputs.pr }}',
      ISSUE: '${{ needs.decidir.outputs.issue }}', SHA_ANTES: '${{ needs.decidir.outputs.sha }}',
      SAIDA: '${{ needs.claude.outputs.saida }}',
    });
    assert.equal(valorNoPasso(passo('concluir', 'pausar'), 'if'),
      "always() && (steps.resultado.outputs.rodou != 'true' || steps.ajuste.outcome != 'success')");
    assert.equal(valorNoPasso(passo('concluir', 'pausar'), 'run'), 'node "$NUCLEO/scripts/pausar.mjs" "$NUMERO" ajustar "$MOTIVO"');
    // A pausa fica onde o pedido foi feito: na issue (o número da issue, com ONDE=issue) ou no PR.
    assert.deepEqual(Object.fromEntries(envDe('concluir', 'pausar')), {
      GITHUB_TOKEN: '${{ github.token }}', ONDE: '${{ needs.decidir.outputs.onde }}',
      NUMERO: "${{ needs.decidir.outputs.onde == 'issue' && needs.decidir.outputs.issue || needs.decidir.outputs.pr }}",
      MOTIVO: "${{ steps.resultado.outputs.rodou != 'true' && steps.resultado.outputs.motivo || steps.caminhos.outputs.motivo"
        + " || steps.ajuste.outputs.motivo || 'erro inesperado no ajuste' }}",
    });
  });

  it('os avisos, só no concluir: o do ajuste, o da pausa e o de reserva', () => {
    for (const nome of ['decidir', 'claude']) assert.ok(!passos(lista.get(nome)).some(usaAvisar), nome);
    const avisos = passos(lista.get('concluir')).filter(usaAvisar);
    assert.deepEqual(avisos.map((p) => valorNoPasso(p, 'if')), ["steps.ajuste.outputs.aviso != ''",
      "always() && steps.pausar.outputs.aviso != ''", "always() && steps.pausar.outcome == 'failure'"]);
    assert.deepEqual(avisos.map((p) => entradasDoPasso(p).get('texto')),
      ['${{ steps.ajuste.outputs.aviso }}', '${{ steps.pausar.outputs.aviso }}', '|-']);
    const reserva = avisos[2].map((l) => l.trim());
    const iTexto = reserva.indexOf('texto: |-');
    assert.deepEqual(reserva.slice(iTexto + 1, iTexto + 3), ['${{ needs.decidir.outputs.linha }}',
      'O ajuste falhou e não consegui registrar a pausa. Veja: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}']);
  });

  it('Node: o do núcleo no decidir e no concluir; o stack.node (saída node do decidir) no claude', () => {
    const versoes = Object.fromEntries([...lista].map(([nome, linhas]) => [
      nome, passos(linhas).filter(ehSetupNode).map((p) => valorNoPasso(p, 'node-version')),
    ]));
    assert.deepEqual(versoes, { decidir: [NODE_DO_NUCLEO], claude: ['${{ needs.decidir.outputs.node }}'], concluir: [NODE_DO_NUCLEO] });
  });

  it('os passos que leem o config: o preparo do Claude e os caminhos', () => {
    const leem = [...lista].flatMap(([nome, linhas]) => passos(linhas)
      .filter((p) => scriptsDoPasso(p).some((s) => LEEM_O_CONFIG.includes(s)))
      .map((p) => `${nome}/${valorNoPasso(p, 'id')}`));
    assert.deepEqual(leem, ['claude/preparar', 'concluir/caminhos']);
    for (const [nome, id] of [['claude', 'preparar'], ['concluir', 'caminhos']]) {
      assert.equal(envDe(nome, id).get('ESTEIRA_CONFIG'), '${{ needs.decidir.outputs.config }}', `${nome}/${id}`);
    }
  });
});

describe('esteira-guarda.yml', () => {
  const texto = ler('.github/workflows/esteira-guarda.yml');
  const lista = jobs(texto);
  const guarda = lista.get('guarda');

  it('um job só, sem Claude e sem App: lê os commits e abre a issue de alerta', () => {
    assert.deepEqual([...lista.keys()], ['guarda']);
    assert.deepEqual(permissoesDoJob(guarda), { contents: 'read', issues: 'write', 'pull-requests': 'read' });
    assert.doesNotMatch(texto, /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|ESTEIRA_APP_PRIVATE_KEY|claude-code-action|create-github-app-token/);
  });

  it('os passos: núcleo, o config de antes do push (sem derrubar a guarda), Node, labels, a guarda e o aviso', () => {
    assert.deepEqual(idsDosPassos(guarda), ['nucleo', null, null, null, 'guarda', null]);
    const [, antes, node, labels, , avisa] = passos(guarda);
    assert.equal(valorNoPasso(antes, 'if'), "github.event.before != '0000000000000000000000000000000000000000'");
    assert.equal(valorNoPasso(antes, 'continue-on-error'), 'true');
    assert.equal(valorNoPasso(antes, 'ref'), '${{ github.event.before }}');
    assert.equal(valorNoPasso(antes, 'persist-credentials'), 'false');
    assert.ok(ehCheckout(antes));
    assert.equal(valorNoPasso(node, 'node-version'), NODE_DO_NUCLEO);
    assert.equal(valorNoPasso(labels, 'if'), null);
    assert.equal(valorNoPasso(labels, 'continue-on-error'), 'true');
    assert.equal(valorNoPasso(labels, 'run'), 'node "$NUCLEO/scripts/labels.mjs"');
    assert.equal(valorNoPasso(avisa, 'if'), "steps.guarda.outputs.aviso != ''");
    assert.equal(entradasDoPasso(avisa).get('texto'), '${{ steps.guarda.outputs.aviso }}');
  });

  it('a guarda recebe só o token e o freio, e roda o guarda-main.mjs, sempre', () => {
    const passo = passoPorId(guarda, 'guarda');
    assert.equal(valorNoPasso(passo, 'if'), null);
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoPasso(passo, 'env'))),
      { GITHUB_TOKEN: '${{ github.token }}', [FREIO]: `\${{ vars.${FREIO} }}` });
    assert.equal(valorNoPasso(passo, 'run'), 'node "$NUCLEO/scripts/guarda-main.mjs"');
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
