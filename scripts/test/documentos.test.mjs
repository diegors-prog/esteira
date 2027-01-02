// Os documentos da raiz (README, INSTALAR, SEGURANCA, CONTRATO e CHANGELOG) contra o código. Não confere a prosa:
// confere o que ficaria errado em silêncio quando o código muda. Cada valor fixo que um documento cita vem das
// constantes do núcleo, dos workflows ou dos modelos, e cada link relativo leva a um arquivo que existe (e a âncora,
// a um título dele).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PROIBIDOS_POR_NOME } from '../alvo.mjs';
import { ATUALIZAR, CONTRATO, MAX_CORRECOES_CI, TRAILER_CI } from '../autorizar.mjs';
import {
  CANAIS, DUAS_PALAVRAS_PROIBIDAS, PADROES, PRIMEIRAS_PALAVRAS_PROIBIDAS, VERSAO_CONFIG,
} from '../config.mjs';
import {
  FREIO, LABELS, LABEL_ALERTA, PROPOSTA_FIM, PROPOSTA_INICIO, PROTEGIDOS_EM_QUALQUER_PASTA, PROTEGIDOS_RAIZ,
  TIPOS_MARCADOR, linhaAviso, linhaAvisoGuarda, linhaAvisoPR,
} from '../lib.mjs';
import { FLUXOS, TURNOS, gitFechado, negacoesDeDisco, negacoesFixas } from '../montar-args.mjs';
import { ESPECIALISTAS } from '../schemas.mjs';
import {
  RAIZ, chaveDoJob, existe, jobs, ler, paresDoBloco, passos, permissoesDoJob, usos, valorNoPasso,
} from './yaml-texto.mjs';

const DOCUMENTOS = Object.freeze(['README.md', 'INSTALAR.md', 'SEGURANCA.md', 'CONTRATO.md', 'CHANGELOG.md']);
const CHAMADORES = Object.freeze([...FLUXOS, 'guarda']);

const contrato = () => ler('CONTRATO.md');
const seguranca = () => ler('SEGURANCA.md');
const instalar = () => ler('INSTALAR.md');

