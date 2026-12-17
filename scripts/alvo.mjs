// Conferência do repositório alvo antes de o Claude rodar. O Claude Code lê alguns arquivos do repositório ao iniciar e
// usa o que há neles antes de qualquer permissão, fora do isolamento: os settings com hooks, o .mcp.json e os .md de
// uma pasta .claude (agentes, skills, comandos) com hooks ou mcpServers no cabeçalho (frontmatter). Também o
// permissionMode: um agente do projeto roda no modo que o arquivo pede, e um acceptEdits furaria a lista de edição da
// sessão em dontAsk (só o bypassPermissions fica no modo da sessão). Fora de contexto de PR, o claude-code-action não
// os restaura da base. O portão recusa o commit que tiver algum deles: o run fica vermelho,
// com a lista no resumo, e nada é comentado na issue.
//
// A lista e os modos vêm do git (ls-tree do commit conferido); o conteúdo vem do disco, que é o que o CLI vai ler (as
// conversões do .gitattributes valem: working-tree-encoding, eol). Só funções: importar este arquivo não roda nada.

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { caminhoEstranho, casaGlob, dobrar, nomeSeguro } from './lib.mjs';

/** Os limites valem só para os arquivos que a conferência lê: os .md dentro de uma pasta .claude. */
export const LIMITE_BYTES_MD = 1024 * 1024;
export const LIMITE_ARQUIVOS_MD = 1000;
export const LIMITE_TOTAL_MD = 16 * 1024 * 1024;
/** O destino de um link simbólico mora no próprio blob; o Linux não aceita destino maior que 4095 bytes. */
export const LIMITE_DESTINO = 4096;

export const MOTIVOS = Object.freeze({
  lido: 'o Claude Code lê este arquivo ao iniciar e usa o que há nele antes de qualquer permissão',
  estranho: 'caminho estranho (vazio, absoluto, entre aspas ou com "." ou ".." como pasta)',
  nome: 'nome com caractere de controle ou invisível numa pasta .claude',
  linkNaClaude: 'link simbólico numa pasta .claude (a esteira não segue links)',
  linkFora: 'link simbólico para fora do repositório (destino absoluto ou que sobe além da raiz)',
  linkPorLink: 'link simbólico que passa por outro link (a esteira não segue links em cadeia)',
  linkIlegivel: 'não deu para ler o destino do link simbólico',
  grande: 'grande demais para conferir (mais de 1 MiB)',
  muitos: `mais de ${LIMITE_ARQUIVOS_MD} arquivos .md em pastas .claude`,
  total: 'mais de 16 MiB de arquivos .md em pastas .claude',
  naoArquivo: 'no disco não é um arquivo comum',
  foraDoDisco: 'não está no disco',
  utf16: 'arquivo em UTF-16: a esteira só confere UTF-8',
  binario: 'arquivo binário (tem byte NUL): a esteira só confere texto',
  escondido: 'o cabeçalho (frontmatter) esconde hooks, mcpServers ou permissionMode em escapes ou caracteres invisíveis',
  exotico: 'o cabeçalho (frontmatter) tem tag binária ou diretiva %TAG',
});

/** O cabeçalho menciona hooks, mcpServers ou permissionMode, com a linha do arquivo. */
export const motivoDaMencao = (linha) => `o cabeçalho (frontmatter) menciona hooks, mcpServers ou permissionMode (linha ${linha})`;

// ---------------------------------------------------------------------------
// Árvore
// ---------------------------------------------------------------------------

export const argumentosDaArvore = (commit) => ['-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', '-l', '--full-tree', commit];

/**
 * Entradas do `git ls-tree -r -z -l`: { modo, tipo, oid, tamanho (null para gitlink), caminho }. Saída vazia é a
 * árvore vazia; qualquer outra saída precisa terminar em NUL (o -z), e uma linha fora do formato lança.
 */
