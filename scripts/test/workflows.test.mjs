// Invariantes dos workflows reutilizáveis do núcleo (esteira-*.yml): só workflow_call, segredos declarados, a
// credencial do Claude só no job claude (e na expressão do decidir), nenhum id-token, fila só no chamador, todo job
// começando pelo localizar, e as referências entre passos e jobs batendo.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chaveDoJob,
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

const EXPRESSAO_CREDENCIAL = "CREDENCIAL: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN == '' && 'falta' || "
  + "(contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, fromJSON('\"\\n\"')) || contains(secrets.CLAUDE_CODE_OAUTH_TOKEN, "
  + "fromJSON('\"\\r\"'))) && 'quebra' || 'ok' }}";

const ACTION_CLAUDE = /^anthropics\/claude-code-action@/;

const DO_NUCLEO = workflows().filter((w) => /\/esteira-[a-z-]+\.yml$/.test(w));

/** Os ids de passo de um job, na ordem. */
const idsDosPassos = (linhas) => passos(linhas).map((p) => valorNoPasso(p, 'id'));

/** Um passo de um job pelo id. */
const passoPorId = (linhas, id) => passos(linhas).find((p) => valorNoPasso(p, 'id') === id);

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

      it('o job claude: checkout pelo SHA do decidir, preparo, isolamento, Claude e o passo final, nesta ordem', () => {
        const claude = lista.get('claude');
        assert.deepEqual(idsDosPassos(claude).filter(Boolean), ['nucleo', 'preparar', 'isolamento', 'claude', 'fim']);
        const checkout = passos(claude).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
        assert.equal(valorNoPasso(checkout, 'ref'), '${{ needs.decidir.outputs.sha }}');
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

      it('os avisos só pela ação avisar, com os segredos de aviso em with:', () => {
        for (const [nome, linhas] of lista) {
          for (const l of linhas.filter((x) => /secrets\.TELEGRAM_/.test(x))) {
            assert.match(l.trim(), /^(token: \$\{\{ secrets\.TELEGRAM_BOT_TOKEN \}\}|chat: \$\{\{ secrets\.TELEGRAM_CHAT_ID \}\})$/, nome);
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

  it('o decidir baixa a branch padrão e chama o portão da triagem com contrato e credencial', () => {
    const decidir = lista.get('decidir');
    const checkout = passos(decidir).find((p) => /^actions\/checkout@/.test(valorNoPasso(p, 'uses') ?? ''));
    assert.equal(valorNoPasso(checkout, 'ref'), '${{ github.event.repository.default_branch }}');
    const portao = passoPorId(decidir, 'portao').join('\n');
    assert.match(portao, /run: node "\$NUCLEO\/scripts\/autorizar\.mjs" triagem$/m);
    assert.match(portao, /CHAMADOR: \$\{\{ inputs\.chamador \}\}/);
    assert.match(portao, /WORKFLOW_REF: \$\{\{ github\.workflow_ref \}\}/);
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
});