/** As linhas de um Markdown fora dos blocos de código (```), com o número de cada uma. */
function linhasForaDoCodigo(texto) {
  let dentro = false;
  return texto.split('\n').flatMap((linha, i) => {
    if (/^\s*```/.test(linha)) {
      dentro = !dentro;
      return [];
    }
    return dentro ? [] : [{ linha, numero: i + 1 }];
  });
}

/** A âncora que o GitHub dá a um título: minúsculas, sem pontuação (acento fica), espaço vira hífen. */
const ancora = (titulo) => titulo.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** As âncoras dos títulos de um Markdown. */
const ancorasDe = (texto) => linhasForaDoCodigo(texto)
  .map(({ linha }) => /^#{1,6}\s+(.+?)\s*$/.exec(linha)?.[1])
  .filter(Boolean)
  .map(ancora);

/** O texto de uma seção de um Markdown: do título que começa com "inicio" até o próximo título "## ". */
function secaoDe(texto, inicio) {
  const linhas = texto.split('\n');
  const de = linhas.findIndex((l) => l.startsWith(inicio));
  assert.ok(de >= 0, `falta a seção ${inicio}`);
  const ate = linhas.findIndex((l, i) => i > de && l.startsWith('## '));
  return linhas.slice(de, ate === -1 ? undefined : ate).join('\n');
}

/** As células de uma linha de tabela que começa com a célula dada, ou null. */
function linhaDaTabela(texto, primeira) {
  const achada = texto.split('\n').find((l) => l.startsWith(`| ${primeira} |`));
  return achada ? achada.slice(1, -1).split(' | ').map((c) => c.trim()) : null;
}

/** As permissões de um job como os documentos escrevem: "contents R, issues W", na ordem do YAML. */
const emTexto = (permissoes) => Object.entries(permissoes)
  .map(([nome, nivel]) => `${nome} ${nivel === 'write' ? 'W' : 'R'}`)
  .join(', ');

const jobsDoFluxo = (fluxo) => jobs(ler(`.github/workflows/esteira-${fluxo}.yml`));
const jobDoChamador = (nome) => jobs(ler(`modelos/chamadores/esteira-${nome}.yml`)).get('esteira');

/** Todos os arquivos de modelos/, relativos à pasta. */
function arquivosDosModelos(pasta = join(RAIZ, 'modelos')) {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((d) => (
    d.isDirectory() ? arquivosDosModelos(join(pasta, d.name)) : [relative(join(RAIZ, 'modelos'), join(pasta, d.name))]
  )).sort();
}

describe('documentos: links', () => {
  it('o README aponta para o INSTALAR, o SEGURANCA, o CONTRATO, o CHANGELOG e os modelos', () => {
    const readme = ler('README.md');
    for (const alvo of ['INSTALAR.md', 'SEGURANCA.md', 'CONTRATO.md', 'CHANGELOG.md', 'modelos/']) {
      assert.ok(readme.includes(`](${alvo})`), `o README não aponta para ${alvo}`);
    }
  });

  it('todo link relativo leva a um arquivo ou pasta que existe, e a âncora a um título dele', () => {
    const problemas = [];
    for (const documento of DOCUMENTOS) {
      for (const { linha, numero } of linhasForaDoCodigo(ler(documento))) {
        for (const [, alvo] of linha.matchAll(/\]\(([^)\s]+)\)/g)) {
          if (/^[a-z]+:/i.test(alvo)) continue;
          const [caminho, marca] = alvo.split('#');
          const arquivo = caminho || documento;
          if (!existe(arquivo)) {
            problemas.push(`${documento}:${numero}: ${alvo} não existe`);
            continue;
          }
          if (arquivo.endsWith('/') !== statSync(join(RAIZ, arquivo)).isDirectory()) {
            problemas.push(`${documento}:${numero}: ${alvo}: pasta termina com "/", arquivo não`);
          }
          if (marca !== undefined && !ancorasDe(ler(arquivo)).includes(marca)) {
            problemas.push(`${documento}:${numero}: ${alvo}: ${arquivo} não tem o título dessa âncora`);
          }
        }
      }
    }
    assert.deepEqual(problemas, []);
  });

  it('a âncora segue a regra do GitHub: acento fica, pontuação sai, espaço vira hífen', () => {
    assert.equal(ancora('Nunca ponha no repositório'), 'nunca-ponha-no-repositório');
    assert.equal(ancora('`esteira-pin`: o pin'), 'esteira-pin-o-pin');
    assert.equal(ancora('A lacuna: a rede fica aberta'), 'a-lacuna-a-rede-fica-aberta');
  });
});

describe('documentos: o CONTRATO e o código', () => {
  it('o número do contrato do chamador', () => {
    assert.ok(contrato().includes(`Contrato do chamador: **${CONTRATO}**.`));
  });

  it('a tabela dos chamadores traz a fila e o teto de cada modelo', () => {
    for (const nome of CHAMADORES) {
      const job = jobDoChamador(nome);
      const fila = paresDoBloco(chaveDoJob(job, 'concurrency')).get('group') ?? 'nenhuma';
      const linha = linhaDaTabela(contrato(), nome);
      assert.ok(linha, `falta a linha do chamador ${nome}`);
      assert.deepEqual(linha.slice(-2), [`\`${fila}\``.replace('`nenhuma`', 'nenhuma'), emTexto(permissoesDoJob(job))], nome);
    }
  });

  it('cita os cinco chamadores, o esteira-pin e todo segredo que os chamadores passam', () => {
    const texto = contrato();
    for (const nome of CHAMADORES) assert.ok(texto.includes(`\`esteira-${nome}.yml\``), nome);
    assert.ok(texto.includes('esteira-pin'));
    for (const segredo of segredosDosChamadores()) assert.ok(texto.includes(`\`${segredo}\``), segredo);
    assert.ok(texto.includes(`\`${FREIO}\``));
  });

  it('uma linha da tabela do config para cada chave do modelos/config.json', () => {
    const exemplo = JSON.parse(ler('modelos/config.json'));
    const primeiras = contrato().split('\n').filter((l) => l.startsWith('| ')).map((l) => l.split(' | ')[0]);
    for (const [chave, valor] of Object.entries(exemplo)) {
      const filhos = valor && typeof valor === 'object' && !Array.isArray(valor) && chave !== 'pessoas'
        ? Object.keys(valor).map((filho) => `${chave}.${filho}`)
        : [chave];
      for (const nome of filhos) {
        assert.ok(primeiras.some((celula) => celula.includes(`\`${nome}\``)), `falta ${nome} na tabela do config`);
      }
    }
  });

  it('os padrões da tabela do config são os do código', () => {
    const texto = contrato();
    const ultima = (primeira) => linhaDaTabela(texto, primeira).at(-1);
    assert.equal(linhaDaTabela(texto, '`versao`')[1], `\`${VERSAO_CONFIG}\``);
    assert.equal(ultima('`stack.node`'), `\`"${PADROES.stack.node}"\``);
    assert.equal(ultima('`caminhos.protegidos`'), `\`${JSON.stringify(PADROES.caminhos.protegidos)}\``);
    assert.equal(ultima('`modelos.triagem` e `modelos.obra`'), `\`${PADROES.modelos.triagem}\` e \`${PADROES.modelos.obra}\``);
    assert.equal(ultima('`rodadas_perguntas`'), `\`${PADROES.rodadas_perguntas}\``);
    assert.equal(ultima('`aviso.canal`'), `\`${PADROES.aviso.canal}\``);
    assert.equal(ultima('`aviso.origens`'), `\`${JSON.stringify(PADROES.aviso.origens)}\``);
    for (const campo of ['aprovar', 'tentar_de_novo']) {
      const celula = ultima(`\`comandos.${campo}\``);
      for (const frase of PADROES.comandos[campo]) assert.ok(celula.includes(`\`${frase}\``), frase);
    }
    const especialistas = linhaDaTabela(texto, '`especialistas`');
    for (const nome of ESPECIALISTAS) assert.ok(especialistas[1].includes(`\`${nome}\``), nome);
    assert.deepEqual(PADROES.especialistas, [...ESPECIALISTAS]);
    assert.equal(especialistas.at(-1), 'os cinco');
    assert.equal(ESPECIALISTAS.length, 5);
    const canal = linhaDaTabela(texto, '`aviso.canal`')[1];
    for (const nome of CANAIS) assert.ok(canal.includes(`\`${nome}\``), nome);
  });

  it('as palavras e os subcomandos proibidos nos comandos de verificação', () => {
    const texto = contrato();
    for (const palavra of PRIMEIRAS_PALAVRAS_PROIBIDAS) assert.ok(texto.includes(`\`${palavra}\``), palavra);
    for (const forma of DUAS_PALAVRAS_PROIBIDAS) {
      const [programa, subcomando] = forma.split(' ');
      assert.ok(texto.includes(`\`${programa}\``) && texto.includes(`\`${subcomando}\``), forma);
    }
  });

  it('os fixos: turnos, minutos do passo do Claude e correções de CI', () => {
    const texto = contrato();
    const minutos = (fluxo) => {
      const passo = passos(jobsDoFluxo(fluxo).get('claude'))
        .find((p) => p.some((l) => /uses: anthropics\/claude-code-action@/.test(l)));
      return Number(valorNoPasso(passo, 'timeout-minutes'));
    };
    assert.equal(linhaDaTabela(texto, 'Turnos do Claude')[1], FLUXOS.map((f) => `${f} ${TURNOS[f]}`).join(', '));
    assert.equal(linhaDaTabela(texto, 'Minutos do passo do Claude')[1], FLUXOS.map((f) => `${f} ${minutos(f)}`).join(', '));
    assert.ok(linhaDaTabela(texto, 'Correções de CI por PR')[1].startsWith(`${MAX_CORRECOES_CI} (`));
    assert.ok(texto.includes('`Esteira-Correcao: ci`'));
    assert.ok(TRAILER_CI.test('Esteira-Correcao: ci'));
  });

  it('os protegidos fixos, os labels, os marcadores e os tipos de comentário', () => {
    const texto = contrato();
    for (const caminho of [...PROTEGIDOS_RAIZ, ...PROTEGIDOS_EM_QUALQUER_PASTA]) {
      assert.ok(texto.includes(`\`${caminho}\``), caminho);
    }
    for (const { nome } of [...LABELS, LABEL_ALERTA]) assert.ok(texto.includes(`\`${nome}\``), nome);
    for (const tipo of TIPOS_MARCADOR) assert.ok(texto.includes(`\`${tipo}\``), tipo);
    assert.ok(texto.includes(`\`${PROPOSTA_INICIO}\``) && texto.includes(`\`${PROPOSTA_FIM}\``));
  });

  it('a 1ª linha do aviso é a do lib, nos três formatos', () => {
    const texto = contrato();
    const repo = 'dono-x/repo-x';
    const formas = [
      linhaAviso(repo, 7, 'titulo-x').replace('#7', '#<n>').replace('titulo-x', '<título>'),
      linhaAvisoPR(repo, 7, 'titulo-x').replace('#7', '#<m>').replace('titulo-x', '<título>'),
      linhaAvisoGuarda(repo, 'base-x').replace('base-x', '<base>'),
    ].map((linha) => linha.replace(repo, '<dono/repo>'));
    for (const forma of formas) assert.ok(texto.includes(`\`${forma}\``), forma);
  });

  it('o corpo do webhook tem as chaves que o avisar manda, na mesma ordem', () => {
    const acao = ler('acoes/avisar/action.yml');
    const descricao = acao.slice(acao.indexOf('description:'), acao.indexOf('\ninputs:'));
    const doAvisar = [...descricao.matchAll(/"([a-z]+)":/g)].map((m) => m[1]);
    const json = contrato().split('\n').find((l) => l.startsWith('{"versao"'));
    assert.ok(json, 'falta o corpo do webhook no CONTRATO');
    assert.deepEqual([...json.matchAll(/"([a-z]+)":/g)].map((m) => m[1]), doAvisar);
    assert.equal(doAvisar.length, 5);
  });
});

