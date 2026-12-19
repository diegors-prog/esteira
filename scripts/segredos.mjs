// Os formatos de segredo e a busca por eles. Sem nenhum import, de propósito: o gancho de envio (enviar-obra.mjs)
// roda de uma cópia em $RUNNER_TEMP/esteira-gancho, fora do workspace, e importa este arquivo pelo próprio caminho;
// o acoes/isolamento copia os dois juntos. O lib.mjs reexporta PADROES_SEGREDO e acharSegredos (quem já usava segue
// igual) e usa daqui o IGNORAVEIS e o tirarComentariosFechados.

/** Os ignoráveis do Unicode: não aparecem na tela, e o HFS+ ignora vários deles no nome do arquivo. */
export const IGNORAVEIS = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * Tira os comentários HTML fechados ("<!--" até o primeiro "-->" depois dele), numa passada só, pelo indexOf: o mesmo
 * que .replace(/<!--[\s\S]*?-->/g, ''), que fica quadrático com muitos "<!--" sem fecho.
 */
export function tirarComentariosFechados(texto) {
  let saida = '';
  let i = 0;
  for (;;) {
    const abre = texto.indexOf('<!--', i);
    if (abre === -1) break;
    const fecha = texto.indexOf('-->', abre + 4);
    if (fecha === -1) break;
    saida += texto.slice(i, abre);
    i = fecha + 3;
  }
  return saida + texto.slice(i);
}

/**
 * Formatos de segredo que nunca podem sair num comentário, PR ou aviso. Nos tokens curtos, nada de letra ou número
 * grudado antes ("_" pode). As chaves sk-ant- e sk-proj- valem de dois jeitos, e qualquer um basta:
 * - com fronteira antes e pouco depois do prefixo (10 e 20 caracteres): um pedaço da chave, partida por uma quebra de
 *   linha ou por um "\_" do Markdown, ainda conta;
 * - grudadas em qualquer coisa, com 40 ou mais caracteres e uma maiúscula entre os 200 primeiros, como toda chave de
 *   verdade: "task-proj-relatorio-..." ou "kiosk-ant-design-..." (palavra que termina em "sk", nome em minúsculas)
 *   não contam.
 */
export const PADROES_SEGREDO = Object.freeze([
  {
    nome: 'chave da Anthropic',
    regex: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{10,}|sk-ant-(?=[A-Za-z0-9_-]{0,199}?[A-Z])[A-Za-z0-9_-]{40,}/,
  },
  // Também o formato de 2026 do token da App, ghs_<id da App>_<JWT>. O JWT de dentro já cai no "JWT" abaixo, mas só
  // se o cabeçalho dele começar como o de sempre; esta regra não depende disso. Nada vem depois da classe com {20,}:
  // com um "." depois dela, a busca fica quadrática com "ghs_1_" repetido (64 KB levam mais de 1 s).
  { nome: 'token do GitHub', regex: /(?<![A-Za-z0-9])gh[pousr]_(?:[A-Za-z0-9]{20,}|[0-9]{1,20}_[A-Za-z0-9_-]{20,})/ },
  { nome: 'token fino do GitHub', regex: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/ },
  // De trás para a frente: começa no "." e só ali confere o cabeçalho, então cada trecho é lido uma vez. A forma
  // direta, que começa em cada "eyJ", relê o resto do trecho a cada um e fica quadrática ("_eyJ" repetido).
  { nome: 'JWT', regex: /\.(?<=(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{10,}\.)eyJ[A-Za-z0-9_-]{10,}/ },
  // Também grudado no "/bot" da URL da API (api.telegram.org/bot<token>/getMe) e num "_". Nesses dois casos, só com
  // uma maiúscula no segredo, como o de verdade tem (começa com "AA"): "run_<data>:<nome em minúsculas>" não é token.
  // "robot" e "chatbot" antes do número também não contam.
  {
    nome: 'token de bot do Telegram',
    regex: /(?<![A-Za-z0-9_])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])|(?<=_|\/bot)\d{8,10}:(?=[a-z0-9_-]{0,34}[A-Z])[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/,
  },
  // O formato da ESTEIRA_APP_PRIVATE_KEY: o cabeçalho basta, o corpo vem nas linhas de baixo. Vale também o da PGP.
  { nome: 'chave privada (PEM)', regex: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/ },
  { nome: 'chave de acesso da AWS', regex: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/ },
  { nome: 'chave da OpenRouter', regex: /sk-or-v1-[0-9a-f]{64}/ },
  {
    nome: 'chave da OpenAI',
    regex: /(?<![A-Za-z0-9])sk-proj-[A-Za-z0-9_-]{20,}|sk-proj-(?=[A-Za-z0-9_-]{0,199}?[A-Z])[A-Za-z0-9_-]{40,}/,
  },
  // A URL de um webhook é a própria credencial, como a ESTEIRA_WEBHOOK_URL (Slack: equipe/bot/token; Discord: id/token).
  { nome: 'URL de webhook do Slack', regex: /\bhooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/ },
  { nome: 'URL de webhook do Discord', regex: /\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]+/ },
]);