export function lerEntradasDaArvore(texto) {
  const bruto = String(texto ?? '');
  if (bruto === '') return [];
  if (!bruto.endsWith('\0')) throw new Error('a lista do git ls-tree não veio separada por NUL (falta o -z)');
  return bruto.slice(0, -1).split('\0').map((linha) => {
    const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40}|[0-9a-f]{64}) +(\d+|-)\t([\s\S]+)$/.exec(linha);
    if (!m) throw new Error('linha do git ls-tree fora do formato');
    return { modo: m[1], tipo: m[2], oid: m[3], tamanho: m[4] === '-' ? null : Number(m[4]), caminho: m[5] };
  });
}

// ---------------------------------------------------------------------------
// Nomes
// ---------------------------------------------------------------------------

/**
 * Recusados pelo nome, sem diferenciar maiúsculas (casaGlob com ignorarCaixa, como os protegidos): uma pasta com o
 * nome também, com tudo o que estiver dentro. O .mcp.json e o .claude.json só na raiz (é dali que o CLI os lê); em
 * qualquer pasta .claude, os settings e os arquivos de um plugin (.claude-plugin, hooks.json, .mcp.json, .lsp.json).
 */
export const PROIBIDOS_POR_NOME = Object.freeze([
  '.mcp.json',
  '.claude.json',
  '**/.claude/**/settings.json',
  '**/.claude/**/settings.local.json',
  '**/.claude/**/hooks.json',
  '**/.claude/**/.mcp.json',
  '**/.claude/**/.lsp.json',
  '**/.claude/**/.claude-plugin',
]);

const casa = (padrao, caminho) => casaGlob(padrao, caminho, { ignorarCaixa: true })
  || casaGlob(`${padrao}/**`, caminho, { ignorarCaixa: true });

/**
 * Só um caminho com "claude" ou "mcp" (na dobra ou em minúsculas) pode casar com alguma regra de nome: o resto pula o
 * casaGlob, que é caro (100 mil caminhos: 7 s sem este filtro, 56 ms com ele).
 */
const SUSPEITO = /claude|mcp/;
const suspeito = (caminho) => SUSPEITO.test(dobrar(caminho)) || SUSPEITO.test(caminho.toLowerCase());

const NOME_INVISIVEL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/** Classe de uma entrada da árvore: ok, ler (o conteúdo), link (o destino) ou proibido (com o motivo). */
export function classificar({ modo, tamanho, caminho }) {
  if (caminhoEstranho(caminho)) return { acao: 'proibido', motivo: MOTIVOS.estranho };
  const link = modo === '120000';
  if (!suspeito(caminho)) return { acao: link ? 'link' : 'ok' };
  if (PROIBIDOS_POR_NOME.some((padrao) => casa(padrao, caminho))) return { acao: 'proibido', motivo: MOTIVOS.lido };
  const naClaude = casa('**/.claude', caminho);
  if (naClaude && NOME_INVISIVEL.test(caminho)) return { acao: 'proibido', motivo: MOTIVOS.nome };
  if (modo === '160000') return { acao: 'ok' };
  if (link) return naClaude ? { acao: 'proibido', motivo: MOTIVOS.linkNaClaude } : { acao: 'link' };
  if (casaGlob('**/.claude/**/*.md', caminho, { ignorarCaixa: true })) {
    if (tamanho > LIMITE_BYTES_MD) return { acao: 'proibido', motivo: MOTIVOS.grande };
    return { acao: 'ler' };
  }
  return { acao: 'ok' };
}

/**
 * Motivo para recusar um link simbólico pelo destino, ou ''. Recusa destino vazio, absoluto, que sobe além da raiz ou
 * que passa por outro link da árvore (a cadeia pode subir além da raiz sem que o texto mostre). O CLI carrega um
 * CLAUDE.md ou AGENTS.md que seja link ao iniciar, fora do isolamento: um link para /proc/self/environ mostraria o
 * ambiente dele. Um link para dentro do repositório, como o AGENTS.md -> CLAUDE.md, passa.
 */