describe('documentos: o SEGURANCA e o código', () => {
  it('a tabela das permissões traz cada job como está nos workflows', () => {
    const texto = seguranca();
    for (const fluxo of FLUXOS) {
      const lista = jobsDoFluxo(fluxo);
      const celulas = ['decidir', 'claude', 'concluir'].map((job) => emTexto(permissoesDoJob(lista.get(job))));
      assert.ok(texto.includes(`| ${fluxo} | ${celulas.join(' | ')} |`), fluxo);
    }
    assert.ok(texto.includes(`\`desbloquear\` (${emTexto(permissoesDoJob(jobsDoFluxo('implementar').get('desbloquear')))})`));
    assert.ok(texto.includes(`A guarda tem um job só: ${emTexto(permissoesDoJob(jobsDoFluxo('guarda').get('guarda')))}.`));
  });

  it('nenhum job do núcleo nem chamador pede id-token, como o SEGURANCA diz', () => {
    assert.ok(seguranca().includes('Nenhum job pede `id-token`.'));
    for (const fluxo of CHAMADORES) {
      for (const [nome, job] of jobsDoFluxo(fluxo)) assert.ok(!('id-token' in permissoesDoJob(job)), `${fluxo}/${nome}`);
      assert.ok(!('id-token' in permissoesDoJob(jobDoChamador(fluxo))), `chamador ${fluxo}`);
    }
  });

  it('cita cada caminho que o isolamento esconde, as ferramentas negadas e o git fechado', () => {
    const texto = seguranca();
    assert.ok(texto.includes('`$RUNNER_TEMP`'));
    const lidos = negacoesDeDisco('/home/runner/work/_temp')
      .map((regra) => /^Read\((.+)\)$/.exec(regra)?.[1])
      .filter((caminho) => caminho && !caminho.includes('/_temp/'))
      .map((caminho) => caminho.replace(/^\/\//, '/').replace(/^\.\//, '').replace(/\/\*\*$/, ''))
      .filter((caminho) => !caminho.includes('*'));
    assert.ok(lidos.length >= 8);
    for (const caminho of lidos) assert.ok(texto.includes(`\`${caminho}\``), caminho);
    for (const regra of negacoesFixas()) {
      const nome = /^(WebFetch|WebSearch)$/.exec(regra)?.[1] ?? /^Bash\(([a-z]+) \*\)$/.exec(regra)?.[1];
      if (nome) assert.ok(texto.includes(`\`${nome}\``), nome);
    }
    const subcomandos = new Set(gitFechado('base-x').map((regra) => /^Bash\(git ([a-z]+)/.exec(regra)[1]));
    for (const subcomando of subcomandos) assert.ok(texto.includes(`\`${subcomando}\``), subcomando);
  });
});

describe('documentos: o CHANGELOG e o código', () => {
  it('a primeira entrada é a da VERSAO, com o contrato do chamador e o claude-code-action dos workflows', () => {
    const texto = ler('CHANGELOG.md');
    const entradas = [...texto.matchAll(/^## (v\d+\.\d+\.\d+) — (\d{4}-\d{2}-\d{2})$/gm)];
    assert.ok(entradas.length >= 1, 'o CHANGELOG não tem nenhuma entrada "## vX.Y.Z — AAAA-MM-DD"');
    assert.equal(entradas[0][1], ler('VERSAO').trim(), 'a primeira entrada do CHANGELOG é a da VERSAO');
    const entrada = texto.slice(entradas[0].index, entradas[1]?.index ?? texto.length);
    assert.ok(entrada.includes(`- Contrato do chamador: ${CONTRATO}\n`), 'a entrada diz o contrato do chamador');
    const pins = new Set(FLUXOS.flatMap((fluxo) => usos(ler(`.github/workflows/esteira-${fluxo}.yml`))
      .filter((uso) => uso.alvo.startsWith('anthropics/claude-code-action@'))
      .map((uso) => `${uso.alvo.split('@')[1].slice(0, 7)} (${/# (v\S+)/.exec(uso.resto)[1]}`)));
    assert.equal(pins.size, 1, 'os quatro fluxos usam o mesmo claude-code-action');
    const [pin] = pins;
    assert.ok(entrada.includes(`- claude-code-action: ${pin}`),
      `o claude-code-action mudou (${pin}): rode a fumaça com o canário e escreva a entrada nova do CHANGELOG`);
  });
});

describe('documentos: o INSTALAR e os modelos', () => {
  it('cita cada arquivo de modelos/', () => {
    const texto = instalar();
    for (const arquivo of arquivosDosModelos()) {
      const partes = arquivo.split('/');
      assert.ok(texto.includes(partes.at(-1)), arquivo);
      if (partes.length > 1) assert.ok(texto.includes(`${partes[0]}/`), arquivo);
    }
  });

  it('cita os segredos que o titular cria e o freio', () => {
    const texto = instalar();
    for (const segredo of segredosDosChamadores().filter((s) => s !== 'ANTHROPIC_API_KEY')) {
      assert.ok(texto.includes(`\`${segredo}\``), segredo);
    }
    assert.ok(texto.includes(`\`${FREIO}\``));
    assert.ok(ler('README.md').includes(`\`${FREIO}\``));
  });

  it('o passo que a mensagem do contrato cita (ATUALIZAR) é o que copia os chamadores', () => {
    const [, passo] = /\(INSTALAR\.md, passo (\d+)\)$/.exec(ATUALIZAR) ?? [];
    assert.ok(passo, ATUALIZAR);
    assert.ok(ATUALIZAR.includes('modelos/chamadores/'), ATUALIZAR);
    const titulo = instalar().split('\n').find((l) => l.startsWith(`## ${passo}. `));
    assert.equal(titulo, `## ${passo}. Copie os arquivos`);
  });

  it('o "Antes de começar" cita cada arquivo que a esteira recusa pelo nome e aponta para a lista inteira', () => {
    const texto = instalar();
    const nomes = PROIBIDOS_POR_NOME.map((padrao) => `\`${padrao.split('/').at(-1)}\``);
    const antes = secaoDe(texto, '## Antes de começar');
    for (const nome of nomes) assert.ok(antes.includes(nome), nome);
    assert.ok(antes.includes('](#nunca-ponha-no-repositório)'));
    const nunca = secaoDe(texto, '## Nunca ponha no repositório');
    for (const nome of nomes) assert.ok(nunca.includes(nome), nome);
  });

  it('o passo 3 cita cada ação de fora que o núcleo usa, e as que o claude-code-action usa por dentro', () => {
    const passo3 = secaoDe(instalar(), '## 3. ');
    const arquivos = [
      ...readdirSync(join(RAIZ, '.github/workflows')).filter((n) => n.startsWith('esteira-')).map((n) => `.github/workflows/${n}`),
      ...readdirSync(join(RAIZ, 'acoes')).map((n) => `acoes/${n}/action.yml`),
    ];
    const acoes = new Set();
    const pins = new Set();
    for (const arquivo of arquivos) {
      for (const { alvo } of usos(ler(arquivo))) {
        if (alvo.startsWith('$/') || alvo.startsWith('./')) continue;
        const [nome, ref] = alvo.split('@');
        acoes.add(nome.split('/').slice(0, 2).join('/'));
        if (nome === 'anthropics/claude-code-action') pins.add(ref);
      }
    }
    assert.ok(acoes.has('anthropics/claude-code-action'));
    for (const acao of acoes) assert.ok(passo3.includes(`\`${acao}\``), acao);
    // As ações que o action.yml do claude-code-action usa por dentro, por pin. Ao trocar o pin, confira no action.yml
    // dele (raw.githubusercontent.com/anthropics/claude-code-action/<pin>/action.yml) e atualize o INSTALAR.
    const ANINHADAS = { bbf0250c9672175517039bce8e01e0ec1dfc7b23: ['oven-sh/setup-bun'] };
    assert.equal(pins.size, 1);
    const [pin] = pins;
    assert.ok(Object.hasOwn(ANINHADAS, pin), `o claude-code-action mudou (${pin}): confira as ações que ele usa por dentro`);
    for (const acao of ANINHADAS[pin]) assert.ok(passo3.includes(`\`${acao}\``), acao);
  });
});

/** Os segredos que os cinco chamadores passam ao núcleo, sem repetir. */
function segredosDosChamadores() {
  const nomes = new Set();
  for (const nome of CHAMADORES) {
    for (const m of ler(`modelos/chamadores/esteira-${nome}.yml`).matchAll(/^\s+([A-Z][A-Z0-9_]*): \$\{\{ secrets\.([A-Z][A-Z0-9_]*) \}\}$/gm)) {
      assert.equal(m[1], m[2], `${nome}: o segredo passa com o mesmo nome`);
      nomes.add(m[1]);
    }
  }
  assert.ok(nomes.size >= 6);
  return [...nomes];
}