/** Os escapes do JSON ("\n", "\t", "\uXXXX"...) viram o caractere; "\\" conta como um par só. */
function decodificarEscapesJson(texto) {
  const letras = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
  return texto.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g,
    (_, hex, letra) => (hex ? String.fromCharCode(parseInt(hex, 16)) : (letras[letra] ?? letra)));
}

/** Os %XX de uma URL viram o caractere, byte a byte (os formatos de segredo são ASCII). */
function decodificarPorcento(texto) {
  return texto.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * O texto como o GitHub o mostra a quem lê: sem comentários HTML fechados (o livre() também os tira, e os pedaços em
 * volta se juntam), sem <wbr>, sem os invisíveis (ignoráveis) e sem a barra dos escapes do Markdown ("\_" vira "_").
 * Só o <wbr> sem atributos: um "<wbr" que é só texto ("`<wbr`") não pode levar o que vem até um ">" adiante.
 */
function comoAparece(texto) {
  return tirarComentariosFechados(texto)
    .replace(/<wbr\s*\/?>/gi, '')
    .replace(IGNORAVEIS, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

/** Quantas vezes, no máximo, cada decodificação se repete: JSON dentro de JSON, URL dentro de URL. */
const PASSADAS_DE_DECODIFICACAO = 3;

/**
 * As formas que o acharSegredos confere: o texto como veio e decodificado (escapes do JSON e %XX de URL, um sobre o
 * outro, até PASSADAS_DE_DECODIFICACAO vezes), e cada uma delas também como aparece (comoAparece).
 */
function formasDoTexto(cru) {
  const formas = new Set([cru]);
  let novas = [cru];
  for (let passada = 0; passada < PASSADAS_DE_DECODIFICACAO && novas.length; passada++) {
    novas = [...new Set(novas.flatMap((forma) => [decodificarEscapesJson(forma), decodificarPorcento(forma)]))]
      .filter((forma) => !formas.has(forma));
    for (const forma of novas) formas.add(forma);
  }
  for (const forma of [...formas]) formas.add(comoAparece(forma));
  return [...formas];
}

/**
 * Nomes dos formatos de segredo achados no texto (lista vazia = nada achado). Nunca devolve o segredo. Confere todas
 * as formas de formasDoTexto: o SAIDA do Claude chega como JSON cru, em que a quebra de linha é "\n" e o "n" grudaria
 * na chave do começo da linha (numa URL, o "%3D" faz o mesmo); e o que o GitHub mostra junta o que um comentário HTML,
 * um invisível ou um "\_" separava.
 */
export function acharSegredos(texto) {
  const formas = formasDoTexto(String(texto ?? ''));
  return PADROES_SEGREDO.filter((p) => formas.some((forma) => p.regex.test(forma))).map((p) => p.nome);
}