export function motivoDoLink(caminho, destino, links) {
  if (!Buffer.isBuffer(destino) || destino.length > LIMITE_DESTINO || destino.includes(0)) return MOTIVOS.linkIlegivel;
  const texto = destino.toString('utf8');
  if (texto === '' || texto.startsWith('/')) return MOTIVOS.linkFora;
  const partes = caminho.split('/').slice(0, -1);
  const passos = texto.split('/');
  for (let i = 0; i < passos.length; i++) {
    const passo = passos[i];
    if (passo === '' || passo === '.') continue;
    if (passo === '..') {
      if (!partes.length) return MOTIVOS.linkFora;
      partes.pop();
      continue;
    }
    partes.push(passo);
    if (i < passos.length - 1 && links.has(partes.join('/'))) return MOTIVOS.linkPorLink;
  }
  return '';
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

// Abertura: brancos (o \s do JS casa o BOM e linhas em branco), "---", brancos sem quebra, quebra de linha ou fim.
const ABERTURA = /^\s*---[^\S\n]*(?:\n|$)/;

/**
 * Região do frontmatter: { inicio, texto }, num recorte que contém o de cada um dos 5 jeitos de o Claude Code achar o
 * frontmatter (2.1.346); null = sem abertura. O fim é o mais tardio entre: a 1ª linha "---" exata (com ou sem \r), a
 * 1ª linha "---" com espaços ou tabs depois (com ou sem \r) e, quando a abertura termina em LF puro, a 1ª linha "---"
 * com espaços ou tabs terminada em LF puro. Sem nenhuma delas, o arquivo todo. Um "---" logo na linha seguinte à
 * abertura não fecha (os jeitos que pedem "\n---").
 */
export function regiaoDoFrontmatter(texto) {
  const m = ABERTURA.exec(texto);
  if (!m) return null;
  const inicio = m[0].length;
  const resto = texto.slice(inicio);
  const primeira = (re) => {
    const x = re.exec(resto);
    return x ? x.index + 1 : -1;
  };
  const fins = [primeira(/\n---\r?(?=\n|$)/), primeira(/\n---[ \t]*\r?(?=\n|$)/)];
  if (!m[0].endsWith('\r\n')) fins.push(primeira(/\n---[ \t]*(?=\n|$)/));
  const fim = Math.max(...fins);
  return { inicio, texto: fim >= 0 ? resto.slice(0, fim) : resto };
}

const ESCAPES = Object.freeze({
  0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"',
  '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: String.fromCharCode(0x2028), P: String.fromCharCode(0x2029),
});

// Quebra escapada: barra, brancos, QUALQUER quebra (CRLF, CR, LF, NEL, LS, PS) e brancos. Montada por texto, para não
// pôr os separadores de linha crus dentro de um literal de regex.
const QUEBRA = '(?:\\r\\n|[\\r\\n\\x85\\u2028\\u2029])';
const ESCAPE = new RegExp(`\\\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|[ \\t]*${QUEBRA}[ \\t]*|(.))`, 'gs');

/** Os escapes do YAML (aspas duplas) aplicados ao texto todo; a quebra escapada some com o recuo dos dois lados. */
export function decodificarEscapes(texto) {
  return texto.replace(ESCAPE, (todo, x, u, U, c) => {
    const hex = x ?? u ?? U;
    if (hex) {
      const ponto = Number.parseInt(hex, 16);
      return ponto <= 0x10FFFF ? String.fromCodePoint(ponto) : todo;
    }
    if (c === undefined) return '';
    return Object.hasOwn(ESCAPES, c) ? ESCAPES[c] : todo;
  });
}

/**
 * Construções que um leitor de YAML transformaria numa chave sem a palavra escrita: tag binária (o "yaml" lê
 * "? !!binary aG9va3M=" como a chave "hooks"), também por URI ou com %XX, e a diretiva %TAG (troca o que uma tag quer
 * dizer). Linear: cada tag é lida uma vez, até 300 caracteres.
 */
export function temExotico(regiao) {
  if (/^[ \t]*%TAG\b/im.test(regiao)) return true;
  for (const [, tag] of regiao.matchAll(/(?:^|[\s{,[])(!<[^>\s]{0,300}>|![^\s,[\]{}]{0,300})/g)) {
    let texto;
    try {
      texto = decodeURIComponent(tag);
    } catch {
      texto = tag.replace(/%[0-9A-Fa-f]{2}/g, (x) => String.fromCharCode(Number.parseInt(x.slice(1), 16)));
    }
    if (/binary/i.test(texto)) return true;
  }
  return false;
}

/** As palavras da regra ampla, sem diferenciar maiúsculas. */
export const PALAVRA = /hooks|mcpservers|permissionmode/i;
const INVISIVEIS = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * Achados no frontmatter pela regra AMPLA: a palavra hooks, mcpServers ou permissionMode (sem diferenciar
 * maiúsculas) em QUALQUER lugar da região, em 3 vistas (crua, com os escapes do YAML decodificados e sem os invisíveis), e as construções
 * exóticas. Uma menção inocente ("description: fala de hooks do React") também é recusada: a regra fina, que só olha o
 * que parece chave, tinha buraco provado; a ampla, nenhum. O NBSP não é invisível: "ho" + NBSP + "oks" fica como está e
 * passa, porque nenhum leitor de YAML o lê como "hooks".
 * Devolve [{ vista, linha }] (a linha só na vista crua, contada no arquivo inteiro).
 */
export function achadosNoFrontmatter(texto) {
  const regiao = regiaoDoFrontmatter(texto);
  if (!regiao) return [];
  const achados = [];
  const crua = PALAVRA.exec(regiao.texto);
  if (crua) {
    const antes = texto.slice(0, regiao.inicio + crua.index);
    achados.push({ vista: 'crua', linha: antes.split('\n').length });
  }
  const decodificada = decodificarEscapes(regiao.texto);
  if (PALAVRA.test(decodificada)) achados.push({ vista: 'decodificada' });
  if (PALAVRA.test(decodificada.replace(INVISIVEIS, ''))) achados.push({ vista: 'sem invisíveis' });
  if (temExotico(regiao.texto)) achados.push({ vista: 'exótico' });
  return achados;
}

/** Motivo para recusar o conteúdo de um .md de pasta .claude, ou ''. */
export function problemaDoConteudo(buf) {
  if (buf.length >= 2 && ((buf[0] === 0xFF && buf[1] === 0xFE) || (buf[0] === 0xFE && buf[1] === 0xFF))) return MOTIVOS.utf16;
  if (buf.includes(0)) return MOTIVOS.binario;
  const [primeiro] = achadosNoFrontmatter(buf.toString('utf8'));
  if (!primeiro) return '';
  if (primeiro.vista === 'crua') return motivoDaMencao(primeiro.linha);
  return primeiro.vista === 'exótico' ? MOTIVOS.exotico : MOTIVOS.escondido;
}

// ---------------------------------------------------------------------------
// Conferência
// ---------------------------------------------------------------------------

/** git sem fsmonitor e sem hooks: nada aqui confia no .git do alvo. */
function gitEm(cwd) {
  return (args, input) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, maxBuffer: 64 * 1024 * 1024, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], input,
  });
}

/** Os blobs (destinos dos links) num processo só: `git cat-file --batch`. Devolve Map oid → Buffer. */
function lerBlobs(git, oids) {
  const unicos = [...new Set(oids)];
  const blobs = new Map();
  if (!unicos.length) return blobs;
  const saida = git(['cat-file', '--batch'], `${unicos.join('\n')}\n`);
  let pos = 0;
  for (const oid of unicos) {
    const fimDaLinha = saida.indexOf(0x0a, pos);
    const m = fimDaLinha < 0 ? null : /^([0-9a-f]{40,64}) blob (\d+)$/.exec(saida.toString('latin1', pos, fimDaLinha));
    if (!m || m[1] !== oid) throw new Error('resposta do git cat-file fora do formato');
    const inicio = fimDaLinha + 1;
    blobs.set(oid, saida.subarray(inicio, inicio + Number(m[2])));
    pos = inicio + Number(m[2]) + 1;
  }
  return blobs;
}

/** Um .md de pasta .claude, como está no disco: precisa ser arquivo comum, de até 1 MiB. */
function problemaNoDisco(cwd, caminho) {
  const arquivo = join(cwd, caminho);
  let info;
  try {
    info = lstatSync(arquivo);
  } catch (erro) {
    if (erro?.code === 'ENOENT' || erro?.code === 'ENOTDIR') return MOTIVOS.foraDoDisco;
    throw erro;
  }
  if (!info.isFile()) return MOTIVOS.naoArquivo;
  if (info.size > LIMITE_BYTES_MD) return MOTIVOS.grande;
  return problemaDoConteudo(readFileSync(arquivo));
}

/**
 * Confere o commit baixado em `cwd`. Lê o HEAD uma vez só e confere a árvore desse commit: o mesmo valor vira a saída
 * sha do decidir, e o job claude baixa exatamente ele. Devolve { head, problemas: [{ caminho, motivo }] }.
 */
export function conferirAlvo({ cwd }) {
  const git = gitEm(cwd);
  let head = '';
  try {
    head = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).toString('utf8').trim();
  } catch {
    // Sem repositório ou sem commit: a frase abaixo.
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw new Error('não consegui ler o commit baixado (HEAD)');
  const entradas = lerEntradasDaArvore(git(argumentosDaArvore(head)).toString('utf8'));
  const problemas = [];
  const ler = [];
  const links = [];
  for (const entrada of entradas) {
    const { acao, motivo } = classificar(entrada);
    if (acao === 'proibido') problemas.push({ caminho: entrada.caminho, motivo });
    else if (acao === 'ler') ler.push(entrada);
    else if (acao === 'link') links.push(entrada);
  }

  const todosOsLinks = new Set(entradas.filter((e) => e.modo === '120000').map((e) => e.caminho));
  const destinos = lerBlobs(git, links.filter((e) => e.tamanho !== null && e.tamanho <= LIMITE_DESTINO).map((e) => e.oid));
  for (const link of links) {
    const motivo = motivoDoLink(link.caminho, destinos.get(link.oid), todosOsLinks);
    if (motivo) problemas.push({ caminho: link.caminho, motivo });
  }

  if (ler.length > LIMITE_ARQUIVOS_MD) {
    problemas.push({ caminho: '.claude', motivo: MOTIVOS.muitos });
  } else if (ler.reduce((soma, e) => soma + e.tamanho, 0) > LIMITE_TOTAL_MD) {
    problemas.push({ caminho: '.claude', motivo: MOTIVOS.total });
  } else {
    for (const entrada of ler) {
      const motivo = problemaNoDisco(cwd, entrada.caminho);
      if (motivo) problemas.push({ caminho: entrada.caminho, motivo });
    }
  }
  return { head, problemas };
}

/** Frase do erro do portão: até 3 nomes (por nomeSeguro), com (+N). '' sem problemas. */
export function motivoDoAlvo(problemas) {
  if (!problemas?.length) return '';
  const nomes = problemas.slice(0, 3).map((p) => `${nomeSeguro(p.caminho)} (${p.motivo})`).join('; ');
  const mais = problemas.length > 3 ? ` (+${problemas.length - 3})` : '';
  return `o repositório tem o que o Claude Code usaria antes de qualquer permissão: ${nomes}${mais}. `
    + 'Tire ou corrija na branch padrão; a lista inteira está no resumo do run';
}

/** Markdown do resumo do job: a lista inteira, com o motivo de cada um e um teto. */
export function resumoDoAlvo(problemas, teto = 100) {
  if (!problemas?.length) return '';
  const linhas = [
    '### Esteira · o repositório não passou na conferência',
    '',
    'O Claude Code lê estes arquivos ao iniciar e usaria o que há neles antes de qualquer permissão, fora do isolamento.',
    'A esteira não roda enquanto eles estiverem assim na branch padrão. Mencionar hooks, mcpServers ou permissionMode',
    'no cabeçalho (frontmatter) de um .md de pasta .claude também conta, mesmo numa descrição: a regra é ampla de',
    'propósito.',
    '',
    ...problemas.slice(0, teto).map((p) => `- \`${nomeSeguro(p.caminho)}\`: ${p.motivo}`),
  ];
  if (problemas.length > teto) linhas.push(`- … e mais ${problemas.length - teto}`);
  return `${linhas.join('\n')}\n`;
}
